# 一体化结构：一个大脑，两端（2026-12-04）

这个仓库原来只有「数字人本体（智命）」。2026-12-04 把另一个仓库
`dsh-feiyu-suite`（DSH 接线 + Live2D 舞台）整体并了进来，现在是一个**仓库、一套代码、两端**：

- **桌面端（Windows）**：DSH 会话说话 → 插件把话交给身体 → Live2D 舞台演（呼吸 / 眨眼 / 表情 / 口型）+ edge-tts 出声
- **手机端（Android）**：`android-bridge/` 把手机上的悬浮窗、通知、语音接进来（同一套记忆中枢）
- **共用**：一份记忆中枢（`~/.dsh/brain/memory.db`，8796）、一个大脑（DSH 会话），不存在"换端就换人"

## 目录

| 路径 | 是什么 | 来源 |
|---|---|---|
| `server.py` 等根目录 py | 智命本体：情绪 / 器官 / 记忆图谱 / 自我模型 / 数字人服务（8100） | 智命原仓库 |
| `public/` | Live2D 前端（pixi + pixi-live2d-display，支持 Cubism 2/4）+ 示例模型 | 智命原仓库 |
| `android-bridge/` | 手机端桥接（悬浮窗、通知监听、语音） | 原 `zhiming-android-bridge` 仓库（已并入，历史保留） |
| `harness-bundle/` | 智命自带的 DSH 插件（`zhiming-bridge`，把 Agent 的话交给身体） | 智命原仓库 |
| `plugins/dsh-feiyu-pack/` | 总控插件：补丁体检回填、四服务守护（8795/8796/4173/8111）、舞台输入注入 DSH 会话、桌宠联动、每日自传 | 原飞鱼套件 |
| `plugins/dsh-body-fish/` | 嗓子插件：DSH 每轮回复 → 桌宠 / Live2D / 赛博小雅桥，判情绪、没人看就跳过合成 | 原飞鱼套件 |
| `stage/stage_server.py` | Live2D 舞台最小后端（8111）：`/api/body/say`、`/api/body/do`、`/api/tts`、`/api/mirror`、五维心情 | 原飞鱼套件 |
| `tools/` | 一键启动脚本（舞台 / OpenMotion）与 fish-soul 补丁素材生成器 | 原飞鱼套件 |

## 安装（DSH 侧）

```powershell
# 两个插件用 link 方式安装：改代码即生效，重启 DSH 才加载
dsh plugin --profile desktop add link:<本仓库>\plugins\dsh-feiyu-pack
dsh plugin --profile desktop add link:<本仓库>\plugins\dsh-body-fish
# 起舞台（幂等）
tools\start_live2d_stage.cmd
```

## 端口约定

| 端口 | 服务 |
|---|---|
| 8100 | 智命本体（server.py） |
| 8111 | Live2D 舞台（stage/stage_server.py） |
| 8795 | 赛博小雅桥（可选，另一条身体线） |
| 8796 | 记忆中枢（hub.mjs，独立维护） |
| 4173 | OpenMotion 渲染（抖音出片用） |

## 诚实边界

- 舞台后端只提供接口，**模型需要自己具备**：把 `.moc3 + model3.json`（或 `.model.json`）放进 `public/models/<名字>/`，页面用 `?model=models/<名字>/<文件>.json` 打开。
- 口型是**音量驱动**，不是音素级 lip-sync。
- `public/models/` 里的 hibiki / senko 是示例模型，各有其许可，**不要当成自有资产再分发**。
