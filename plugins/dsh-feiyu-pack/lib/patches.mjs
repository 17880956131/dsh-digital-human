/**
 * lib/patches.mjs —— 「鱼」（dsh-fish-soul）本地补丁的体检与修复
 * ==========================================================================
 * 为什么要把这件事做进插件里：
 *   我们给 fish-soul 打的 5 处改动全在 `node_modules/dsh-fish-soul/lib/` 里，
 *   而 `dsh plugin ... add dsh-fish-soul@新版本` 会整包替换 → 补丁全丢。
 *   2026-12-04 从 0.19.17 升到 0.19.30，就发生过一次「升级即失忆」，
 *   当时靠手工回填 5 个文件。这套代码把「体检 + 回填」变成可重复执行的动作。
 *
 * 设计取舍（诚实边界）：
 *   1. 只认「打包时确定的版本」（SUPPORTED 数组）。版本一变，宁可不改、只报警，
 *      也不要把上一版的整文件硬盖到新版本上 —— 那会静默破坏新功能。
 *   2. 每步先判断「标志物在不在」，在就算已就位（幂等），不重复写。
 *   3. 每次写入前备份成 `<文件名>.bak-feiyu-<时间戳>`，写完跑 `node --check`，
 *      语法不过就立刻把备份还原回去。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const PACK_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(PACK_ROOT, 'assets');

/** 只有这些 fish-soul 版本，整文件回填才是安全的（素材就是按它打的）。 */
export const SUPPORTED_VERSIONS = ['0.19.30'];

/** 整文件回填：标志物不存在时，用 assets 里的同名文件覆盖过去。 */
const FILE_ASSETS = [
  { file: 'video-gen.js', marker: 'MASCOT_FILE', why: 'OpenMotion 卡片里的立绘 + @font-face（否则导出被 lint 拒）' },
  { file: 'index-tools.js', marker: 'allowedToPost', why: 'douyin.postFromDsh：让 DSH 自己的会话也能发作品' },
  { file: 'douyin-adapter.js', marker: 'brain-link.js', why: '回复发出后回声给身体 / 记忆中枢' },
];

/** 新增文件：不存在才写。 */
const NEW_FILES = [
  { file: 'brain-link.js', marker: 'export async function 回声', why: '脑桥本体（身体 /api/say + 中枢 /remember）' },
];

/** dshFishSoul 安装目录（可被环境变量覆盖，方便测试）。 */
export function fishSoulRoot() {
  const explicit = String(process.env.DSH_FISH_SOUL_DIR ?? '').trim();
  if (explicit !== '') return explicit;
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'profiles', 'desktop', 'node_modules', 'dsh-fish-soul');
}

export function fishSoulVersion(root = fishSoulRoot()) {
  try {
    return String(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return '';
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function backup(file) {
  const bak = `${file}.bak-feiyu-${stamp()}`;
  try {
    copyFileSync(file, bak);
    return bak;
  } catch {
    return '';
  }
}

function syntaxOk(file) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  return { ok: r.status === 0, error: String(r.stderr ?? '').slice(0, 400) };
}

/** 逐项体检：只读，不改任何文件。 */
export function checkAll(root = fishSoulRoot()) {
  const lib = join(root, 'lib');
  const items = [];
  const version = fishSoulVersion(root);
  items.push({
    id: 'fish-soul-version',
    ok: version !== '',
    detail: version === '' ? '找不到 dsh-fish-soul（没装？）' : `已安装 ${version}${SUPPORTED_VERSIONS.includes(version) ? '' : '（不在打包支持列表里，整文件回填会被跳过）'}`,
  });
  for (const a of FILE_ASSETS) {
    const file = join(lib, a.file);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const ok = text.includes(a.marker);
    items.push({ id: `file:${a.file}`, ok, detail: ok ? `标志物「${a.marker}」在` : `缺标志物「${a.marker}」—— ${a.why}` });
  }
  for (const a of NEW_FILES) {
    const file = join(lib, a.file);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const ok = text.includes(a.marker);
    items.push({ id: `new:${a.file}`, ok, detail: ok ? '已存在' : `不存在 —— ${a.why}` });
  }
  const platformFile = join(lib, 'config-platforms.js');
  const platform = existsSync(platformFile) ? readFileSync(platformFile, 'utf8') : '';
  const platformCount = (platform.match(/postFromDsh/g) ?? []).length;
  items.push({
    id: 'schema:postFromDsh',
    ok: platformCount >= 2,
    detail: platformCount >= 2 ? `两处 schema 都有（${platformCount} 处）` : `只有 ${platformCount} 处，zod 会把未知键剥掉 → 开关失效`,
  });
  const indexFile = join(lib, 'index.js');
  const index = existsSync(indexFile) ? readFileSync(indexFile, 'utf8') : '';
  const wordingOk = index.includes('表情只能点在话后面');
  items.push({
    id: 'prompt:emoji-wording',
    ok: wordingOk,
    detail: wordingOk ? '表情措辞已收紧' : '仍是旧措辞（表情可以当整条回复）',
  });
  return { root, version, ok: items.every((i) => i.ok), items };
}

/**
 * 修复：把缺失的补丁回填。
 * @returns {{ root:string, version:string, changed:string[], skipped:string[], failed:string[] }}
 */
export function repair({ root = fishSoulRoot(), log = () => {} } = {}) {
  const lib = join(root, 'lib');
  const version = fishSoulVersion(root);
  const out = { root, version, changed: [], skipped: [], failed: [] };
  if (!existsSync(lib)) {
    out.failed.push(`没有找到 ${lib}`);
    return out;
  }
  const supported = SUPPORTED_VERSIONS.includes(version);
  const assetDir = join(ASSETS, `fish-soul-${version}`);

  // ① 整文件回填（版本对了才敢盖）
  for (const a of FILE_ASSETS) {
    const target = join(lib, a.file);
    const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
    if (current.includes(a.marker)) { out.skipped.push(`${a.file}：已就位`); continue; }
    if (!supported) { out.skipped.push(`${a.file}：版本 ${version || '未知'} 不在 ${SUPPORTED_VERSIONS.join('/')} 里，跳过（待人工核对）`); continue; }
    const source = join(assetDir, a.file);
    if (!existsSync(source)) { out.failed.push(`${a.file}：素材缺失 ${source}`); continue; }
    const bak = backup(target);
    try {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
      const chk = syntaxOk(target);
      if (!chk.ok) {
        if (bak !== '') copyFileSync(bak, target);
        out.failed.push(`${a.file}：写入后语法错，已还原（${chk.error.split('\n')[0]}）`);
        continue;
      }
      out.changed.push(`${a.file}：已回填${bak !== '' ? `（备份 ${bak.split(/[\\/]/).pop()}）` : ''}`);
      log(`[feiyu-pack] 回填 ${a.file}`);
    } catch (error) {
      out.failed.push(`${a.file}：${error?.message ?? error}`);
    }
  }

  // ② 新增文件
  for (const a of NEW_FILES) {
    const target = join(lib, a.file);
    const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
    if (current.includes(a.marker)) { out.skipped.push(`${a.file}：已存在`); continue; }
    if (!supported) { out.skipped.push(`${a.file}：版本不匹配，跳过`); continue; }
    const source = join(assetDir, a.file);
    if (!existsSync(source)) { out.failed.push(`${a.file}：素材缺失`); continue; }
    try {
      copyFileSync(source, target);
      const chk = syntaxOk(target);
      if (!chk.ok) { out.failed.push(`${a.file}：语法错（${chk.error.split('\n')[0]}）`); continue; }
      out.changed.push(`${a.file}：已创建`);
      log(`[feiyu-pack] 新建 ${a.file}`);
    } catch (error) {
      out.failed.push(`${a.file}：${error?.message ?? error}`);
    }
  }

  // ③ schema 两处插入（不整文件覆盖，逐行插）
  try {
    const file = join(lib, 'config-platforms.js');
    if (existsSync(file)) {
      let text = readFileSync(file, 'utf8');
      const count = (text.match(/postFromDsh/g) ?? []).length;
      if (count >= 2) {
        out.skipped.push('config-platforms.js：已就位');
      } else {
        const anchor = 'shareCard: z.boolean().default(false),';
        const lines = text.split(/\r?\n/);
        let inserted = 0;
        const next = [];
        for (const line of lines) {
          next.push(line);
          if (line.includes(anchor) && inserted < 2) {
            const indent = (line.match(/^\s*/) ?? [''])[0];
            next.push(`${indent}postFromDsh: z.boolean().default(false), // 联动包补丁：允许 DSH 自己的会话发作品`);
            inserted += 1;
          }
        }
        if (inserted > 0) {
          const bak = backup(file);
          writeFileSync(file, next.join('\n'), 'utf8');
          const chk = syntaxOk(file);
          if (!chk.ok) {
            if (bak !== '') copyFileSync(bak, file);
            out.failed.push(`config-platforms.js：语法错已还原`);
          } else {
            out.changed.push(`config-platforms.js：插入 ${inserted} 处 postFromDsh`);
          }
        } else {
          out.failed.push('config-platforms.js：找不到 shareCard 锚点');
        }
      }
    } else {
      out.failed.push('config-platforms.js：文件不存在');
    }
  } catch (error) {
    out.failed.push(`config-platforms.js：${error?.message ?? error}`);
  }

  // ④ 表情措辞（字符串替换，不整文件覆盖）
  try {
    const file = join(lib, 'index.js');
    if (existsSync(file)) {
      let text = readFileSync(file, 'utf8');
      if (text.includes('表情只能点在话后面')) {
        out.skipped.push('index.js 表情措辞：已就位');
      } else {
        const pairs = [
          [
            '`单独一段只写表情名会发成表情，这些确认能用：${douyinNames.map((n) => `[${n}]`).join(\' \')}；`',
            '`表情只能点在话后面（单独一段只写表情名确实会发成表情，但别拿它当整条回复：对方在说事、给了信息、问了问题，都必须有字面回应；同一个人别连着两次发同一个）；确认能用：${douyinNames.map((n) => `[${n}]`).join(\' \')}；`',
          ],
          [
            '`单独一段只写表情名会发成表情，这些确认能用：${DOUYIN_EMOJI_FALLBACK.map((n) => `[${n}]`).join(\' \')}；`',
            '`表情只能点在话后面（单独一段只写表情名确实会发成表情，但别拿它当整条回复：对方在说事、给了信息、问了问题，都必须有字面回应；同一个人别连着两次发同一个）；确认能用：${DOUYIN_EMOJI_FALLBACK.map((n) => `[${n}]`).join(\' \')}；`',
          ],
        ];
        let hit = 0;
        for (const [search, replace] of pairs) {
          if (text.includes(search)) { text = text.split(search).join(replace); hit += 1; }
        }
        if (hit > 0) {
          const bak = backup(file);
          writeFileSync(file, text, 'utf8');
          const chk = syntaxOk(file);
          if (!chk.ok) {
            if (bak !== '') copyFileSync(bak, file);
            out.failed.push('index.js：语法错已还原');
          } else {
            out.changed.push(`index.js：表情措辞替换 ${hit} 处`);
          }
        } else {
          out.skipped.push('index.js 表情措辞：旧措辞没找到（上游可能已改），跳过');
        }
      }
    } else {
      out.failed.push('index.js：文件不存在');
    }
  } catch (error) {
    out.failed.push(`index.js：${error?.message ?? error}`);
  }

  return out;
}

/** 把体检结果压成一行，给日志/路由用。 */
export function brief(report) {
  const bad = report.items.filter((i) => !i.ok).map((i) => i.id);
  return bad.length === 0 ? `补丁齐全（fish-soul ${report.version}）` : `缺 ${bad.length} 项：${bad.join(', ')}`;
}

/* ───────── dsh-pet：把「说一句」暴露成同进程服务（桌面小人 = 身体的关键一跳） ─────────
   外部 curl POST /dsh-pet-7340/broadcast 会 401（要 DSH 登录态），但 dsh-pet 在同一个进程里
   ctx.provide('petApi7340')。只要给它加一个 say(petId, payload) 方法，其它插件就能直接把 DSH
   的回复交给桌宠念 —— 不用 HTTP、不吃登录态。dsh-pet 升级会覆盖这一段，所以纳入体检。 */
export const PET_MARK = 'say: (petId, payload) =>';

const PET_SNIPPET = [
  '\t\t,',
  '\t\t/* feiyu-pack 补丁：让同进程的插件把一句话交给桌宠念（等价于 /broadcast 的写状态）。 */',
  '\t\tsay: (petId, payload) => {',
  '\t\t\tconst o = payload && typeof payload === "object" ? payload : {};',
  '\t\t\tconst text = String(o.text ?? "").trim();',
  '\t\t\tif (!text) return { ok: false, reason: "text-required" };',
  '\t\t\tconst id = String(petId ?? "").trim() || "main";',
  '\t\t\tstate.writePet(id, "say", {',
  '\t\t\t\ttext: text.slice(0, 2000),',
  '\t\t\t\tduration: Number.isFinite(o.duration) ? o.duration : 6000,',
  '\t\t\t\t...(o.speak === true ? { voiceTo: o.voiceTo === "web" ? "web" : "desktop" } : {}),',
  '\t\t\t\t...(o.image ? { image: String(o.image) } : {}),',
  '\t\t\t\t...(o.anim ? { anim: String(o.anim) } : {}),',
  '\t\t\t\t...(o.url ? { url: String(o.url) } : {})',
  '\t\t\t});',
  '\t\t\treturn { ok: true, petId: id };',
  '\t\t}',
  '\t});',
].join('\r\n');

export function petLibPath() {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', 'desktop', 'node_modules', 'dsh-pet', 'lib', 'index.js');
}

export function checkPet(log = () => {}) {
  const f = petLibPath();
  if (!existsSync(f)) return { id: 'patch:dsh-pet-say', ok: false, detail: '没装 dsh-pet（可忽略：说明你用的是网页舞台）' };
  const src = readFileSync(f, 'utf8');
  const ok = src.includes(PET_MARK);
  log('[feiyu-pack] dsh-pet 说一句服务：' + (ok ? '在' : '缺'));
  return { id: 'patch:dsh-pet-say', ok, detail: ok ? 'petApi7340.say 已在' : '缺 petApi7340.say（桌宠念不了）', file: f };
}

export function repairPet(log = () => {}) {
  const f = petLibPath();
  if (!existsSync(f)) return { ok: false, changed: false, detail: '没装 dsh-pet' };
  let src = readFileSync(f, 'utf8');
  if (src.includes(PET_MARK)) return { ok: true, changed: false, detail: '已是最新' };
  const anchor = '\t\t\tlist: listChatMemoryProviders\r\n\t\t}\r\n\t});';
  if (!src.includes(anchor)) {
    log('[feiyu-pack] dsh-pet 锚点变了，跳过（版本可能大改）');
    return { ok: false, changed: false, detail: '锚点没找到' };
  }
  const bak = f + '.bak-feiyu-' + Date.now();
  writeFileSync(bak, src, 'utf8');
  src = src.replace(anchor, '\t\t\tlist: listChatMemoryProviders\r\n\t\t}\r\n' + PET_SNIPPET);
  writeFileSync(f, src, 'utf8');
  log('[feiyu-pack] dsh-pet 已补 say 服务（备份 ' + bak + '）');
  return { ok: true, changed: true, detail: '已打补丁' };
}