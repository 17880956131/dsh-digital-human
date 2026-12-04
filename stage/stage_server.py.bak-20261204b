"""Live2D 舞台最小后端（Windows 试跑用）

目的：把 zhiming 仓库里的 Live2D 前端（public/）跑起来，验证：
  1. 模型能不能在 Windows + Chromium 里正常渲染（呼吸/眨眼/动作）
  2. 有没有真口型（播放 TTS 时嘴随音量动）
  3. 能不能被外部"说一句"驱动（POST /api/body/say）

只实现前端真正需要的接口，其余一律返回空壳，避免它那 30+ 个业务接口把页面拖垮。

启动：
    C:\\Users\\17880\\cyber-xiaoya-live\\.venv\\Scripts\\python.exe stage_server.py
然后浏览器开 http://127.0.0.1:8111/?model=models/hibiki/hibiki.model.json
"""
from __future__ import annotations

import io
import os
import time
from pathlib import Path

import edge_tts
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

BASE = Path(__file__).resolve().parent
# 合并进主仓库后 frontend 在仓库根的 public/（可用 LIVE2D_PUBLIC 覆盖）
PUBLIC = Path(os.environ.get("LIVE2D_PUBLIC") or
              ((BASE.parent / "public") if (BASE.parent / "public").is_dir() else (BASE / "public")))

# 情绪词 → Live2D 表情名（senko/hibiki 的 exp/f0x 对应：1 普通 2 笑 3 惊 4 生气 5 害羞 6 难过）
EMO_EXPR = {
    "calm": "neutral", "happy": "happy", "sad": "sad",
    "angry": "angry", "shy": "shy", "surprised": "surprised",
}
MOOD_BY_EMO = {"happy": "愉悦", "sad": "低落", "angry": "烦躁", "shy": "害羞", "calm": "平静"}
# 中文关键词 → 表情（给 /api/body/say 用：不传 emotion 时自己判）
KEYS = [
    ("happy", ("开心", "高兴", "哈哈", "太好了", "喜欢", "棒", "好耶", "谢谢")),
    ("sad", ("难过", "可惜", "遗憾", "唉", "抱歉", "失望", "累")),
    ("angry", ("生气", "烦", "讨厌", "可恶", "别烦", "哼")),
    ("shy", ("害羞", "不好意思", "脸red", "脸红", "人家")),
]

LOG: list[dict] = []
MIRROR: list[dict] = []          # 舞台要演的对话流（seq, role, text）；/api/mirror 吐它
MIRROR_SEQ = 0
STATE = {"text": "", "expression": "neutral", "mood": "平静", "seq": 0, "at": 0.0}

# 五维心情（2026-12-04 合并 zhiming mood.py 的概念）：说话时被情绪推动，空闲时向基线衰减。
# 基线 = 平静的日常状态；偏离越大越"有情绪"，衰减半衰期约 6 分钟。
MOOD = {"joy": 0.55, "energy": 0.60, "boredom": 0.25, "closeness": 0.55, "excitement": 0.45}
MOOD_BASE = dict(MOOD)
MOOD_HALFLIFE_S = 360.0
MOOD_AT = time.time()
# 情绪对五维的推力（正负）
MOOD_PUSH = {
    "happy": {"joy": +0.18, "energy": +0.06, "excitement": +0.12, "boredom": -0.15},
    "sad": {"joy": -0.16, "energy": -0.10, "closeness": +0.04, "boredom": +0.10},
    "angry": {"joy": -0.12, "energy": +0.14, "excitement": +0.10, "closeness": -0.10},
    "shy": {"closeness": +0.14, "joy": +0.06, "energy": -0.04},
    "calm": {"excitement": -0.06, "boredom": +0.03},
}


def mood_tick() -> dict:
    """按流逝时间把各维拉回基线（半衰期指数衰减），返回当前五维。"""
    global MOOD_AT
    now = time.time()
    dt = max(0.0, now - MOOD_AT)
    MOOD_AT = now
    if dt > 0:
        k = 0.5 ** (dt / MOOD_HALFLIFE_S)
        for key, base in MOOD_BASE.items():
            MOOD[key] = base + (MOOD[key] - base) * k
    return dict(MOOD)


def mood_push(emotion: str) -> None:
    mood_tick()
    for key, delta in MOOD_PUSH.get(emotion, {}).items():
        if key in MOOD:
            MOOD[key] = max(0.0, min(1.0, MOOD[key] + delta))


def mood_label() -> str:
    m = mood_tick()
    if m["excitement"] > 0.72:
        return "兴奋"
    if m["joy"] > 0.70:
        return "愉悦"
    if m["boredom"] > 0.62:
        return "有点无聊"
    if m["closeness"] > 0.72:
        return "亲近"
    if m["energy"] < 0.30:
        return "有点累"
    return "平静"


def guess_emotion(text: str) -> str:
    for emo, words in KEYS:
        if any(w in text for w in words):
            return emo
    return "calm"


app = FastAPI(title="live2d-stage-shim")


@app.get("/api/health")
async def health():
    return {"ok": True, "account": True, "localBrain": False, "ts": time.time(),
            "engine": "live2d-stage-shim", "stage": "windows-probe"}


@app.get("/api/ui-params")
async def ui_params():
    return {"ok": True, "params": {}, "ui": {}}


@app.get("/api/mood")
async def mood():
    m = mood_tick()
    return {"ok": True, "mood": {"label": mood_label(), **{k: round(v, 3) for k, v in m.items()}}}


@app.post("/api/mood")
async def mood_set(req: Request):
    """手工改心情（调试/剧情用）；只接受五维里的键，范围夹到 0~1。"""
    body = await req.json()
    m = mood_tick()
    for key in list(m.keys()):
        if key in body:
            try:
                m[key] = max(0.0, min(1.0, float(body[key])))
                MOOD[key] = m[key]
            except (TypeError, ValueError):
                pass
    return {"ok": True, "mood": {"label": mood_label(), **{k: round(v, 3) for k, v in m.items()}}}


@app.get("/api/state")
async def get_state():
    return {"ok": True, "state": dict(STATE)}


@app.post("/api/state")
async def post_state(req: Request):
    body = await req.json()
    LOG.append({"t": time.time(), "kind": "state", "body": body})
    return {"ok": True}


@app.get("/api/log/recent")
async def log_recent():
    return {"ok": True, "items": LOG[-50:]}


@app.post("/api/log")
async def log(req: Request):
    body = await req.json()
    LOG.append({"t": time.time(), "kind": "log", "body": body})
    return {"ok": True}


@app.get("/api/mirror")
async def mirror(since: int = 0, limit: int = 20):
    """舞台轮询这条：把 /api/body/say 写进队列的话演出来（气泡 + 朗读 + 口型）。"""
    latest = MIRROR[-1]["seq"] if MIRROR else 0
    # 前端第一次调用会自己把游标对齐到 latest 并丢掉消息，这里不用特判 since=0
    items = [m for m in MIRROR if m["seq"] > max(0, int(since))][: max(1, int(limit))]
    return {"ok": True, "latest": latest, "messages": items}


def _push_mirror(text: str, role: str = "assistant") -> int:
    global MIRROR_SEQ
    MIRROR_SEQ += 1
    MIRROR.append({"seq": MIRROR_SEQ, "role": role, "text": text})
    if len(MIRROR) > 200:
        del MIRROR[: len(MIRROR) - 200]
    return MIRROR_SEQ


EXPRESSIONS = set(EMO_EXPR.values()) | {"neutral"}
GESTURES = {"nod", "shake", "think", "wave", "idle"}


@app.post("/api/body/say")
async def body_say(req: Request):
    """外部驱动：说这句话 + 摆表情。前端拿到 expression 后自己调 /api/tts 播放。

    2026-12-04 合并 zhiming 的 body/say 契约：除了 emotion，还可以直接给
    expression（表情名）和 gesture（动作名），两个都会被透传给前端；返回里也带上。
    """
    body = await req.json()
    text = str(body.get("text") or "").strip()[:400]
    emo = str(body.get("emotion") or "").strip().lower()
    if emo not in EMO_EXPR:
        emo = guess_emotion(text)

    expr = str(body.get("expression") or "").strip()
    if expr not in EXPRESSIONS:
        expr = EMO_EXPR[emo]
    else:
        # 只给了表情没给情绪时，用表情反推情绪，别把 mood 推错（happy 的表情不该记成 calm）
        for _emo, _expr in EMO_EXPR.items():
            if _expr == expr and str(body.get("emotion") or "").strip() == "":
                emo = _emo
                break
    gesture = str(body.get("gesture") or "").strip()
    if gesture not in GESTURES:
        gesture = "nod" if emo == "happy" else ("shake" if emo in ("angry", "sad") else "think")

    mood_push(emo)
    STATE.update({"text": text, "expression": expr, "emotion": emo,
                  "mood": mood_label(), "gesture": gesture,
                  "seq": STATE["seq"] + 1, "at": time.time()})
    LOG.append({"t": time.time(), "kind": "say", "text": text, "emotion": emo,
                "expression": expr, "gesture": gesture})
    _push_mirror(text, "assistant")
    return {"ok": True, "text": text, "expression": expr, "gesture": gesture,
            "mood": STATE["mood"], "emotion": emo, "seq": STATE["seq"],
            "mood_dims": {k: round(v, 3) for k, v in mood_tick().items()}}


@app.post("/api/body/do")
async def body_do(req: Request):
    """不说话，只做动作/换表情（例如思考时皱眉、工具跑完点头）。"""
    body = await req.json()
    expr = str(body.get("expression") or "").strip()
    gesture = str(body.get("gesture") or "").strip()
    emo = str(body.get("emotion") or "").strip().lower()
    if emo in EMO_EXPR:
        mood_push(emo)
        if expr not in EXPRESSIONS:
            expr = EMO_EXPR[emo]
    if expr not in EXPRESSIONS:
        expr = STATE.get("expression") or "neutral"
    if gesture not in GESTURES:
        gesture = "idle"
    STATE.update({"expression": expr, "gesture": gesture, "mood": mood_label(),
                  "seq": STATE["seq"] + 1, "at": time.time()})
    LOG.append({"t": time.time(), "kind": "do", "expression": expr, "gesture": gesture})
    return {"ok": True, "expression": expr, "gesture": gesture, "mood": STATE["mood"],
            "seq": STATE["seq"]}


@app.post("/api/tts")
async def tts(req: Request):
    body = await req.json()
    text = str(body.get("text") or "").strip()[:400]
    voice = str(body.get("voice") or "zh-CN-XiaoyiNeural")
    rate = str(body.get("rate") or "+0%")
    if not text:
        return Response(status_code=400, content=b"text-required")
    buf = io.BytesIO()
    comm = edge_tts.Communicate(text, voice, rate=rate if rate.startswith(("+", "-")) else "+0%")
    async for chunk in comm.stream():
        if chunk.get("type") == "audio" and chunk.get("data"):
            buf.write(chunk["data"])
    data = buf.getvalue()
    LOG.append({"t": time.time(), "kind": "tts", "chars": len(text), "bytes": len(data)})
    return Response(content=data, media_type="audio/mpeg",
                    headers={"Cache-Control": "no-store"})


@app.get("/probe-state")
async def probe_state():
    return {"ok": True, "state": STATE, "log_tail": LOG[-10:]}


# 静态资源放在最后注册，避免抢在 /api 前面
app.mount("/", StaticFiles(directory=str(PUBLIC), html=True), name="public")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8111, log_level="warning")
