#!/usr/bin/env node
/**
 * douyin — 抖音命令行（复用已安装的 dsh-fish-soul 能力，不再重复实现）
 *
 * 用法：
 *   node tools/douyin-cli.mjs status                 登录态 / 阻塞原因 / 今日配额
 *   node tools/douyin-cli.mjs post-note "文本"        发一条图文作品
 *   node tools/douyin-cli.mjs post-video "文本"       发一条视频作品（走 openmotion 出片）
 *   node tools/douyin-cli.mjs dm-list                已有私信会话（本地库）
 *   node tools/douyin-cli.mjs dm-read [--n 20]       最近的评论/私信回复记录（本地库）
 *   node tools/douyin-cli.mjs seen [--n 20]          最近刷到的作品与印象（本地库）
 *   node tools/douyin-cli.mjs dm-send <会话id> "文本" [--yes]   发私信（默认演练，不加 --yes 不真发）
 *
 * 设计取舍（诚实说明）：
 *  - 发布与私信发送都依赖 dsh-fish-soul 的浏览器登录态，所以要先把那套 host 拉起来（脚本里做了）；
 *  - 「读私信」没有可用的拉取接口：fish-soul 是监听式（新消息进来才记录），
 *    所以 dm-read / dm-list 读的是它已经落库的记录，不是实时拉取；
 *  - 作品发布需要创作者中心已登录（postBlockReason 会给出阻塞原因）。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const cmd = (args[0] || 'status').toLowerCase()
const rest = args.slice(1)
const hasFlag = (f) => rest.includes(f)
const numFlag = (f, dflt) => {
  const i = rest.indexOf(f)
  if (i < 0) return dflt
  const v = Number(rest[i + 1])
  return Number.isFinite(v) ? v : dflt
}
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')))
const jsonOut = (o) => console.log(JSON.stringify(o, null, 2))

// ── 找 fish-soul 包与它的运行期依赖 ─────────────────────────────
function fishSoulDir() {
  const env = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(env, 'fish-soul')
}
function pkgRoot() {
  const env = process.env.FISH_SOUL_DIR
  if (env) return env
  return join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop', 'node_modules', 'dsh-fish-soul')
}
const ROOT = pkgRoot()
const libUrl = (name) => pathToFileURL(join(ROOT, 'lib', name)).href

function loadConfig() {
  const p = join(homedir(), '.dsh', 'fish-soul-config.json')
  return JSON.parse(readFileSync(p, 'utf8'))
}

function openDb() {
  return new DatabaseSync(join(fishSoulDir(), 'soul.db'))
}

// ── 只在发布/发送时用到的重量级装配 ─────────────────────────────
async function withSocial(fn) {
  const conf = loadConfig()
  const getDouyin = () => conf.douyin ?? {}
  const db = openDb()
  const log = (...a) => process.stderr.write('[fish-soul] ' + a.join(' ') + '\n')
  const { DouyinHost } = await import(libUrl('channels/douyin-host.js'))
  const { DouyinSocial } = await import(libUrl('douyin-social.js'))
  const { VirtualClock } = await import(libUrl('clock.js'))
  const host = new DouyinHost({ db, getConfig: getDouyin, log })
  await host.start({ resume: true })
  for (let i = 0; i < 30; i++) {
    try {
      await host.checkLogin()
      if (host.loggedIn === true) break
    } catch {}
    await new Promise((r) => setTimeout(r, 1000))
  }
  const social = new DouyinSocial({
    db,
    clock: new VirtualClock(),
    host,
    getConfig: getDouyin,
    callLlm: async () => '',
    worker: null,
    log,
    notify: () => {},
    persona: () => ({ name: '大肥鱼', brief: '' }),
  })
  try {
    return await fn({ host, social, db, conf })
  } finally {
    try {
      await host.stop?.()
    } catch {}
  }
}

// ── 命令实现 ──────────────────────────────────────────────────
async function cmdLightStatus() {
  // 轻量：只读落盘的 cookie 文件，不连 CDP、不抓浏览器（DSH 正在用浏览器时也能查）
  const { douyinSessionHealth, douyinCookiePath } = await import(libUrl('douyin-http.js'))
  const health = (() => {
    try {
      return douyinSessionHealth()
    } catch (e) {
      return 'ERR: ' + e.message
    }
  })()
  const db = openDb()
  const last = db.prepare('SELECT MAX(last_inbound_at) AS t FROM chat_session').get()
  jsonOut({
    ok: true,
    mode: 'light',
    cookieFile: douyinCookiePath(),
    session: health,
    loggedIn: !!health,
    lastInboundAt: last?.t ?? null,
    note: '想查创作者中心是否能发作品，用 status --browser（会连浏览器，DSH 占用时会慢）',
  })
}

async function cmdStatus() {
  if (!hasFlag('--browser')) return cmdLightStatus()
  return withSocial(async ({ host, social }) => {
    const block = (() => {
      try {
        return social.postBlockReason(null)
      } catch (e) {
        return 'postBlockReason 失败：' + e.message
      }
    })()
    const quota = (() => {
      try {
        return social.videoQuotaError?.() ?? null
      } catch (e) {
        return 'videoQuotaError 失败：' + e.message
      }
    })()
    jsonOut({
      ok: true,
      browserRunning: host.running === true,
      loggedIn: host.loggedIn === true,
      ready: social.ready === true,
      notReadyText: safe(() => social.notReadyText()),
      postBlockReason: block || null,
      videoQuotaError: quota || null,
    })
  })
}

function safe(fn) {
  try {
    return fn()
  } catch (e) {
    return 'ERR: ' + e.message
  }
}

async function cmdPost(kind, text) {
  if (!text) throw new Error('缺少作品正文：node tools/douyin-cli.mjs ' + (kind === 'video' ? 'post-video' : 'post-note') + ' "文本"')
  return withSocial(async ({ social }) => {
    const block = safe(() => social.postBlockReason(kind))
    if (block) {
      jsonOut({ ok: false, blocked: block })
      return
    }
    const t0 = Date.now()
    const r = await social.post({ force: true, kind, text })
    jsonOut({ ok: r?.ok === true, kind, ms: Date.now() - t0, result: r })
  })
}

function cmdDmList() {
  const db = openDb()
  const rows = db.prepare('SELECT id, channel, channel_id, title, session_id, last_inbound_at FROM chat_session ORDER BY last_inbound_at DESC').all()
  jsonOut({ ok: true, count: rows.length, sessions: rows })
}

function cmdDmRead(n) {
  const db = openDb()
  const rows = db.prepare('SELECT from_name, content, reply, status, subject, created_real_at FROM social_reply ORDER BY created_real_at DESC LIMIT ?').all(n)
  jsonOut({ ok: true, count: rows.length, replies: rows })
}

function cmdSeen(n) {
  const db = openDb()
  const rows = db.prepare('SELECT aweme_id, title, author, impression, liked, seen_real_at FROM douyin_seen ORDER BY seen_real_at DESC LIMIT ?').all(n)
  jsonOut({ ok: true, count: rows.length, seen: rows })
}

async function cmdDmSend(convId, text) {
  if (!convId || !text) throw new Error('用法：dm-send <会话id> "文本" [--yes]')
  const yes = hasFlag('--yes')
  return withSocial(async ({ social, host }) => {
    const adapter = safe(() => social.driver?.()) ?? null
    const canSend = !!adapter && typeof adapter.send === 'function'
    if (!yes) {
      jsonOut({
        ok: true,
        dryRun: true,
        convId,
        text,
        canSend,
        note: canSend ? '加 --yes 才会真的发出去' : '当前版本拿不到可用的发送器（driver/adapter），只能演练',
        loggedIn: host.loggedIn === true,
      })
      return
    }
    if (!canSend) {
      jsonOut({ ok: false, error: '没有可用的发送器（这个版本的 fish-soul 把发送藏在 DouyinAdapter 里，需要按会话类型传 payload）' })
      return
    }
    const r = await adapter.send(convId, { text })
    jsonOut({ ok: r?.ok !== false, result: r })
  })
}

const HELP = `douyin — 抖音命令行（复用 dsh-fish-soul）
  status                     登录态/阻塞原因/配额
  post-note "文本"           发图文作品
  post-video "文本"          发视频作品
  dm-list                    已有会话
  dm-read [--n 20]           最近的评论/私信回复记录
  seen [--n 20]              最近刷到的作品与印象
  dm-send <会话id> "文本" [--yes]   发私信（默认演练）`

try {
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') console.log(HELP)
  else if (cmd === 'status') await cmdStatus()
  else if (cmd === 'post-note') await cmdPost('note', positional[0])
  else if (cmd === 'post-video') await cmdPost('video', positional[0])
  else if (cmd === 'dm-list') cmdDmList()
  else if (cmd === 'dm-read') cmdDmRead(numFlag('--n', 20))
  else if (cmd === 'seen') cmdSeen(numFlag('--n', 20))
  else if (cmd === 'dm-send') await cmdDmSend(positional[0], positional[1])
  else {
    console.log(HELP)
    process.exitCode = 1
  }
} catch (e) {
  console.error('douyin: ' + (e?.message || e))
  process.exitCode = 1
}
