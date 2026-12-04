# 一个大脑、一份上下文（2026-12-04）

## 为什么
之前同一套 DSH 模型被三处各开一份上下文：本会话（舞台/身体）、鱼的私信、桌宠碎碎念。
每份上下文都要重新喂 system prompt + 历史，等于同一件事付三份钱。

## 现在的分工
| 入口 | 谁在生成 | 上下文 |
|---|---|---|
| 舞台打字 / 按钮 / 戳一戳 | DSH 主会话 | 同一份 |
| 身体说话（口型/表情） | 读 DSH 主会话的 assistant 消息 | 同一份 |
| 抖音私信 / 评论回复 | 经 `brain.json` 走 DSH 主会话 | 同一份 |
| 抖音刷视频印象 | **已关闭**（`douyin.browse.enabled=false`） | — |
| 桌宠碎碎念 | **已关闭**（`whisperEnabled/voiceWhisperEnabled=false`） | — |

## 链路（对外回复）
```
抖音私信 → dsh-fish-soul lib/llm.js askDsh()
        → POST 桥 /api/local/ask        （注入 DSH 主会话）
        → pack 订阅 session/event 拿到 assistant 消息
        → POST 桥 /api/local/answer     （回答信箱）
        → askDsh 轮询 /api/local/answer → 把这句话发回抖音
```

## 开关
`~/.dsh/fish-soul/brain.json`
```json
{ "viaDsh": true, "features": ["social", "comments"],
  "askURL": "http://127.0.0.1:8795", "waitMs": 90000 }
```
- `viaDsh:false` → 鱼回退到它自己的模型（会重新产生独立上下文）。
- `features` 里列的功能才走主会话；`browse`/`diary`/`mood` 这类后台功能不建议列进来（它们是"自言自语"，不是跟人说话）。

## 代价与边界
- 私信会进入主会话上下文：好处是记忆连续，代价是主会话会被陌生人消息"污染"。不想要时把 `viaDsh` 设回 false。
- 主会话正在跑别的活时，私信要排队等它答完（`waitMs` 内没答完则回退到鱼的模型）。
- 桥（8795）必须活着：它由 `dsh-feiyu-pack` 守护，挂了会被自动拉起。
