/**
 * dsh-body-fish —— 把「大肥鱼」做成 DSH 的身体（Host 半边）
 * ============================================================================
 * 为什么是 Host 插件：DSH 的脑子（账号大脑 / 多项目会话 / 记忆图谱）都在 Host 里，
 * 插件内订阅 `session/event` 就能拿到每一轮 assistant 的真实回复文本 —— 不需要 API Key、
 * 不需要把 DSH 当 HTTP 后端、也绕不过 CREDENTIAL_DENIED。
 *
 * 它做三件事：
 *   1. 拉起本地身体服务（cyber-xiaoya-live 的桥，`body.mode=local`：立绘 + edge-tts + 口型，
 *      0 积分/秒，不连 Vidu）；
 *   2. 订阅 `session/event`，把每轮回复末尾的正文抽出来，POST 给桥的 `/api/say`；
 *   3. 暴露 `/dsh-body-fish/*` 路由：状态、配置、以及一键打开身体页。
 *
 * 诚实边界：
 *   - 声音走 edge-tts 的免费端点（要联网），断流时桥会重试一次；
 *   - 只有「桥活着 + 身体页开着」才听得到，页面关掉就是静音；
 *   - 不做动作指令/换装/参考图（那是 Vidu 组件版的能力，本地身体没有）。
 *
 * 依赖的宿主服务：webServer（状态路由）。事件走根上下文（Cordis 4 下 `ctx.root` 已移除，
 * 必须用 `ctx[Symbol.for('cordis.root')]`），写法与 dsh-voice-notify 保持一致。
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-body-fish'

/** 需要的宿主服务。webServer 用于状态/配置/打开身体页三条路由。 */
export const inject = ['webServer']

const 插件目录 = dirname(dirname(fileURLToPath(import.meta.url)))
const 状态目录 = join(插件目录, 'state')
const 日志文件 = join(插件目录, 'logs', 'host.log')

const 默认配置 = {
  // 总开关：关掉就既不拉桥、也不开口
  enabled: true,
  // 身体工程（cyber-xiaoya-live）所在目录
  bridgeDir: 'C:/Users/17880/cyber-xiaoya-live',
  // 空 = 自动用 <bridgeDir>/.venv/Scripts/python.exe
  pythonExe: '',
  // 桥的端口（身体页 = http://127.0.0.1:<port>/stage）
  port: 8795,
  // 一次最多念多少字（长回复取开头几句，别把整篇报告念完）
  maxChars: 220,
  // 两次开口之间至少隔多久（毫秒），避免抢话
  minIntervalMs: 900,
  // 是否在启动本插件时自动拉起桥
  autoStartBridge: true,
  // ── 渲染服务（OpenMotion，2026-12-04）─────────────────────────────────
  // 「鱼」发抖音短视频要靠它把 HTML 渲染成 mp4；这里顺手管起停，省得自己开
  videoEnabled: true,
  videoHealthURL: 'http://127.0.0.1:4173/api/health',
  videoStartScript: 'C:/Users/17880/Desktop/Tiandao-system/scripts/start_openmotion_preview.cmd',
  // 只在这些会话标题里开口（空数组 = 所有主会话都开口）
  onlySessionTitles: [],
  // 出错的轮次要不要也念一句
  sayOnErrors: false,
  // ── 记忆联动（2026-12-03）───────────────────────────────────────────────
  // 开口前把"和这句话相关"的记忆推到舞台页右栏（只读，不写记忆库）
  memoryEnabled: true,
  memoryPath: 'C:/Users/17880/.dsh/memory-engine/memories.json',
  // memory-hub（三处记忆的统一检索面，2026-12-04）。没跑就自动退回直读 memoryPath
  hubURL: 'http://127.0.0.1:8796',
  // 每次最多显示几条
  memoryLimit: 4,
  memoryMinScore: 2.5,
  // ── 省资源（2026-12-03）─────────────────────────────────────────────────
  // 舞台页没开着（没人来取音频）时不再合成语音：夜里挂着 DSH 不白烧 CPU/网络
  speakVia: 'pet',          // pet = 桌面小人念；live2d = Live2D 舞台念；bridge = 旧静态舞台页；both = 桌宠 + Live2D 都念
  live2dURL: 'http://127.0.0.1:8111',   // Live2D 舞台后端（zhiming 的 public/ + 我们的 shim）
  live2dEnabled: true,
    petEnabled: true,
    petId: 'main',
    petSpeak: true,           // false = 只出气泡不出声
    petSurface: 'desktop',    // 声音发到桌面那只（web = 网页内嵌那只）
    onlyWhenListening: true,
  // 判定"还在听"的宽限：最近多少毫秒内有人来取过音频
  listenGraceMs: 8000,
  // ── 垫话（2026-12-03）───────────────────────────────────────────────────
  // 你一发消息、模型还在想的时候先说一句短的，把 edge-tts 那 2 秒首包延迟藏起来
  backchannel: true,
  backchannelTexts: ['嗯，我看一下。', '好，我看看。', '让我想想。'],
  // 两次垫话至少隔多久（毫秒）
  backchannelMinGapMs: 5000,
  // 事件类型白名单学习开关：把见过的未知事件类型记进日志（排查用，默认开）
  logUnknownEvents: true,
}

// ── 小工具 ──────────────────────────────────────────────────────────────────

function 确保目录(路径) {
  try {
    mkdirSync(路径, { recursive: true })
  } catch {}
}

function 日志(...部分) {
  const 时间 = new Date().toISOString()
  const 行 = `[${时间}] ${部分.map((x) => (typeof x === 'string' ? x : safe(JSON.stringify(x)))).join(' ')}\n`
  try {
    确保目录(dirname(日志文件))
    // 超过 2MB 就换一个（避免日志无限长）
    if (existsSync(日志文件) && statSync(日志文件).size > 2 * 1024 * 1024) {
      writeFileSync(日志文件, '')
    }
    appendFileSync(日志文件, 行)
  } catch {}
}

function safe(s, 上限 = 400) {
  const t = String(s ?? '')
  return t.length > 上限 ? t.slice(0, 上限) + '…' : t
}

function 读配置() {
  try {
    确保目录(状态目录)
    const 文件 = join(状态目录, 'config.json')
    let 用户 = {}
    if (existsSync(文件)) 用户 = JSON.parse(readFileSync(文件, 'utf8'))
    const 合并 = { ...默认配置, ...用户 }
    合并.port = Number(合并.port) || 默认配置.port
    合并.maxChars = Math.max(20, Math.min(2000, Number(合并.maxChars) || 默认配置.maxChars))
    合并.minIntervalMs = Math.max(0, Number(合并.minIntervalMs) || 0)
    if (!Array.isArray(合并.onlySessionTitles)) 合并.onlySessionTitles = []
    if (!existsSync(文件)) writeFileSync(文件, JSON.stringify(合并, null, 2), 'utf8')
    return 合并
  } catch (错误) {
    日志('读配置失败，用默认值：', 错误?.message)
    return { ...默认配置 }
  }
}

function 写配置(改) {
  const 现 = 读配置()
  const 新 = { ...现, ...改 }
  确保目录(状态目录)
  writeFileSync(join(状态目录, 'config.json'), JSON.stringify(新, null, 2), 'utf8')
  return 新
}

function 回JSON(res, 码, 对象) {
  const 体 = JSON.stringify(对象)
  res.writeHead(码, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(体)
}

async function 取JSON(url, 超时 = 8000) {
  const 控制器 = new AbortController()
  const 计时 = setTimeout(() => 控制器.abort(), 超时)
  try {
    const 响应 = await fetch(url, { signal: 控制器.signal })
    if (!响应.ok) throw new Error(`HTTP ${响应.status}`)
    return await 响应.json()
  } finally {
    clearTimeout(计时)
  }
}

async function 发JSON(url, 体, 超时 = 20000) {
  const 控制器 = new AbortController()
  const 计时 = setTimeout(() => 控制器.abort(), 超时)
  try {
    const 响应 = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(体 ?? {}),
      signal: 控制器.signal,
    })
    const 文本 = await 响应.text()
    let 数据 = null
    try {
      数据 = JSON.parse(文本)
    } catch {
      数据 = { raw: safe(文本) }
    }
    if (!响应.ok) throw new Error(`HTTP ${响应.status} ${safe(文本, 200)}`)
    return 数据
  } finally {
    clearTimeout(计时)
  }
}

// ── 正文抽取 / 清洗 ─────────────────────────────────────────────────────────

/** 从一条 SessionEvent 里把 assistant 的正文取出来；不是 assistant/message 就返回空串。 */
function 提取正文(事件, 只要类型 = 'assistant/message') {
  if (!事件 || typeof 事件 !== 'object') return ''
  // 只要类型 = null 时不挑事件类型（用来读"用户这句话说了什么"，当记忆检索的查询词）
  if (只要类型 && String(事件.type || '') !== 只要类型) return ''
  const 片段 = []
  const 走 = (值, 深度) => {
    if (值 == null || 深度 > 7) return
    if (typeof 值 === 'string') return
    if (Array.isArray(值)) {
      for (const 项 of 值) 走(项, 深度 + 1)
      return
    }
    if (typeof 值 !== 'object') return
    const 类型 = String(值.type || '')
    // 正文块
    if (类型 === 'text' && typeof 值.text === 'string') {
      片段.push(值.text)
      return
    }
    // 不该念的块
    if (类型 === 'reasoning' || 类型 === 'thinking' || 类型 === 'tool-call' || 类型 === 'tool-result' || 类型 === 'image') return
    for (const 键 of Object.keys(值)) 走(值[键], 深度 + 1)
  }
  走(事件.data ?? 事件, 0)
  return 片段.join('\n').trim()
}

/** 把 Markdown/代码/链接洗成适合念的一句话。 */
function 洗成口语(文本, 上限) {
  let t = String(文本 || '')
  if (!t) return ''
  // 代码块整段丢掉
  t = t.replace(/```[\s\S]*?```/g, ' ')
  // 行内代码去掉反引号，保留词
  t = t.replace(/`([^`]{1,80})`/g, '$1')
  // 链接 → 只留标题
  t = t.replace(/\[([^\]]{1,120})\]\([^)]*\)/g, '$1')
  t = t.replace(/https?:\/\/\S+/g, ' ')
  // 链接被拿掉后别留下「详见 ，」这种半句
  t = t.replace(/(详见|参见|参考|链接|地址)\s*(?=[，。、；：])/g, '')
  // 表格：先按「竖线成对」把单元整段丢掉，再清残留竖线。
  // 2026-12-04 修：DSH 的回复进到这里时表格早已被压成一行，因此按行匹配的数据行规则抓不到。
  // 表格：DSH 的回复进到这里时表格常被压成一行，所以先「在第一个表格分隔处截断」——
  // 念出来的正文通常在前，表格是补充材料，砍掉比念一堆单元格更像人话。
  {
    const 竖线 = (t.match(/\|/g) || []).length
    const 首线 = t.indexOf('|')
    if (竖线 >= 2 && 首线 > 20) t = t.slice(0, 首线)
  }
  if (t.indexOf('|') >= 0) {
    for (let i = 0; i < 3; i++) {
      const 前 = t
      t = t.replace(/\|[^|\n]{0,160}\|/g, ' ')
      t = t.replace(/\|\s*[^|\n]{0,80}$/gm, ' ')
      t = t.replace(/\|/g, ' ')
      if (t === 前) break
    }
  }
  // 表格：整行丢掉（含表头/数据行）
  t = t.replace(/^\s*\|.*\|\s*$/gm, ' ')
  t = t.replace(/^\s*\|.{2,}\s*$/gm, ' ')
  // 分隔线 / ASCII 线框
  t = t.replace(/^\s*[-=─━]{3,}\s*$/gm, ' ')
  // 表格分隔线 / 标题井号 / 列表符号
  t = t.replace(/^\s*\|?[\s:|-]{6,}\|?\s*$/gm, ' ')
  // 表格分隔线 / 标题井号 / 列表符号
  t = t.replace(/^\s*\|?[\s:|-]{6,}\|?\s*$/gm, ' ')
  t = t.replace(/^\s{0,3}#{1,6}\s*/gm, '')
  t = t.replace(/^\s*[-*+]\s+/gm, '')
  t = t.replace(/^\s*\d+\.\s+/gm, '')
  // 结尾残留的小标题（"二、重启后各环节的实测证据"这类）念出来很突兀
  t = t.replace(/[一二三四五六七八九十]、[^。！？]{0,24}$/, ' ').trim()
  t = t.replace(/[，、：]\s*$/, '').trim()
  // 粗体/斜体标记
  t = t.replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/(\*|_)(.*?)\1/g, '$2')
  // 多空白归一
  t = t.replace(/\s+/g, ' ').trim()
  // 2026-12-04 修：同一段被拼了两遍（assistant/message 里 final + partial 都进了正文）时折回一遍
  if (t.length >= 12 && t.length % 2 === 0) {
    const 半 = t.slice(0, t.length / 2)
    if (半 === t.slice(t.length / 2)) t = 半
  }
  // 连续重复的整句也只留一遍（"嗯，我在呢。嗯，我在呢。"）
  t = t.replace(/(.{8,}?)(?:\s*\1)+/g, '$1').trim()
  if (!t) return ''
  if (t.length <= 上限) return t
  // 截到上限附近最后一个句末标点，读起来不至于断在半句
  const 头 = t.slice(0, 上限)
  const 末位 = Math.max(头.lastIndexOf('。'), 头.lastIndexOf('！'), 头.lastIndexOf('？'), 头.lastIndexOf('；'), 头.lastIndexOf('，'))
  if (末位 >= 上限 * 0.5) return 头.slice(0, 末位 + 1)
  return 头 + '…'
}

// ── 插件主体 ────────────────────────────────────────────────────────────────

export function apply(ctx) {
  const 配置 = 读配置()
  const 桥基址 = () => `http://127.0.0.1:${配置.port}`
  const 运行态 = {
    舞台: { ok: null, 原因: '' },
    代次: 0,
    已说: new Map(), // 去重键 → 时间
    上次说: 0,
    次数: 0,
    记忆条数: 0,
    垫话次数: 0,
    最近用户话: '',
    上次垫话: 0,
    见过类型: new Set(),
    上次文本: '',
    上次错误: '',
    桥: { healthy: false, 检查时间: 0, 启动尝试: 0, 子进程: null },
    视频: { healthy: false, 启动尝试: 0 },
    桌宠: { ok: null, 原因: '' },
    队列: [],
    在飞: false,
  }

  // 进程级单例：热重载/重复安装时旧实例退场（照抄 dsh-voice-notify 的做法）
  const 全局键 = Symbol.for('dsh-body-fish.全局')
  const 全局 = globalThis[全局键] || (globalThis[全局键] = { 代次: 0 })
  const 我的代次 = ++全局.代次
  const 我是当代 = () => 我的代次 === 全局.代次

  function 去重(键) {
    const 现在 = Date.now()
    for (const [旧键, 时间] of 运行态.已说) if (现在 - 时间 > 30000) 运行态.已说.delete(旧键)
    if (运行态.已说.has(键)) return false
    运行态.已说.set(键, 现在)
    return true
  }

  // ── 桥：自动拉起 + 健康检查 ───────────────────────────────────────────────
  function 解析Python() {
    if (配置.pythonExe && existsSync(配置.pythonExe)) return 配置.pythonExe
    const 候选 = [
      join(配置.bridgeDir, '.venv', 'Scripts', 'python.exe'),
      join(配置.bridgeDir, '.venv', 'bin', 'python'),
    ]
    for (const 路径 of 候选) if (existsSync(路径)) return 路径
    return ''
  }

  // ── 记忆联动 ──────────────────────────────────────────────────────────────
  // 读 DSH 记忆引擎的同一份 memories.json（只读），按"2 字特征词命中数"挑相关条目。
  // 故意做得笨而可解释：不调模型、不联网、不改记忆库。
  let 记忆缓存 = { mtime: 0, 条目: [], 词频: new Map(), 总数: 0 }

  function 读记忆() {
    try {
      const 路径 = String(配置.memoryPath || 默认配置.memoryPath)
      const 信息 = statSync(路径)
      if (信息.mtimeMs === 记忆缓存.mtime) return 记忆缓存
      const 原始 = JSON.parse(readFileSync(路径, 'utf8'))
      const 列表 = Array.isArray(原始) ? 原始 : (Array.isArray(原始?.memories) ? 原始.memories : [])
      const 条目 = []
      for (const 项 of 列表) {
        if (!项 || typeof 项.text !== 'string') continue
        const 正文 = 项.text.trim()
        if (!正文) continue
        // 代码块/极短条目当"知识碎片"跳过：念给用户听没有意义
        if (正文.includes('```') || 正文.length < 12) continue
        条目.push({ text: 正文, kind: 项.kind || '', heat: Number(项.heat) || 2 })
      }
      // 词频：给"稀有特征词"更高权重（否则"现在/这个/位置"这种到处都是的词会乱命中）
      const 词频 = new Map()
      for (const 项 of 条目) {
        for (const 词 of 特征词(项.text)) 词频.set(词, (词频.get(词) || 0) + 1)
      }
      记忆缓存 = { mtime: 信息.mtimeMs, 条目, 词频, 总数: Math.max(1, 条目.length) }
      return 记忆缓存
    } catch (错误) {
      日志('读记忆失败：', 错误?.message)
      return { mtime: 0, 条目: [], 词频: new Map(), 总数: 1 }
    }
  }

  /** 中文按 2 字切片 + 英文按词，做成"特征词集合"。 */
  function 特征词(文本) {
    const 干净 = String(文本 || '').toLowerCase().replace(/[^0-9a-z\u4e00-\u9fff]+/g, ' ')
    const 集合 = new Set()
    for (const 段 of 干净.split(/\s+/)) {
      if (!段) continue
      if (/^[0-9a-z]+$/.test(段)) {
        if (段.length >= 2) 集合.add(段)
        continue
      }
      for (let i = 0; i + 2 <= 段.length; i += 1) 集合.add(段.slice(i, i + 2))
    }
    return 集合
  }

  // 中枢优先（P2，2026-12-04）：memory-hub 把三处记忆汇成一个检索面（可跨 dsh/douyin/lingxu），
  // 问它比只读 memories.json 更全；它没跑就退回本地直读，绝不让开口卡住。
  async function 中枢记忆(文本) {
    try {
      const 词 = encodeURIComponent(String(文本 || '').slice(0, 120))
      const 数据 = await 取JSON(`${配置.hubURL}/recall?q=${词}&k=${Math.max(3, Number(配置.memoryLimit) || 4)}`, 2500)
      if (!数据?.ok) return null
      const 行 = Array.isArray(数据.rows) ? 数据.rows : []
      return 行.map((r) => ({
        text: String(r.text ?? '').slice(0, 200),
        kind: String(r.kind ?? ''),
        heat: Math.round(Number(r.heat ?? 0.5) * 5),
        scope: String(r.scope ?? ''),
        score: Number(r.score ?? 0),
      }))
    } catch {
      return null
    }
  }

  async function 相关记忆(文本) {
    if (!配置.memoryEnabled) return []
    const 中枢 = await 中枢记忆(文本)
    if (中枢 !== null) return 中枢.slice(0, Math.max(1, Number(配置.memoryLimit) || 4))
    const 查询 = 特征词(文本)
    if (!查询.size) return []
    const 库 = 读记忆()
    const 阈值 = Math.max(0.5, Number(配置.memoryMinScore) || 2.5)
    const 命中 = []
    for (const 项 of 库.条目) {
      let 分 = 0
      let 稀有 = 0
      for (const 词 of 查询) {
        if (!项.text.includes(词)) continue
        const 频 = 库.词频.get(词) || 1
        // 权重 = 该词有多稀有：全库都有的词≈0.1，只有少数条目有的词≈1
        const 权 = Math.log(库.总数 / 频) / Math.log(库.总数)
        分 += 权
        if (频 <= Math.max(3, 库.总数 * 0.02)) 稀有 += 1
      }
      // 必须命中过稀有词，否则"常用字面巧合"也会被当成相关
      if (分 >= 阈值 && 稀有 >= 1) {
        命中.push({ text: 项.text.slice(0, 200), kind: 项.kind, heat: 项.heat, score: Math.round(分 * 100) / 100 })
      }
    }
    命中.sort((甲, 乙) => 乙.score - 甲.score || 甲.heat - 乙.heat)
    return 命中.slice(0, Math.max(1, Number(配置.memoryLimit) || 4))
  }

  async function 推记忆(文本) {
    try {
      const 条目 = await 相关记忆(文本)
      运行态.记忆条数 = 条目.length
      await 发JSON(`${桥基址()}/api/memory`, { items: 条目, source: 'dsh-body-fish' }, 5000)
      if (条目.length) 日志(`推了 ${条目.length} 条相关记忆到舞台`)
    } catch (错误) {
      // 记忆联动失败绝不影响开口
      日志('推记忆失败（忽略）：', 错误?.message)
    }
  }
  async function 桥健康(强刷 = false) {
    const 现在 = Date.now()
    if (!强刷 && 现在 - 运行态.桥.检查时间 < 4000) return 运行态.桥.healthy
    运行态.桥.检查时间 = 现在
    try {
      const 数据 = await 取JSON(`${桥基址()}/api/health`, 3000)
      运行态.桥.healthy = !!数据?.ok
    } catch {
      运行态.桥.healthy = false
    }
    return 运行态.桥.healthy
  }

  // ── 渲染服务（OpenMotion）：健康探测 + 拉起 ────────────────────────────────
  async function 视频服务健康() {
    try {
      const 数据 = await 取JSON(配置.videoHealthURL, 2500)
      // OpenMotion 的 /api/health 没有 ok 字段，只回 service/ready —— 别照抄桥的判定
      return String(数据?.service ?? '') === 'motion-preview' && 数据?.ready !== false
    } catch {
      return false
    }
  }

  function 拉起视频服务() {
    if (!配置.videoEnabled) return
    运行态.视频.启动尝试 += 1
    日志(`拉起渲染服务：${配置.videoStartScript}（第 ${运行态.视频.启动尝试} 次）`)
    try {
      const 子 = spawn(配置.videoStartScript, [], {
        detached: true,
        stdio: 'ignore',
        shell: true,
        windowsHide: true,
      })
      子.on('error', (错误) => 日志('渲染服务拉起失败：', 错误?.message))
      子.unref()
    } catch (错误) {
      日志('渲染服务拉起异常：', 错误?.message)
    }
  }

  async function 确保视频服务() {
    if (!配置.videoEnabled) return false
    if (await 视频服务健康()) return true
    拉起视频服务()
    for (let i = 0; i < 20; i += 1) {
      await new Promise((解决) => setTimeout(解决, 1500))
      if (await 视频服务健康()) return 日志('渲染服务已就绪') ?? true
    }
    日志('渲染服务 30 秒内没起来（发视频时会失败，可手动运行 videoStartScript）')
    return false
  }
  function 拉起桥() {
    if (!配置.autoStartBridge) return
    const python = 解析Python()
    if (!python) {
      日志('拉起桥失败：找不到 python（配置 pythonExe 或 bridgeDir/.venv）')
      return
    }
    运行态.桥.启动尝试 += 1
    日志(`拉起桥：${python} -m src.main --no-browser --port ${配置.port}（第 ${运行态.桥.启动尝试} 次）`)
    try {
      const 子 = spawn(python, ['-m', 'src.main', '--no-browser', '--port', String(配置.port)], {
        cwd: 配置.bridgeDir,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      })
      子.on('error', (错误) => 日志('桥子进程错误：', 错误?.message))
      子.unref()
      运行态.桥.子进程 = 子.pid ?? null
      // 给它点时间起来，别阻塞插件加载
      setTimeout(() => void 桥健康(true), 6000)
    } catch (错误) {
      日志('拉起桥异常：', 错误?.message)
    }
  }

  // ── 说一句话 ──────────────────────────────────────────────────────────────
  async function 确保会话() {
    try {
      const 状态 = await 取JSON(`${桥基址()}/api/live/status`, 4000)
      if (状态?.active && String(状态?.phase || '') === 'live') return true
    } catch {}
    try {
      await 发JSON(`${桥基址()}/api/live/start`, { body_mode: 'local' }, 30000)
      日志('已自动开场（body_mode=local）')
      return true
    } catch (错误) {
      运行态.上次错误 = safe(错误?.message, 200)
      日志('开场失败：', 错误?.message)
      return false
    }
  }

  /** 垫话：你一发消息就抢在模型前面说一句短的，遮住 TTS 首包延迟。
   *  跟正式回复分两条路：它不进队列、不推记忆，失败就当没说。 */
  async function 垫话() {
    if (!配置.backchannel) return
    const 列表 = Array.isArray(配置.backchannelTexts) ? 配置.backchannelTexts.filter(Boolean) : []
    if (!列表.length) return
    const 现在 = Date.now()
    if (现在 - 运行态.上次垫话 < Number(配置.backchannelMinGapMs || 5000)) return
    if (现在 - 运行态.上次说 < Number(配置.backchannelMinGapMs || 5000)) return
    try {
      const 听 = await 取JSON(`${桥基址()}/api/local/listeners`, 2000).catch(() => null)
      const 距 = 听?.last_pull_ms_ago
      if (配置.onlyWhenListening && (距 === null || 距 === undefined || 距 > Number(配置.listenGraceMs || 8000))) return
      if (!(await 桥健康())) return
      if (!(await 确保会话())) return
      const 句 = 列表[Math.floor(Math.random() * 列表.length)]
      运行态.上次垫话 = 现在
      await 发JSON(`${桥基址()}/api/say`, { text: 句 }, 15000)
      日志(`垫话：${句}`)
    } catch (错误) {
      日志('垫话失败（忽略）：', 错误?.message)
    }
  }
  /* 桌面小人 = 身体：dsh-pet 在同一进程里 ctx.provide('petApi7340')，其中 say(petId, payload)
     是 feiyu-pack 补丁加的。走服务不吃 HTTP 登录态（外部打 /dsh-pet-7340/* 是 401）。 */
  function 桌宠服务() {
    try {
      const 库 = ctx.get?.('petApi7340') ?? null
      return 库 && typeof 库.say === 'function' ? 库 : null
    } catch { return null }
  }
  function 桌宠开口(文本) {
    const 库 = 桌宠服务()
    if (!库) { 运行态.桌宠 = { ok: false, 原因: '没有 petApi7340.say（dsh-pet 未打补丁或未启用）' }; return false }
    try {
      const r = 库.say(配置.petId || 'main', { text: 文本, speak: 配置.petSpeak !== false, voiceTo: 配置.petSurface || 'desktop', duration: Math.max(4000, Math.min(30000, 文本.length * 260)) })
      运行态.桌宠 = { ok: r?.ok !== false, petId: r?.petId, 原因: r?.reason }
      return r?.ok !== false
    } catch (错误) {
      运行态.桌宠 = { ok: false, 原因: safe(错误?.message, 160) }
      return false
    }
  }

  // 情绪判定（2026-12-04）：不引入模型，按几个够用的信号判一个粗情绪，
  // 让舞台上的动作幅度跟着变（happy 摇得欢、sad 垂着、angry 打点快）。
  const 情绪词 = {
    happy: ['开心', '高兴', '太好了', '喜欢', '哈哈', '嘿嘿', '棒', '赞', '漂亮', '真棒', '！', '😊', '😄', '🎉'],
    sad:   ['难过', '难过', '可惜', '遗憾', '抱歉', '对不起', '唉', '累', '呜呜', '😔', '😢'],
    angry: ['生气', '气死', '烦', '别闹', '不行', '警告', '错了', '讨厌', '😠', '😡'],
    shy:   ['害羞', '不好意思', '脸红', '别夸', '唔', '😳', '🥰']
  }
  function 判情绪(文本) {
    const s = String(文本 || '')
    if (!s) return 'calm'
    const 分 = {}
    for (const [名, 词表] of Object.entries(情绪词)) {
      let n = 0
      for (const w of 词表) { let i = s.indexOf(w); while (i >= 0) { n += (w.length > 2 ? 2 : 1); i = s.indexOf(w, i + w.length) } }
      分[名] = n
    }
    let 最好 = 'calm', 最高 = 1                       // 至少命中 2 分才算有情绪
    for (const [名, n] of Object.entries(分)) if (n > 最高) { 最好 = 名; 最高 = n }
    return 最好
  }
  /* Live2D 舞台：真身体。推一句给它，它用 edge-tts 念 + 用音量驱动口型 + 按情绪换表情。
     协议见 C:\\Users\\17880\\live2d-src\\stage_server.py 的 POST /api/body/say。 */
  async function 舞台开口(文本, 情绪) {
    const 基 = String(配置.live2dURL || '').replace(/\/+$/, '');
    if (!基) return false;
    try {
      const 结果 = await 取JSON(基 + '/api/health', 1500).catch(() => null);
      if (!结果 || 结果.ok !== true) return false;
      await 发JSON(基 + '/api/body/say', { text: 文本, emotion: 情绪, source: 'dsh-agent' }, 20000);
      运行态.舞台 = { ok: true, 原因: '' };
      return true;
    } catch (错误) {
      运行态.舞台 = { ok: false, 原因: safe(错误?.message, 160) };
      return false;
    }
  }

  async function 说(文本, 来源) {
    if (!配置.enabled) return
    const 口播 = 洗成口语(文本, 配置.maxChars)
    if (!口播) return
    const 方式 = String(配置.speakVia || 'pet')
    // ① 桌面小人（dsh-pet 的 petApi7340.say）
    if ((方式 === 'pet' || 方式 === 'both') && 配置.petEnabled !== false) {
      if (桌宠开口(口播)) {
        运行态.次数 += 1
        运行态.上次文本 = 口播
        运行态.上次说 = Date.now()
        日志('桌宠念了（' + 来源 + '，' + 口播.length + ' 字）：' + safe(口播, 120))
        if (方式 === 'pet') return
      } else if (!桌宠服务() && 方式 === 'pet') {
        return 日志('桌宠服务不可用，本轮跳过（speakVia 设 live2d / both 可走 Live2D 舞台）')
      }
    }
    // ② Live2D 舞台（真身体：眼动/呼吸/表情/口型都是模型参数）
    if ((方式 === 'live2d' || 方式 === 'both') && 配置.live2dEnabled !== false) {
      const 情绪2 = 判情绪(口播)
      if (await 舞台开口(口播, 情绪2)) {
        运行态.次数 += 1
        运行态.上次文本 = 口播
        运行态.上次说 = Date.now()
        日志('舞台念了（' + 来源 + '，' + 口播.length + ' 字，情绪=' + 情绪2 + '）：' + safe(口播, 120))
        return
      }
      if (方式 === 'live2d') return 日志('Live2D 舞台不在（' + (运行态.舞台?.原因 || '未启动') + '），本轮跳过')
    }
    if (!(await 桥健康())) {
      // 桥没起来就地拉一次（用户可能刚开机）
      if (!运行态.桥.子进程) 拉起桥()
      await new Promise((解决) => setTimeout(解决, 1500))
      if (!(await 桥健康(true))) return 日志('桥不在，跳过口播')
    }
    if (!(await 确保会话())) return
    if (配置.onlyWhenListening) {
      try {
        const 听 = await 取JSON(`${桥基址()}/api/local/listeners`, 2000)
        const 距 = 听?.last_pull_ms_ago
        if (距 === null || 距 === undefined || 距 > Number(配置.listenGraceMs || 8000)) {
          return 日志('没人开着舞台页，跳过这次合成（省 CPU/流量）')
        }
      } catch { /* 老版本桥没有这个路由：照常说 */ }
    }
    await 推记忆(运行态.最近用户话 || 口播)   // 用你刚问的那句话检索，比用回复正文准
    try {
      const 情绪 = 判情绪(口播)
    await 发JSON(`${桥基址()}/api/say`, { text: 口播, emotion: 情绪 }, 60000)
      运行态.次数 += 1
      运行态.上次文本 = 口播
      运行态.上次说 = Date.now()
      日志(`说了（${来源}，${口播.length} 字）：${safe(口播, 120)}`)
    } catch (错误) {
      运行态.上次错误 = safe(错误?.message, 200)
      日志('说失败：', 错误?.message)
    }
  }

  function 入队(文本, 来源) {
    if (!文本) return
    运行态.队列.push({ 文本, 来源 })
    排空()
  }

  async function 排空() {
    if (运行态.在飞) return
    运行态.在飞 = true
    try {
      while (运行态.队列.length) {
        const 项 = 运行态.队列.shift()
        const 间隔 = 配置.minIntervalMs - (Date.now() - 运行态.上次说)
        if (间隔 > 0) await new Promise((解决) => setTimeout(解决, 间隔))
        if (!我是当代()) return
        await 说(项.文本, 项.来源)
      }
    } finally {
      运行态.在飞 = false
    }
  }

  // ── 事件：每轮问答收尾时开口 ──────────────────────────────────────────────
  const 根ctx = ctx[Symbol.for('cordis.root')]
  const 根作用域 = 根ctx && 根ctx !== ctx ? 根ctx : ctx

  function 该说(会话) {
    if (!配置.enabled) return false
    if (会话?.subagent) return false // 子代理的回复不念，太吵
    const 标题 = typeof 会话?.title === 'string' ? 会话.title.trim() : ''
    if (配置.onlySessionTitles.length) return 配置.onlySessionTitles.includes(标题)
    return true
  }

  function 挂事件(作用域, 标签) {
    if (!作用域?.on) return
    作用域.on('session/event', (会话, 事件) => {
      if (!我是当代()) return
      try {
        const 类型 = String(事件?.type || '')
        // 你发消息 → 立刻垫一句短的（模型还在想的时候），把 TTS 首包延迟藏起来
        if (/^user\//.test(类型)) {
          const 用户话 = 提取正文(事件, null)
          if (用户话) 运行态.最近用户话 = 用户话.slice(0, 300)
          if (该说(会话) && 去重(`u|${会话?.id || 会话?.sessionId || '?'}|${事件?.seq ?? '?'}`)) void 垫话()
          return
        }
        // 没见过的事件类型记一次，方便以后识别"用户消息"到底叫什么
        if (配置.logUnknownEvents && 类型 && !/^assistant\//.test(类型) && !运行态.见过类型.has(类型)) {
          运行态.见过类型.add(类型)
          日志(`见到事件类型：${类型}`)
        }
        const 正文 = 提取正文(事件)
        if (!正文) return
        if (!该说(会话)) return
        const 键 = `${会话?.id || 会话?.sessionId || '?'}|${事件?.seq ?? '?'}`
        if (!去重(键)) return
        入队(正文, `session/event@${标签}`)
        return
      } catch (错误) {
        日志('处理 session/event 出错：', 错误?.message)
      }
    })
    作用域.on('agent/error', (负载) => {
      if (!我是当代() || !配置.sayOnErrors) return
      const 消息 = safe(负载?.error?.message || 负载?.error || '出错了', 160)
      入队(`这一步出错了：${消息}`, 'agent/error')
    })
  }

  挂事件(根作用域, 根作用域 === ctx ? '插件作用域' : '根作用域')
  if (根作用域 !== ctx) 挂事件(ctx, '插件作用域')

  // ── HTTP 路由：状态 / 配置 / 打开身体页 ───────────────────────────────────
  const 路由 = []

  ctx.effect(() => {
    路由.push(
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-body-fish/status',
        handler: async (_req, res) => {
          const 健康 = await 桥健康(true)
          let 会话 = null
          try {
            会话 = await 取JSON(`${桥基址()}/api/live/status`, 3000)
          } catch {}
          回JSON(res, 200, {
            ok: true,
            name,
            enabled: !!配置.enabled,
            bridge: { healthy: 健康, dir: 配置.bridgeDir, port: 配置.port, pid: 运行态.桥.子进程 },
            video: { healthy: await 视频服务健康(), url: 配置.videoHealthURL, script: 配置.videoStartScript },
            stage: { url: 配置.live2dURL, ok: 运行态.舞台?.ok ?? null, reason: 运行态.舞台?.原因 || undefined },
    pet: { speakVia: 配置.speakVia, available: !!桌宠服务(), ok: 运行态.桌宠?.ok ?? null, reason: 运行态.桌宠?.原因 || undefined },
            live: 会话
              ? { active: !!会话.active, phase: 会话.phase, mode: 会话.mode, live_id: 会话.live_id }
              : null,
            say: { count: 运行态.次数, lastText: 运行态.上次文本, lastAt: 运行态.上次说 || null, queue: 运行态.队列.length },
            lastError: 运行态.上次错误 || undefined,
            stageUrl: 桥基址() + '/stage',
            log: 日志文件,
          })
        },
      }),
    )
    return () => {
      for (const 释放 of 路由.splice(0)) {
        try {
          释放?.()
        } catch {}
      }
    }
  })

  ctx.effect(() => {
    路由.push(
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-body-fish/config',
        handler: (req, res) => {
          if (req.method !== 'POST') return 回JSON(res, 405, { ok: false, error: 'POST only' })
          const 块 = []
          req.on('data', (块数据) => {
            if (块.length < 65536) 块.push(块数据)
          })
          req.on('end', () => {
            try {
              const 新 = JSON.parse(Buffer.concat(块).toString('utf8') || '{}')
              const 合并 = 写配置(新)
              Object.assign(配置, 合并)
              回JSON(res, 200, { ok: true, config: 合并 })
            } catch (错误) {
              回JSON(res, 400, { ok: false, error: String(错误?.message || 错误) })
            }
          })
        },
      }),
    )
  })

  ctx.effect(() => {
    路由.push(
      ctx.webServer.register({
        kind: 'exact',
        path: '/dsh-body-fish/open',
        handler: (_req, res) => {
          res.writeHead(302, { location: 桥基址() + '/stage' })
          res.end()
        },
      }),
    )
  })

  // ── 启动 ──────────────────────────────────────────────────────────────────
  ctx.effect(() => {
    日志(`装载（第 ${我的代次} 代）：enabled=${配置.enabled} bridge=${配置.bridgeDir} port=${配置.port}`)
    if (配置.enabled) {
      void (async () => {
        if (await 桥健康(true)) 日志('桥已在运行，不重复拉起')
        else if (配置.autoStartBridge) 拉起桥()
        await 确保视频服务()
      })()
    }
    return () => {
      // 热重载时不要杀掉桥：桥是常驻服务，留着下一个实例接管
      日志('卸载（桥保留）')
    }
  }, 'dsh-body-fish: boot')
}
