/**
 * lib/index.js —— dsh-feiyu-pack：大肥鱼联动包（宿主插件）
 * ==========================================================================
 * 它把「四件本来各自为政的事」收成一个插件：
 *
 *   ① 身体    赛博小雅桥（cyber-xiaoya-live → 127.0.0.1:8795/stage）
 *             本地立绘 + edge-tts + 舞台页播放；DSH 的回复由 dsh-body-fish 念到这里
 *   ② 记忆    记忆中枢（~/.dsh/brain/hub.mjs → 127.0.0.1:8796）
 *             事实层 memories.json / 事件层灵枢 / 场景层 soul.db 的统一读写口
 *   ③ 渲染    OpenMotion（preview.ts → 127.0.0.1:4173）
 *             把文字做成 1080x1920 的卡片视频，供「鱼」发抖音
 *   ④ 鱼      dsh-fish-soul 的 5 处本地补丁的体检 / 回填
 *             （升级整包替换后必做，见 lib/patches.mjs）
 *
 * 不重复实现的东西（明确边界）：
 *   - 身体那边「念回复」的逻辑在 dsh-body-fish（它订阅 session/event）；
 *     这里只保证桥活着的，并且在它没起时替它拉起来。
 *   - 抖音的登录、私信、发作品都在 dsh-fish-soul 本体里，这里只补通路。
 *   - TTS 走桥自带的 edge-tts（审计过的单一实现），不再引第二份。
 */
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { brief, checkAll, checkPet, fishSoulVersion, repair, repairPet } from './patches.mjs';
import { 起联动, 运行态 as 联动态 } from './petlink.mjs';

const PACK_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = join(PACK_ROOT, 'state');
const CONFIG_FILE = join(STATE_DIR, 'config.json');

export const name = 'dsh-feiyu-pack';
export const inject = ['webServer'];

const DEFAULTS = {
  enabled: true,
  autoRepair: true,
  autoStartServices: true,
  body: {
    healthURL: 'http://127.0.0.1:8795/api/health',
    stageURL: 'http://127.0.0.1:8795/stage',
    dir: 'C:/Users/17880/cyber-xiaoya-live',
    python: 'C:/Users/17880/cyber-xiaoya-live/.venv/Scripts/python.exe',
    args: ['-m', 'src.main', '--no-browser', '--port', '8795'],
  },
  hub: {
    healthURL: 'http://127.0.0.1:8796/health',
    dir: 'C:/Users/17880/.dsh/brain',
    script: 'hub.mjs',
  },
  render: {
    healthURL: 'http://127.0.0.1:4173/api/health',
    startScript: 'C:/Users/17880/Desktop/Tiandao-system/scripts/start_openmotion_preview.cmd',
  },
  /* Live2D 舞台（2026-12-04）：真骨骼身体，8111。dsh-body-fish 的 speakVia=live2d 就指这里。 */
  stage: {
    healthURL: 'http://127.0.0.1:8111/api/health',
    stageURL: 'http://127.0.0.1:8111/?model=models/hibiki/hibiki.model.json',
    startScript: 'C:/Users/17880/Desktop/Tiandao-system/scripts/start_live2d_stage.cmd',
  },
  answer: { enabled: true },
  ask: {
    poll: true,
    intervalMs: 1500,
    sessionId: '',
  },
  /* 自传日记（2026-12-04 合并 zhiming self.md 的做法）：每天 23 点把当天记忆摘要追加到 self.md。 */
  diary: {
    enabled: true,
    hour: 23,
    dir: 'C:/Users/17880/.dsh/brain',
    file: 'self.md',
    hubURL: 'http://127.0.0.1:8796',
    n: 40,
    days: 1,
  },
  /* 桌宠联动（2026-12-04）：记忆摘要写给鱼 + 抖音动静冒泡到桌面小人。 */
  petlink: {
    hubURL: 'http://127.0.0.1:8796',
    digestFile: 'C:/Users/17880/.dsh/fish-soul/memory-digest.txt',
    digestMinutes: 2,
    digestN: 16,
    digestDays: 120,
    petWatch: true,
    petWatchSeconds: 20,
    petWatchSpeak: false,
    speakWho: ['星理星云', '主人'],
    speakMinGapSeconds: 120,
    stateFile: 'C:/Users/17880/.dsh/brain/pet-watch.json',
  },
};

/* 落盘：宿主日志只在 GUI 里能看到，排查时得能 tail —— 写 state/host.log，超 512KB 轮转一次。 */
const LOG_FILE = join(STATE_DIR, 'host.log');
function 落盘(级别, msg) {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > 512 * 1024) {
      renameSync(LOG_FILE, join(STATE_DIR, 'host.log.1'));
    }
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${级别} ${String(msg)}\n`, 'utf8');
  } catch { /* 日志失败不影响功能 */ }
}

function 读配置() {  try {
    const raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
    return 深合并(DEFAULTS, raw);
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function 深合并(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base?.[k] && typeof base[k] === 'object'
      ? 深合并(base[k], v)
      : v;
  }
  return out;
}

function 写配置(next) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

async function 取JSON(url, ms = 2500) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal });
    if (!r.ok) return { ok: false, status: r.status };
    return { ok: true, data: await r.json().catch(() => ({})) };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  } finally {
    clearTimeout(t);
  }
}

function 起进程(command, args, options) {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    ...options,
  });
  child.on('error', () => {});
  child.unref();
  return child.pid ?? 0;
}

/* ───────────────────────── 服务体检 / 拉起 ───────────────────────── */

async function 身体健康(cfg) {
  const r = await 取JSON(cfg.body.healthURL);
  if (!r.ok) return { healthy: false, why: r.status ?? r.error ?? 'no-reply' };
  const phase = String(r.data?.phase ?? '');
  return { healthy: phase === 'live' || phase === 'idle', phase };
}

async function 中枢健康(cfg) {
  const r = await 取JSON(cfg.hub.healthURL);
  if (!r.ok) return { healthy: false, why: r.status ?? r.error ?? 'no-reply' };
  return { healthy: r.data?.ok !== false, data: r.data };
}

async function 渲染健康(cfg) {
  const r = await 取JSON(cfg.render.healthURL);
  if (!r.ok) return { healthy: false, why: r.status ?? r.error ?? 'no-reply' };
  const service = String(r.data?.service ?? '');
  return { healthy: service === 'motion-preview' && r.data?.ready !== false, service };
}

async function 舞台健康(cfg) {
  const r = await 取JSON(cfg.stage.healthURL);
  if (!r.ok) return { healthy: false, why: r.status ?? r.error ?? 'no-reply' };
  const ok = r.data?.ok === true;
  return { healthy: ok, engine: r.data?.engine };
}

async function 等健康(probe, cfg, 次数 = 20, 间隔 = 1500) {
  for (let i = 0; i < 次数; i += 1) {
    const s = await probe(cfg);
    if (s.healthy) return true;
    await new Promise((r) => setTimeout(r, 间隔));
  }
  return false;
}

/* ───────────────────────── 插件主体 ───────────────────────── */

export function apply(ctx, rawConfig) {
  const 配置 = 深合并(DEFAULTS, rawConfig ?? 读配置());
  const 日志 = (msg) => { try { ctx.logger?.info?.(`[feiyu-pack] ${msg}`); } catch { /* 忽略 */ } 落盘('info', msg); };
  const 告警 = (msg) => { try { ctx.logger?.warn?.(`[feiyu-pack] ${msg}`); } catch { /* 忽略 */ } 落盘('warn', msg); };
  const 代次 = { 开始: Date.now(), 补丁: null, 服务: null, 最近修复: null };
  const 全局键 = Symbol.for('dsh-feiyu-pack.全局');
  const 前一代 = globalThis[全局键];
  if (前一代 && typeof 前一代.退场 === 'function') {
    try { 前一代.退场(); } catch { /* 忽略 */ }
  }
  globalThis[全局键] = { 退场: () => {}, 代次 };

  const state = {
    patchReport: null,
    lastRepair: null,
    serviceLog: [],
  };

  /* ───────────── 闭环：舞台页的话 → DSH 会话（2026-12-04） ─────────────
   * 舞台页在本地身体模式下把输入写进桥的 /api/local/ask 信箱；这里每 1.5 秒取一次，
   * 用 agent.followup(createUserMessage(...)) 注入目标会话 —— 于是「她」的回答由
   * 同一个大脑产出，再由 dsh-body-fish 推回 /api/say 让画面上那张脸开口。
   * 会话选择顺序：指定 sessionId > 配置 ask.sessionId > session.seq 最大的那个。
   * 为什么让插件来取、而不是舞台页直接打 DSH：DSH 的 webServer 有鉴权，跨 origin 的
   * fetch 会 401；而插件是本进程内的，不需要令牌。
   */
  const 注入态 = { last: 0, 次数: 0, 目标: '', 失败: 0, 最近: null };

  function 桥基址() {
    try { return new URL(配置.body.healthURL).origin; } catch { return 'http://127.0.0.1:8795'; }
  }

  function 会话服务() {
    try { return ctx.get?.('agents') ?? ctx.agents; } catch { return null; }
  }

  function 会话列表() {
    try {
      const svc = 会话服务();
      const list = typeof svc?.list === 'function' ? svc.list() : [];
      return Array.isArray(list) ? list : [];
    } catch { return []; }
  }

  function 选目标(sessionId) {
    const svc = 会话服务();
    const id = String(sessionId || 配置.ask.sessionId || '').trim();
    if (id && typeof svc?.get === 'function') return svc.get(id) ?? null;
    const list = 会话列表().filter((a) => a && a.session);
    if (list.length === 0) return null;
    list.sort((a, b) => Number(b.session?.seq ?? 0) - Number(a.session?.seq ?? 0));
    return list[0];
  }

  async function 造用户消息(text) {
    try {
      const mod = await import('@deepseek-ai/dsh-llm');
      if (typeof mod?.createUserMessage === 'function') {
        return mod.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } });
      }
    } catch { /* 解析不到就手工构造：createMessage 只做 id=randomUUID + 深冻结 */ }
    const { randomUUID } = await import('node:crypto');
    return Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([{ type: 'text', text }]),
      source: Object.freeze({ kind: 'user' }),
    });
  }

  async function 注入会话(text, sessionId) {
    const t = String(text ?? '').trim();
    if (!t) return { ok: false, error: '空文本' };
    const agent = 选目标(sessionId);
    if (!agent) return { ok: false, error: '没有可注入的会话（先在 DSH 里开一个会话）' };
    const 消息 = await 造用户消息(t);
    agent.followup(消息);
    注入态.次数 += 1;
    注入态.目标 = String(agent.session?.id ?? agent.sessionId ?? agent.id ?? '');
    注入态.最近 = { at: Date.now(), text: t.slice(0, 200), 目标: 注入态.目标 };
    日志(`注入会话 ${注入态.目标}：${t.slice(0, 40)}`);
    return { ok: true, sessionId: 注入态.目标, text: t, 次数: 注入态.次数 };
  }

  let 询问定时 = null;
  function 起询问循环() {
    if (!配置.ask.poll || 询问定时) return;
    /* 先对齐到当前 seq：否则插件一装载，就把桥里积压的旧输入全部重放一遍。 */
    void (async () => {
      try {
        const r = await 取JSON(`${桥基址()}/api/local/ask?after=999999`, 2500);
        const seq = Number(r?.data?.seq ?? 0);
        if (r.ok && seq > 注入态.last) { 注入态.last = seq; 日志(`对齐信箱 seq=${seq}（旧输入不重放）`); }
      } catch { /* 桥没起也没关系，下一轮再说 */ }
    })();
    询问定时 = setInterval(() => {
      void (async () => {
        try {
          const r = await 取JSON(`${桥基址()}/api/local/ask?after=${Number(注入态.last) || 0}`, 2500);
          if (!r.ok) { 注入态.失败 += 1; return; }
          const items = Array.isArray(r.data?.items) ? r.data.items : [];
          for (const it of items) {
            注入态.last = Number(it?.seq) || 注入态.last;
            const 结果 = await 注入会话(it?.text);
            if (!结果.ok) { 注入态.失败 += 1; 告警(`注入失败 seq=${it?.seq}：${结果.error}`); }
          }
        } catch { 注入态.失败 += 1; }
      })();
    }, Number(配置.ask.intervalMs) || 1500);
    询问定时.unref?.();
  }

  async function 服务全景() {
    const [body, hub, render, stage] = await Promise.all([
      身体健康(配置), 中枢健康(配置), 渲染健康(配置), 舞台健康(配置),
    ]);
    return {
      body: { ...body, stage: 配置.body.stageURL },
      hub,
      render: { ...render, url: 配置.render.healthURL },
      stage: { ...stage, url: 配置.stage.stageURL },
    };
  }

  async function 确保服务() {
    const 动作 = [];
    const body = await 身体健康(配置);
    if (!body.healthy && 配置.autoStartServices) {
      try {
        起进程(配置.body.python, 配置.body.args, { cwd: 配置.body.dir });
        动作.push('拉起身体桥');
        await 等健康(身体健康, 配置, 24, 1500);
      } catch (error) { 告警(`身体桥拉不起来：${error?.message ?? error}`); }
    }
    const hub = await 中枢健康(配置);
    if (!hub.healthy && 配置.autoStartServices) {
      const script = join(配置.hub.dir, 配置.hub.script);
      if (existsSync(script)) {
        try {
          mkdirSync(join(配置.hub.dir, 'logs'), { recursive: true });
          起进程(process.execPath, [script], { cwd: 配置.hub.dir });
          动作.push('拉起记忆中枢');
          await 等健康(中枢健康, 配置, 16, 1000);
        } catch (error) { 告警(`记忆中枢拉不起来：${error?.message ?? error}`); }
      } else {
        告警(`记忆中枢脚本不存在：${script}`);
      }
    }
    const render = await 渲染健康(配置);
    if (!render.healthy && 配置.autoStartServices && existsSync(配置.render.startScript)) {
      try {
        起进程(配置.render.startScript, [], { cwd: dirname(配置.render.startScript), shell: true });
        动作.push('拉起渲染服务');
        await 等健康(渲染健康, 配置, 20, 1500);
      } catch (error) { 告警(`渲染服务拉不起来：${error?.message ?? error}`); }
    }
    const stage = await 舞台健康(配置);
    if (!stage.healthy && 配置.autoStartServices && existsSync(配置.stage.startScript)) {
      try {
        起进程(配置.stage.startScript, [], { cwd: dirname(配置.stage.startScript), shell: true });
        动作.push('拉起 Live2D 舞台');
        await 等健康(舞台健康, 配置, 24, 1500);
      } catch (error) { 告警(`Live2D 舞台拉不起来：${error?.message ?? error}`); }
    }
    state.serviceLog = 动作;
    return 动作;
  }

  function 体检补丁({ 修复 = false } = {}) {
    let report = checkAll(undefined);
  const 桌宠体检 = checkPet(日志);
    state.patchReport = report;
    if (!report.ok && 修复) {
      const 桌宠修复 = repairPet(日志);
    const r = repair({ log: 日志 });
      state.lastRepair = r;
      report = checkAll(undefined);
      state.patchReport = report;
      if (r.changed.length > 0) 日志(`已回填补丁：${r.changed.join('；')}`);
      if (r.failed.length > 0) 告警(`补丁回填失败：${r.failed.join('；')}`);
    }
    return report;
  }

  // 启动：体检补丁（默认自动修）→ 服务拉起 → 起定时器
  void (async () => {
    日志(`装载（第 ${代次.开始} 代）`);
    try {
      体检补丁({ 修复: 配置.autoRepair });
      日志(`补丁体检：${brief(state.patchReport)}`);
    } catch (error) {
      告警(`补丁体检异常：${error?.message ?? error}`);
    }
    try {
      const 动作 = await 确保服务();
      日志(动作.length > 0 ? `服务拉起：${动作.join('、')}` : '三件服务都已在跑，不重复拉起');
    } catch (error) {
      告警(`服务拉起异常：${error?.message ?? error}`);
    }
    try {
      起询问循环();
      if (配置.ask.poll) 日志(`闭环已开：舞台页输入每 ${配置.ask.intervalMs}ms 注入 DSH 会话`);
    } catch (error) {
      告警(`闭环启动异常：${error?.message ?? error}`);
    }
    try {
  try {
    // Cordis 4：会话事件是根作用域（插件作用域上的 ctx 收不到），body-fish 也是这么挂的
    const 根ctx = ctx[Symbol.for('cordis.root')] ?? ctx
    根ctx.on('session/event', (会话, 事件) => {
      if (配置.answer && 配置.answer.enabled === false) return
      const 类型 = String(事件?.type ?? '')
      if (!/^assistant\//.test(类型)) {
        // 首次见到的事件类型记一行，出问题时能直接看出钩子收没收到东西
        try {
          const 见过 = (运行态.答案见过 ??= new Set())
          if (!见过.has(类型) && 见过.size < 40) { 见过.add(类型); 日志('答案钩子见到事件：' + 类型) }
        } catch { /* 忽略 */ }
        return
      }
      const 文 = 抠正文(事件)
      if (文 === '') return
      const 会话id = 会话?.id ?? 会话?.sessionId ?? ''
      void 推回答(文, 会话id).then((r) => {
        if (r && r.ok) 运行态.回答推送 = (运行态.回答推送 ?? 0) + 1
      })
    }, 'dsh-feiyu-pack: answer-relay')
  } catch (e) {
    告警('回答转推没挂上：' + String(e?.message ?? e))
  }
      const 停联动 = 起联动(配置.petlink, ctx, 日志);
      ctx.effect(() => () => { try { 停联动(); } catch { /* 忽略 */ } }, 'dsh-feiyu-pack: petlink');
    } catch (error) {
      告警(`桌宠联动启动异常：${error?.message ?? error}`);
    }
  })();
  /* ── 自传日记（合并 zhiming self.md）：每天到点把当天记忆摘要追加进 self.md ──
     不重新生成文字，只做"按天落盘"：内容和记忆中枢的 /digest 一致，避免又一套编造。 */
  const 日记状态文件 = join(STATE_DIR, 'diary-state.json');
  function 读日记状态() {
    try { return JSON.parse(readFileSync(日记状态文件, 'utf8')); } catch { return {}; }
  }
  function 写日记状态(obj) {
    try { mkdirSync(STATE_DIR, { recursive: true }); writeFileSync(日记状态文件, JSON.stringify(obj, null, 2)); } catch { /* 忽略 */ }
  }
  async function 写今日日记(强制 = false) {
    const cfg = 配置.diary;
    if (!cfg?.enabled && !强制) return { ok: false, why: 'disabled' };
    const now = new Date();
    const 今天 = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const st = 读日记状态();
    if (!强制 && st.last === 今天) return { ok: true, skipped: 'already', date: 今天 };
    if (!强制 && now.getHours() < Number(cfg.hour ?? 23)) return { ok: false, why: 'too-early', hour: now.getHours() };
    const r = await 取JSON(`${cfg.hubURL}/digest?n=${Number(cfg.n ?? 40)}&days=${Number(cfg.days ?? 1)}`);
    if (!r.ok) { 告警(`日记取记忆失败：${r.status ?? r.error ?? 'no-reply'}`); return { ok: false, why: 'hub' }; }
    const 条目 = (r.data?.items ?? []).map((it) => `- [${it.scope}/${it.kind}] ${String(it.text ?? '').replace(/\s+/g, ' ').slice(0, 200)}`);
    if (!条目.length) { 写日记状态({ ...st, last: 今天, empty: true }); return { ok: true, empty: true, date: 今天 }; }
    const 段落 = `\n## ${今天}\n\n${条目.join('\n')}\n`;
    try {
      mkdirSync(cfg.dir, { recursive: true });
      appendFileSync(join(cfg.dir, cfg.file), 段落, 'utf8');
    } catch (error) { 告警(`写 self.md 失败：${error?.message ?? error}`); return { ok: false, why: 'fs' }; }
    写日记状态({ last: 今天, at: Date.now(), count: 条目.length });
    日志(`今日自传已追加：${今天}（${条目.length} 条）→ ${cfg.file}`);
    return { ok: true, date: 今天, count: 条目.length };
  }
  const 日记定时器 = setInterval(() => { void 写今日日记(); }, 10 * 60 * 1000);
  日记定时器.unref?.();
  ctx.effect(() => () => { clearInterval(日记定时器); }, 'dsh-feiyu-pack: diary');
  代次.日记 = { file: join(配置.diary.dir, 配置.diary.file), hour: 配置.diary.hour };

  const 体检定时 = setInterval(() => {
    try { 体检补丁({ 修复: 配置.autoRepair }); } catch { /* 忽略 */ }
  }, 10 * 60 * 1000);
  体检定时.unref?.();
  ctx.effect(() => () => clearInterval(体检定时), 'dsh-feiyu-pack: patch-timer');

  /* ───────────── 路由（和 dsh-voice-notify / dsh-body-fish 同形状） ───────────── */

  const 回复 = (res, code, body) => {
    res.statusCode = code;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  };

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-feiyu-pack/status',
    handler: async (req, res) => {
      try {
        const 补丁 = 体检补丁({ 修复: false });
        const 服务 = await 服务全景();
        回复(res, 200, {
          ok: true,
          pack: 'dsh-feiyu-pack',
          version: '1.0.0',
          config: 配置,
          fishSoul: { version: fishSoulVersion(), patchOk: 补丁.ok, patchSummary: brief(补丁), items: 补丁.items },
          services: 服务,
          serviceLog: state.serviceLog,
          lastRepair: state.lastRepair,
          注入: 注入态,
          联动: 联动态,
        });
      } catch (error) {
        回复(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-feiyu-pack: route-status');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-feiyu-pack/repair',
    handler: async (req, res) => {
      if (req.method !== 'POST') return 回复(res, 405, { ok: false, error: '用 POST' });
      try {
        const 桌宠修复 = repairPet(日志);
    const r = repair({ log: 日志 });
        const 补丁 = 体检补丁({ 修复: false });
        state.lastRepair = r;
        回复(res, 200, { ok: 补丁.ok, repair: r, patchSummary: brief(补丁), items: 补丁.items });
      } catch (error) {
        回复(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-feiyu-pack: route-repair');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-feiyu-pack/services',
    handler: async (req, res) => {
      try {
        if (req.method === 'POST') await 确保服务();
        回复(res, 200, { ok: true, services: await 服务全景(), serviceLog: state.serviceLog });
      } catch (error) {
        回复(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-feiyu-pack: route-services');

  // 热更配置：POST 覆盖 state/config.json（只接受对象）
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-feiyu-pack/config',
    handler: async (req, res) => {
      try {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) return 回复(res, 400, { ok: false, error: '要一个对象' });
        const next = 深合并(配置, body);
        写配置(next);
        回复(res, 200, { ok: true, config: next, note: '部分字段要重载插件才生效' });
      } catch (error) {
        回复(res, 400, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-feiyu-pack: route-config');

  /* 手动注入：POST /dsh-feiyu-pack/say {"text":"...","sessionId":"可选"} → 进 DSH 会话 */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-feiyu-pack/say',
    handler: async (req, res) => {
      if (req.method !== 'POST') return 回复(res, 405, { ok: false, error: '用 POST' });
      try {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const r = await 注入会话(body?.text, body?.sessionId);
        回复(res, r.ok ? 200 : 409, r);
      } catch (error) {
        回复(res, 400, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-feiyu-pack: route-say');

  /* 列出可注入的会话 + 当前注入态（排查用） */
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-feiyu-pack/agents',
    handler: async (req, res) => {
      try {
        const list = 会话列表().map((a) => ({
          id: String(a?.session?.id ?? a?.sessionId ?? ''),
          seq: Number(a?.session?.seq ?? 0),
          status: String(a?.status ?? ''),
          title: String(a?.session?.title ?? ''),
        })).filter((x) => x.id);
        list.sort((a, b) => b.seq - a.seq);
        回复(res, 200, {
          ok: true,
          count: list.length,
          agents: list,
          pinned: 配置.ask.sessionId || '',
          注入: 注入态,
          联动: 联动态,
          note: 'POST /dsh-feiyu-pack/say {text, sessionId?} 注入；舞台页输入走桥的 /api/local/ask',
        });
      } catch (error) {
        回复(res, 500, { ok: false, error: String(error?.message ?? error) });
      }
    },
  }), 'dsh-feiyu-pack: route-agents');

  日志('路由已挂：/dsh-feiyu-pack/{status,repair,services,config,say,agents}');
}

/** 从会话事件里抠出正文（只认 assistant/message 的 text 块）。 */
function 抠正文(事件) {
  const 块 = 事件?.data?.message?.content ?? 事件?.data?.content ?? 事件?.message?.content
  if (!Array.isArray(块)) return ''
  return 块.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('').trim()
}

/** 把 DSH 的一句话推给桥的回答信箱（鱼侧从这里取答 → 一个大脑、一份上下文）。 */
async function 推回答(文本, 会话id) {
  try {
    return await 发JSON(`${桥基址()}/api/local/answer`, { text: 文本, session: String(会话id ?? '') }, 8000)
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}


/** 常驻目录（便于外部脚本读报告）。 */
export const paths = { root: PACK_ROOT, state: STATE_DIR, config: CONFIG_FILE };
