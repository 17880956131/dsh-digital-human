# dsh-body-fish —— 给 DSH 一张会说话的脸

把「大肥鱼」立绘做成 DSH 的**身体**：不连 Vidu 云端、不花积分、不需要 API Key。
脑子还是你这个账号的 DSH（多项目会话、统一记忆图谱都原生在同一处），插件只负责
「把每轮回复念出来 + 让立绘动嘴、眨眼、配字幕」。

## 它做什么

1. 插件装载时**自动拉起**本地身体服务（`C:\Users\17880\cyber-xiaoya-live`，`body.mode=local`）；
2. 订阅 DSH 的 `session/event`，每轮到 `assistant/message` 就把正文抽出来，
   洗掉 Markdown/代码/链接，截到 `maxChars`（默认 220 字），POST 给桥的 `/api/say`；
3. 桥用 **edge-tts**（免费端点）合成语音，舞台页播放并用音频包络驱动口型；
4. **记忆联动**（2026-12-03）：开口前从 DSH 记忆引擎的同一份
   `~/.dsh/memory-engine/memories.json` 里挑"和这句话相关"的条目（2 字特征词 + IDF 加权，
   要求命中稀有词），POST 给桥的 `/api/memory`，舞台页右栏「🧠 记忆联动」实时显示；
   只读 —— 不写记忆库、不改任何条目；
5. 暴露三条路由：`/dsh-body-fish/status`、`/dsh-body-fish/config`、`/dsh-body-fish/open`（302 到舞台页）。

## 身体页

- 舞台页：<http://127.0.0.1:8795/stage>（或点 `/dsh-body-fish/open`）
- 立绘：`C:\Users\17880\cyber-xiaoya-live\body\damafeiyu_front.png`（透明底，从 dsh-pet 的角色三视图里抠出来的正面）
- 视觉参数（`crop` / `eyes` / `mouth` 都是 0~1 比例框）在 `cyber-xiaoya-live\config.json` 的 `body` 段里调。

## 配置

`C:\Users\17880\dsh-body-fish\state\config.json`（首次装载自动生成）：

| 键 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关；关掉既不拉桥也不开口 |
| `bridgeDir` | `C:/Users/17880/cyber-xiaoya-live` | 身体工程目录 |
| `pythonExe` | `""` | 空 = 自动用 `<bridgeDir>/.venv/Scripts/python.exe` |
| `port` | `8795` | 桥端口 |
| `maxChars` | `220` | 一次最多念多少字 |
| `minIntervalMs` | `900` | 两次开口的最小间隔 |
| `autoStartBridge` | `true` | 装载时自动拉桥 |
| `onlySessionTitles` | `[]` | 只在这些会话标题里开口（空 = 所有主会话） |
| `sayOnErrors` | `false` | 出错时也念一句 |
| `memoryEnabled` | `true` | 开口前是否推"相关记忆"到舞台页 |
| `memoryPath` | `C:/Users/17880/.dsh/memory-engine/memories.json` | 记忆库（只读） |
| `memoryLimit` | `4` | 一次最多显示几条 |
| `memoryMinScore` | `2.5` | 相关度阈值（IDF 加权分，太低会满屏噪音） |
| `onlyWhenListening` | `true` | 没人开着舞台页时**不合成**（省 CPU/流量）；桥的老版本没有 `/api/local/listeners` 时自动放宽 |
| `listenGraceMs` | `8000` | 舞台页每 150ms 取一次音频，超过这个间隔就算"人已离开" |
| `backchannel` | `true` | 你说完、它还在想的时候先"嗯，我看一下"占住耳朵（垫话） |
| `backchannelTexts` | 3 句内置 | 垫话候选句（与桥 `config.json` 的 `tts.prewarm` 对齐才能命中缓存） |
| `backchannelMinGapMs` | `5000` | 两次垫话的最小间隔 |
| `videoEnabled` | `true` | 顺手管 OpenMotion 渲染服务（发抖音短视频用）的起停 |
| `videoHealthURL` | `http://127.0.0.1:4173/api/health` | 渲染服务健康检查地址（OpenMotion 的 /api/health 只有 service/ready，没有 ok） |
| `videoStartScript` | `C:/Users/17880/Desktop/Tiandao-system/scripts/start_openmotion_preview.cmd` | 渲染服务没起来时执行的启动脚本（幂等：已在跑就跳过） |
| `logUnknownEvents` | `true` | 首次见到未知事件类型时记一行日志，方便后续接新事件 |

改完即时生效（每次开口前都读内存里的配置对象；`/dsh-body-fish/config` POST 可直接热改）。

## 延迟（2026-12-03 实测）

| 场景 | 首包延迟 |
|---|---|
| edge-tts 现场合成（任意长度） | ~1.6–1.9 s |
| 固定短句命中磁盘缓存（垫话/开场白） | **16–62 ms** |

- 桥每段合成本身已经和播放并行（`src/engine.py:1878` 起分段 + 预取下一段），不用再优化拆分。
- 缓存目录 `cyber-xiaoya-live\audio\ttscache`，上限 200 MB，按最久未用淘汰；
  `config.json` 的 `tts.prewarm` 在桥启动时预热，命中即 0 网络。

## 诚实边界

- 声音走 edge-tts 的**在线**免费端点，要联网；断流时桥会自动重试一次（收半截就用半截）。
- **只有舞台页开着**才听得到；关掉页面就是静音（Host 侧没有独立音频输出线程）。
- 没有动作指令 / 换装 / 参考图 —— 那是 Vidu 组件版的能力，本地立绘做不到。
- 子代理（subagent）的回复默认不念，否则会一直抢话。
- 记忆联动是**字面相关**，不是语义检索：同一句话用不同措辞可能一条都挑不出来
  （宁可空着，也不乱塞）。代码块类记忆（含 ```）和 12 字以内的碎片会被跳过。
- 记忆里若有隐私内容，舞台页是本地页面，但**投屏/录屏会一起露出去**。

## 卸载

插件管理里移除 `dsh-body-fish` 即可。身体工程（`cyber-xiaoya-live`）和桥进程独立，需要再手动停：
`Get-Process python | Where-Object { $_.Path -like '*cyber-xiaoya-live*' } | Stop-Process -Force`

## 日志

`C:\Users\17880\dsh-body-fish\logs\host.log`（超过 2MB 自动清空）
`C:\Users\17880\cyber-xiaoya-live\logs\bridge.log`
