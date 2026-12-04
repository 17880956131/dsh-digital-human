# dsh-feiyu-pack · 大肥鱼联动包

把「身体、记忆、渲染、鱼」四件各自为政的事收成一个 DSH 插件，装一次就都在。
版本 **1.0.0** · 适用于 DSH 0.2.3-alpha.2 · fish-soul **0.19.30**

---

## 它管什么

| 件 | 实际进程 | 地址 | 本包做的事 |
|---|---|---|---|
| 身体 | 赛博小雅桥（`cyber-xiaoya-live`） | `127.0.0.1:8795/stage` | 探活（`/api/health` 的 `phase ∈ {live, idle}`）+ 不在就拉起来 |
| 记忆 | 记忆中枢（`~/.dsh/brain/hub.mjs`） | `127.0.0.1:8796` | 探活（`/health`）+ 不在就拉起来（常驻，DSH 重启也不会丢） |
| 渲染 | OpenMotion（`openmotion-0.2.1/preview.ts`） | `127.0.0.1:4173` | 探活（`/api/health` 的 `service=motion-preview`）+ 不在就跑 `start_openmotion_preview.cmd` |
| 鱼 | `dsh-fish-soul` 本体 | 插件内 | **5 处本地补丁的体检与回填**（升级整包替换后必做） |

## 它不管什么（边界写死，避免两套并跑）

- **念回复**在 `dsh-body-fish`（订阅 `session/event`，把回复喂到桥的 `/api/say`）。本包只保证桥活着，不重复订阅事件。
- **抖音登录 / 私信 / 发作品**全在 `dsh-fish-soul` 本体。本包只补「DSH 会话里也能用」的那几行通路。
- **TTS** 只有一份：桥自带的 edge-tts（`cyber-xiaoya-live/src/tts/edge.py`，带磁盘缓存）。桌宠 `dsh-pet` 的语音是独立语境，不合并。

## 补丁体检 / 回填（升级 fish-soul 后不用再手工改）

`lib/patches.mjs` 里有 6 份文件与 1 条 schema 补丁的权威副本（`assets/fish-soul-0.19.30/`）：

| 项 | 作用 | 判定标志物 |
|---|---|---|
| `lib/video-gen.js` | 出片模板注入**大肥鱼立绘** + 补两条 `@font-face`（Hyperframes lint 要求） | `MASCOT_FILE` |
| `lib/index-tools.js` | DSH 会话也能调 `make_douyin_video` / `make_douyin_note`（`allowedToPost`） | `allowedToPost` |
| `lib/douyin-adapter.js` | 私信回复后**回声**到身体 + 写入记忆 | `sendInner` |
| `lib/brain-link.js` | 新建：把鱼的回复同时推给身体与中枢 | `export async function 回声` |
| `lib/config-platforms.js` | schema 增加 `douyin.postFromDsh`（不加会被 schemastery 剥掉，开关永远读不到） | `postFromDsh` |
| `lib/index.js` | 表情/短句的措辞收紧 | 文本替换 |

规则：
- **版本不匹配就只报警、不覆盖**（`SUPPORTED_VERSIONS = ['0.19.30']`）。fish-soul 升级后先看 `/dsh-feiyu-pack/status` 的 `fishSoul` 段，再决定要不要重新生成素材。
- 每次写文件都先存 `*.bak-feiyu-<时间戳>`，写完跑 `node --check`，语法错立刻还原。

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/dsh-feiyu-pack/status` | 补丁体检 + 三件服务探活 + 最近一次修复记录 |
| POST | `/dsh-feiyu-pack/repair` | 立即回填补丁 |
| GET / POST | `/dsh-feiyu-pack/services` | 读三件服务状态；POST 表示「不在的拉起来」 |
| POST | `/dsh-feiyu-pack/config` | 热更 `state/config.json`（部分字段要重载插件） |

> 注意：DSH 的 `webServer` 有鉴权，外部 `curl` 会拿到 401 —— 路由存在即正常。

## 配置（`state/config.json`，可选）

```json
{
  "enabled": true,
  "autoRepair": true,
  "autoStartServices": true,
  "body":   { "healthURL": "http://127.0.0.1:8795/api/health", "stageURL": "http://127.0.0.1:8795/stage",
              "dir": "C:/Users/17880/cyber-xiaoya-live",
              "python": "C:/Users/17880/cyber-xiaoya-live/.venv/Scripts/python.exe",
              "args": ["-m", "src.main", "--no-browser", "--port", "8795"] },
  "hub":    { "healthURL": "http://127.0.0.1:8796/health", "dir": "C:/Users/17880/.dsh/brain", "script": "hub.mjs" },
  "render": { "healthURL": "http://127.0.0.1:4173/api/health",
              "startScript": "C:/Users/17880/Desktop/Tiandao-system/scripts/start_openmotion_preview.cmd" }
}
```

没有这个文件就用内置默认值（`autoRepair` / `autoStartServices` 均为 true）。想静音：`{"enabled": false}`。

## 安装 / 卸载

```powershell
# 安装（软链，改源码重启即生效）
plugin_manager install_bundle { "target": "link:C:/Users/17880/dsh-feiyu-pack" }

# 卸载
plugin_manager remove_bundle { "target": "dsh-feiyu-pack" }
```

装完 **重启 DSH** 才加载（Node ESM 模块缓存）。

## 排障

- `status` 里 `services.hub.healthy=false` 且日志没有「拉起记忆中枢」→ 看 `~/.dsh/brain/logs/hub.err.log`。
- `fishSoul.patchOk=false` → POST `/repair`；仍失败就看 `items` 里哪一项 `ok:false`，多半是 fish-soul 版本变了。
- 身体桥日志：`C:/Users/17880/cyber-xiaoya-live/logs/{console.out.log,bridge.log}`。
- OpenMotion 未 build 会报「编辑器尚未构建」→ 在 `C:/Users/17880/openmotion-0.2.1` 里 `npm run build:studio`。

## 诚实边界

- 本包**不产生新能力**，只是把已有四件收口、把 fish-soul 的本地补丁变成可检查、可回填的东西。
- 三件服务都是「进程内拉起」，DSH 退出时它们不会跟着退出（`detached`）；要彻底停需要手动杀或改用计划任务。
- 立绘只有一张静态图 + 程序化口型/眨眼（无动作库、无换装）。

## 闭环：舞台页打字 → DSH 会话 → 身体开口（2026-12-04）

原来舞台页的输入框走的是桥自己的 `/api/chat`（第二个大脑，而且 `key.txt` 不存在）；
现在改成走 **DSH 这个大脑**：

```
舞台页输入 ──POST /api/local/ask──> 桥的信箱（localbody._ASK_ITEMS，按 seq 增量、不消费）
                                        │
                    本插件每 1.5s 轮询 GET /api/local/ask?after=<last>
                                        │
                          agent.followup(createUserMessage({content:[{type:'text',text}],
                                                           source:{kind:'user'}}))
                                        ↓
                                   DSH 会话（同一套记忆 / 工具 / 人格）
                                        ↓
                   dsh-body-fish 订阅 session/event 的 assistant/message
                                        ↓
                             POST 桥 /api/say → edge-tts → 舞台页播放 + 口型
```

为什么让插件来「取」而不是舞台页直接打 DSH：DSH 的 webServer 有鉴权，跨 origin 的
fetch 会拿到 401；插件在本进程内，不需要令牌。

### 新增配置（`state/config.json`，改完重载插件生效）

| 键 | 默认 | 说明 |
|---|---|---|
| `ask.poll` | `true` | 关掉就不再从舞台页收输入 |
| `ask.intervalMs` | `1500` | 轮询间隔 |
| `ask.sessionId` | `""` | 钉死目标会话；空 = 选 `session.seq` 最大的那个 |

### 新增路由

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/dsh-feiyu-pack/say` | `{"text":"...","sessionId":"可选"}` 手动注入一条用户消息 |
| GET | `/dsh-feiyu-pack/agents` | 列出可注入的会话 + 注入计数（排查用） |

`GET /dsh-feiyu-pack/status` 里也多了 `注入: {last, 次数, 目标, 失败, 最近}`。

### 舞台页侧的两处配合（`cyber-xiaoya-live/stage/index.html`）

1. `sendChatText()`：本地身体模式下 POST `/api/local/ask`，不再调 `/api/chat`；
2. `poll()`：页面刷新/后开时，如果桥那边已经在跑 `mode=local` 的会话，自动认领
   `state.liveId` 并 `localStart()` —— 否则输入框会一直提示「先连线再聊」。

### 桥侧（`cyber-xiaoya-live`）

- `src/localbody.py`：`push_ask()` / `since_ask()`（`keep 200` 条，按 seq 增量、不消费）；
- `src/bridge.py`：`POST /api/local/ask`、`GET /api/local/ask`；`/api/avatars` 在本地模式下
  直接返回空表（否则占位 Vidu key 含中文会让 httpx 抛 `UnicodeEncodeError` → 每次开页一条 500）。

### 装载时的一个细节

`起询问循环()` 先用 `GET /api/local/ask?after=999999` 把 `注入态.last` 对齐到当前 seq，
**避免插件一重载就把桥里积压的旧输入全部重放一遍**（自测时踩到过）。

## 桌宠联动（2026-12-04）

目标：**一个大脑的记忆，在抖音、在桌面上是同一个状态**。

```
抖音私信 ─► 鱼（dsh-fish-soul）
              ├─ 写完回复 → 中枢 /remember（scope=douyin）
              └─ 提示词带【跨平台记忆】摘要（读 memory-digest.txt）
                        ▲
记忆中枢 8796 ── /digest ──┤ 本插件每 digestMinutes 分钟写一次摘要
              └─ /recent?scope=douyin ──► 桌面小人气泡（按名单决定要不要出声）
```

配置（`state/config.json` 的 `petlink` 段）：

| 键 | 默认 | 说明 |
|---|---|---|
| `hubURL` | `http://127.0.0.1:8796` | 记忆中枢地址 |
| `digestFile` | `~/.dsh/fish-soul/memory-digest.txt` | 摘要落点，鱼的 `staticText` 会读它 |
| `digestMinutes` | `2` | 摘要刷新间隔 |
| `digestN` / `digestDays` | `16` / `120` | 取多少条、回溯多少天 |
| `petWatch` | `true` | 是否盯抖音动静 |
| `petWatchSeconds` | `20` | 轮询间隔 |
| `petWatchSpeak` | `false` | **总开关**：关=只冒泡不出声 |
| `speakWho` | `['星理星云','主人']` | 打开出声后，只有名单里的人出声 |
| `speakMinGapSeconds` | `120` | 两次出声的最小间隔 |

行为：
- 任何人来消息 → 桌面小人冒气泡（`抖音 · 谁：内容`）；
- `petWatchSpeak:true` + 说话人在 `speakWho` 里 + 距上次出声 ≥ `speakMinGapSeconds` → 顺带念出来；
- 水位存 `~/.dsh/brain/pet-watch.json`，重启不重放历史消息。

自测：`node tmp\petlink_rule_test.mjs`（分级规则 5/5）、`node tmp\petlink_selftest.mjs`（真打中枢，验证摘要文件与气泡链路）。
