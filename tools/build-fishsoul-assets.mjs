#!/usr/bin/env node
/**
 * 生成 dsh-feiyu-pack 需要的 fish-soul 补丁素材（assets/fish-soul-<版本>/）。
 *
 * 为什么不把这些文件放进仓库：
 *   那 5 个文件是第三方包 dsh-fish-soul 的产物，直接再分发有许可风险。
 *   所以仓库只放「怎么改」的脚本，素材在用户机器上用本脚本从已安装的包里现生成。
 *
 * 用法（先装好 dsh-fish-soul，版本必须是 0.19.30）：
 *   node tools/build-fishsoul-assets.mjs
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const 支持版本 = '0.19.30';
const 本仓库 = dirname(fileURLToPath(import.meta.url));
const dshHome = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? '', '.dsh');
const 包根 = process.env.DSH_FISH_SOUL_DIR ?? join(dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-fish-soul');
const 素材目录 = join(本仓库, '..', 'packages', 'dsh-feiyu-pack', 'assets', `fish-soul-${支持版本}`);

if (!existsSync(join(包根, 'package.json'))) {
  console.error(`[assets] 找不到 dsh-fish-soul：${包根}`);
  process.exit(1);
}
const 版本 = JSON.parse(readFileSync(join(包根, 'package.json'), 'utf8')).version;
if (版本 !== 支持版本) {
  console.error(`[assets] 版本不匹配：装的是 ${版本}，本仓库的补丁按 ${支持版本} 写的。`);
  console.error('        先 dsh plugin --profile desktop add dsh-fish-soul@' + 支持版本);
  process.exit(2);
}

mkdirSync(素材目录, { recursive: true });
const 要拷 = ['video-gen.js', 'index-tools.js', 'douyin-adapter.js', 'config-platforms.js', 'index.js'];
for (const 文件 of 要拷) {
  const 源 = join(包根, 'lib', 文件);
  if (!existsSync(源)) { console.warn(`[assets] 缺文件，跳过：${文件}`); continue; }
  copyFileSync(源, join(素材目录, 文件));
  console.log(`[assets] ${文件}`);
}

// brain-link.js 上游 0.19.20 之后删掉了，由 pack 的 repair() 自己重建，这里只留说明
writeFileSync(join(素材目录, 'README.txt'),
  `本目录由 tools/build-fishsoul-assets.mjs 从已安装的 dsh-fish-soul@${版本} 生成，不是从仓库下载的。\n` +
  'dsh-feiyu-pack 的 repair() 会把这里的文件回填到 dsh-fish-soul/lib/ 并打上我们的改动标记；\n' +
  'brain-link.js 由 repair() 重新生成（上游已删除该文件）。\n', 'utf8');
console.log(`[assets] 完成 → ${素材目录}`);
