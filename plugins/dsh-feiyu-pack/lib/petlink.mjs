/**
 * 桌宠联动：把「记忆中枢」和「抖音鱼」的动静，变成桌面小人的可见状态。
 *
 * 两件事（都做成失败静默，绝不阻塞 DSH）：
 *   1. 记忆摘要：定时从中枢 /digest 拉一份跨平台要点，写成文件，鱼的提示词会读它
 *      —— 这样在抖音发消息/发指令时，回话依据的是「一个大脑的完整记忆」而不是鱼的局部记忆。
 *   2. 抖音动静：定时从中枢 /recent?scope=douyin 取新条目，用桌宠气泡显示（默认不出声，避免吵），
 *      让「鱼在抖音收到什么」在桌面可见。
 *
 * 依赖（都可以缺）：
 *   - 中枢：memory-hub，默认 http://127.0.0.1:8796（GET /digest、GET /recent）
 *   - 桌宠：同一 DSH 进程里的 petApi7340 服务（由 dsh-pet + feiyu-pack 补丁提供）
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export const HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh');

export const 默认 = {
	hubURL: 'http://127.0.0.1:8796',
	digestFile: join(HOME, 'fish-soul', 'memory-digest.txt'),
	digestMinutes: 2,
	digestN: 16,
	digestDays: 120,
	petWatch: true,
	petWatchSeconds: 20,
	/* 出声策略：默认全静音冒泡；打开后只有「名单里的人」出声，且两次出声至少隔 speakMinGapSeconds 秒。 */
	petWatchSpeak: false,
	speakWho: ['星理星云', '主人'],
	speakMinGapSeconds: 120,
	stateFile: join(HOME, 'brain', 'pet-watch.json'),
};

export const 运行态 = {
	摘要: { 时间: 0, 条数: 0, 错误: '' },
	抖音: { 上次时间: 0, 条数: 0, 错误: '' },
	桌宠: { 次数: 0, 最近: '', 出声: 0, 上次出声: 0, 错误: '' },
};

function 取JSON(url, ms) {
	return new Promise((解决) => {
		const 控制 = new AbortController();
		const 定时 = setTimeout(() => 控制.abort(), ms);
		fetch(url, { signal: 控制.signal })
			.then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
			.then((数据) => 解决(数据))
			.catch((错误) => 解决({ __error: String(错误?.message ?? 错误) }))
			.finally(() => clearTimeout(定时));
	});
}

/** 拉一份跨平台记忆摘要写进文件（鱼的 persona 会读它）。 */
export async function 写记忆摘要(配置, log = () => {}) {
	const 地址 = `${配置.hubURL}/digest?n=${配置.digestN}&days=${配置.digestDays}`;
	const 数据 = await 取JSON(地址, 6000);
	if (!数据 || 数据.__error) {
		运行态.摘要.错误 = 数据?.__error ?? 'no-data';
		log('[petlink] 摘要没拿到：' + 运行态.摘要.错误);
		return { ok: false, error: 运行态.摘要.错误 };
	}
	const 文本 = String(数据.text ?? '').trim();
	if (文本 === '') return { ok: false, error: 'empty' };
	try {
		mkdirSync(dirname(配置.digestFile), { recursive: true });
		writeFileSync(配置.digestFile, 文本 + '\n', 'utf8');
	} catch (错误) {
		运行态.摘要.错误 = String(错误?.message ?? 错误);
		return { ok: false, error: 运行态.摘要.错误 };
	}
	运行态.摘要 = { 时间: Date.now(), 条数: Number(数据.n ?? 0), 错误: '' };
	log(`[petlink] 记忆摘要已更新：${运行态.摘要.条数} 条 → ${配置.digestFile}`);
	return { ok: true, n: 运行态.摘要.条数 };
}

function 读水位(文件) {
	try {
		const 文 = readFileSync(文件, 'utf8');
		const j = JSON.parse(文);
		return Number(j?.douyinTs ?? 0) || 0;
	} catch {
		return 0;
	}
}

function 写水位(文件, ts) {
	try {
		mkdirSync(dirname(文件), { recursive: true });
		writeFileSync(文件, JSON.stringify({ douyinTs: ts, at: Date.now() }), 'utf8');
	} catch {}
}

/**
 * 出声决策（分级）：
 *   - petWatchSpeak 关 → 全部只冒泡；开 → 只有 speakWho 名单里的人出声；
 *   - 两次出声至少隔 speakMinGapSeconds 秒，避免连珠炮。
 * 注意：冒泡不受这里影响，任何人来消息都会有气泡。
 */
export function 要不要出声(who, 配置, 上次出声 = 0) {
	if (配置.petWatchSpeak !== true) return false;
	const 名单 = (Array.isArray(配置.speakWho) ? 配置.speakWho : []).map((s) => String(s).trim()).filter(Boolean);
	const 人 = String(who ?? '');
	if (名单.length > 0 && !名单.some((k) => 人.includes(k))) return false;
	const 间隔 = Math.max(10, Number(配置.speakMinGapSeconds ?? 120)) * 1000;
	return Date.now() - Number(上次出声 || 0) >= 间隔;
}
/** 桌宠服务（同进程，dsh-pet 提供；缺了就当没有）。 */
export function 找桌宠(ctx) {
	try {
		const 库 = ctx?.get?.('petApi7340');
		if (库 && typeof 库.say === 'function') return 库;
	} catch {}
	return null;
}

/** 看一眼抖音有没有新动静，有就冒个气泡（默认不出声）。 */
export async function 看抖音动静(配置, ctx, log = () => {}) {
	const 水位 = 读水位(配置.stateFile);
	const 数据 = await 取JSON(`${配置.hubURL}/recent?scope=douyin&after=${水位}&n=5`, 4000);
	if (!数据 || 数据.__error) {
		运行态.抖音.错误 = 数据?.__error ?? 'no-data';
		return { ok: false };
	}
	const 条目 = Array.isArray(数据.items) ? 数据.items : [];
	if (条目.length === 0) {
		运行态.抖音 = { 上次时间: Date.now(), 条数: 0, 错误: '' };
		return { ok: true, n: 0 };
	}
	const 桌宠 = 找桌宠(ctx);
	for (const 项 of 条目) {
		const 正文 = String(项.text ?? '').replace(/\s+/g, ' ').slice(0, 80);
		if (正文 === '') continue;
		if (桌宠) {
			try {
				const 出声 = 要不要出声(项.who, 配置, 运行态.桌宠.上次出声);
				桌宠.say('main', {
					text: `抖音 · ${项.who || '私信'}：${正文}`,
					speak: 出声,
					voiceTo: 'desktop',
					duration: 8000,
				});
				if (出声) {
					运行态.桌宠.出声 += 1;
					运行态.桌宠.上次出声 = Date.now();
				}
				运行态.桌宠.次数 += 1;
				运行态.桌宠.最近 = 正文;
			} catch (错误) {
				运行态.桌宠.错误 = String(错误?.message ?? 错误);
			}
		}
	}
	写水位(配置.stateFile, Number(数据.latest ?? 水位));
	运行态.抖音 = { 上次时间: Date.now(), 条数: 条目.length, 错误: '' };
	log(`[petlink] 抖音新动静 ${条目.length} 条（桌宠${桌宠 ? '已冒泡' : '不可用'}）`);
	return { ok: true, n: 条目.length };
}

/** 起两个定时器；返回停止函数。 */
export function 起联动(配置, ctx, log = () => {}) {
	const 停 = [];
	const 一次摘要 = () => 写记忆摘要(配置, log).catch(() => {});
	const 一次动静 = () => 看抖音动静(配置, ctx, log).catch(() => {});
	setTimeout(一次摘要, 3000);
	setTimeout(一次动静, 6000);
	停.push(setInterval(一次摘要, Math.max(1, 配置.digestMinutes) * 60000));
	if (配置.petWatch) 停.push(setInterval(一次动静, Math.max(5, 配置.petWatchSeconds) * 1000));
	log('[petlink] 联动已起（摘要 ' + 配置.digestMinutes + ' 分钟一次，抖音动静 ' + (配置.petWatch ? 配置.petWatchSeconds + ' 秒一次' : '关') + '）');
	return () => {
		for (const t of 停) clearInterval(t);
	};
}
