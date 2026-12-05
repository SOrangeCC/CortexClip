"""Read-side memory algorithms ported from the frontend."""

import re
from datetime import datetime
from collections import defaultdict
from itertools import pairwise

STOP = set("的了我在看哪个什么怎么吗吧呢啊是有和把被给让对于到之前刚才一下帮找回里提到")
RULES = (
    (r"报错|错误|异常|爆|oom|traceback|红色", 2.5, "红色报错事件", "kind", {"traceback"}),
    (r"网页|浏览器|issue|github|搜", 1.6, "浏览器网页", "app", {"Edge"}),
    (r"b ?站|bilibili|视频|教程|up ?主", 2.6, "B 站视频", "app", {"Bilibili"}),
    (r"参数|配置|改|调", 1.4, "参数调整", "kind", {"edit", "run"}),
    (r"论文|pdf", 2.2, "论文阅读", "kind", {"paper"}),
    (r"测试|通过|pytest|成功", 2.2, "测试通过", "kind", {"success"}),
    (r"音乐|歌|播放", 2.2, "音乐播放", "kind", {"music"}),
    (r"空闲|桌面|离开", 2.2, "桌面空闲", "kind", {"idle"}),
    (r"文档|官方", 1.6, "官方文档", "kind", {"docs"}),
)
KIND_LABELS = dict(paper="论文精读", traceback="报错", issue="GitHub Issue", docs="文档",
                   video="视频", idle="桌面空闲", music="音乐", edit="编辑",
                   run="运行", success="测试通过")
MAX_KEYWORD_FANOUT = 4


def _norm(text: str) -> str:
    return re.sub(r"\s+", "", text.lower())


def _tokens(query: str) -> list[str]:
    tokens = re.findall(r"[a-z0-9_.+-]{2,}", query.lower())
    cjk = "".join(ch if "\u4e00" <= ch <= "\u9fff" and ch not in STOP else " " for ch in query)
    tokens.extend(a + b for run in cjk.split() for a, b in pairwise(run))
    return tokens


def _scripted(query: str, events: list[dict]) -> list[tuple[float, dict, list[str]]]:
    """Apply the three demo queries to real evidence and real event IDs."""
    if re.search(r"红色报错前|报错前.*网页|哪个网页", query):
        errors = [i for i, event in enumerate(events) if event["kind"] == "traceback"]
        if errors:
            prefix = events[:errors[-1]]
            webpages = [event for event in reversed(prefix) if event["app"] in {"Edge", "Bilibili"}]
            return [(8.6 - i * 2, event, ["报错前浏览的页面"]) for i, event in enumerate(webpages[:3])]
    if re.search("显存不足", query) and re.search("参数|改", query):
        matches = [e for e in events if e["kind"] in {"edit", "run", "issue"} and
                   re.search(r"显存|CUDA|OOM|batch_size|image_size|参数", _evidence(e), re.I)]
        return [(9 - i, event, ["显存排查与参数调整"]) for i, event in enumerate(matches[-3:][::-1])]
    if re.search(r"(b ?站|bilibili|视频).*(结论|优化)|优化结论", query, re.I):
        videos = [e for e in reversed(events) if e["kind"] == "video" and (e["asr"] or e["summary"])]
        return [(9.2 - i, event, ["视频中的结论"]) for i, event in enumerate(videos[:3])]
    return []


def _evidence(event: dict) -> str:
    return " ".join([event["window_title"], event["summary"], *event["keywords"],
                     *(row["text"] for row in event["asr"])])


def _recorded_time(event: dict) -> str:
    if (timestamp := event.get("recorded_at")) is None:
        return event["time"]
    return datetime.fromtimestamp(timestamp / 1000).strftime("%Y-%m-%d %H:%M:%S")


def recall(query: str, events: list[dict]) -> dict:
    normalized = _norm(query)
    if not normalized:
        return {"answer": "请先输入想回忆的内容。", "hits": []}
    picked = _scripted(query, events)
    if not picked:
        tokens = _tokens(query)
        rules = [(weight, tag, field, values) for pattern, weight, tag, field, values in RULES
                 if re.search(pattern, query, re.I)]
        scored = []
        for event in events:
            keyword_text = _norm(" ".join([*event["keywords"], event["app"], event["window_title"]]))
            body_text = _norm(event["summary"] + " ".join(row["text"] for row in event["asr"]))
            matched = [word for word in event["keywords"] if _norm(word) and _norm(word) in normalized]
            score = 3 * len(matched)
            for token in tokens:
                if token in keyword_text:
                    score += 1.2
                    matched.append(token)
                elif token in body_text:
                    score += 0.5
            for weight, tag, field, values in rules:
                if event[field] in values:
                    score += weight
                    matched.append(tag)
            scored.append((score, event, list(dict.fromkeys(matched))))
        scored.sort(key=lambda row: row[0], reverse=True)
        threshold = max(1.5, 0.4 * scored[0][0]) if scored else 1.5
        picked = [row for row in scored[:3] if row[0] >= threshold]
    if not picked:
        return {"answer": "在当前会话的情景记忆里没有找到足够相似的片段。", "hits": []}
    hits = [{"event_id": event["event_id"], "score": min(0.96, 0.5 + score * 0.05),
             "reason": "命中：" + "、".join(matched[:3]) if matched else "摘要或语音相近"}
            for score, event, matched in picked]
    best = picked[0][1]
    speech = " ".join(row["text"] for row in best["asr"])
    answer = f'最相关的是 {_recorded_time(best)} 在「{best["app"]}」的「{best["window_title"]}」：{best["summary"]}'
    if speech:
        answer += f" 语音记录：{speech[:300]}"
    if len(picked) > 1:
        answer += " 另外还有 " + "、".join(_recorded_time(event) for _, event, _ in picked[1:]) + " 的相关记忆。"
    return {"answer": answer, "hits": hits}


def graph(events: list[dict]) -> dict:
    by_keyword = defaultdict(list)
    edges = {}
    connected = set()

    def add(source: int, target: int, label: str, kind: str):
        key = tuple(sorted((source, target)))
        edges.setdefault(key, dict(source=source, target=target, label=label, kind=kind))
        connected.update(key)

    for previous, current in pairwise(events):
        shared = _keywords(previous) & _keywords(current)
        if shared:
            add(previous["event_id"], current["event_id"], f"时序相邻 · {min(shared)}", "causal")
    for event in events:
        for keyword in sorted(_keywords(event)):
            by_keyword[keyword].append(event["event_id"])
    for keyword, ids in by_keyword.items():
        for source, target in pairwise(ids[:MAX_KEYWORD_FANOUT]):
            add(source, target, f"共享关键词 · {keyword}", "keyword")
    for previous, current in pairwise(events):
        if current["event_id"] not in connected or previous["event_id"] not in connected:
            add(previous["event_id"], current["event_id"], "时序相邻", "causal")
    return {"nodes": [dict(id=e["event_id"], label=KIND_LABELS[e["kind"]], app=e["app"],
                           memory_strength=e["memory_strength"]) for e in events],
            "edges": list(edges.values())}


def _keywords(event: dict) -> set[str]:
    return {keyword.casefold() for keyword in event["keywords"] if keyword.strip()}


def consolidate(events: list[dict], raw_frames: int) -> dict:
    chosen = sorted(events, key=lambda e: e["salience_score"] + e["is_starred"], reverse=True)[:8]
    chosen_ids = {e["event_id"] for e in chosen}
    storyline = [dict(event_id=e["event_id"], time=_recorded_time(e), title=e["window_title"] or e["app"],
                      detail=e["summary"]) for e in events if e["event_id"] in chosen_ids]
    todos = []
    for event in events:
        for sentence in re.split(r"[。！？；\n]", "。".join([event["summary"], *(a["text"] for a in event["asr"])])):
            if re.search(r"待办|需要|接下来|下一步|稍后|记得|\b(?:todo|follow.up|need to)\b", sentence, re.I):
                event_id = event["event_id"]
                todos.append(dict(id=f"todo-{event_id}", event_id=event_id, text=sentence.strip()))
                break
    memories = len(storyline)
    ratio = memories / raw_frames if raw_frames else 0.0
    redundancy_percent = round(100 * (raw_frames - memories) / raw_frames, 1) if raw_frames else 0.0
    return {"storyline": storyline, "todos": todos,
            "compression_stats": dict(raw_frames=raw_frames, memories=memories,
                                      ratio=ratio, redundancy_percent=redundancy_percent)}


def hint(events: list[dict], current_id: int) -> dict:
    result = dict(triggered=False, message="", related_event_id=None, similarity=0.0)
    current = next((i for i, event in enumerate(events) if event["event_id"] == current_id), None)
    if current is None:
        return result
    terms = _keywords(events[current])
    for event in events[:current]:
        candidate = _keywords(event)
        shared = terms & candidate
        if len(shared) < 2:
            continue
        value = len(shared) / len(terms | candidate)
        if value >= 0.5 and value >= result["similarity"]:
            result = dict(triggered=True, related_event_id=event["event_id"], similarity=value,
                          message=f'既视感唤醒：{_recorded_time(event)} 在「{event["app"]}」记录了相似内容，'
                                  f'共同关键词 {"、".join(sorted(shared)[:3])}。')
    return result
