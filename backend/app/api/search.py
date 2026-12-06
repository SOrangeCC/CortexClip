"""Read-side memory algorithms ported from the frontend."""

import json
import logging
import math
import os
import re
import time
import urllib.error
import urllib.request
from datetime import datetime
from collections import defaultdict
from itertools import pairwise

from ..privacy_mode import is_global_privacy_enabled, local_privacy_endpoint, local_privacy_model
from ..vlm.local_vlm import (
    API_KEY_ENV_VAR,
    DEFAULT_RETRY_BACKOFF_SECONDS,
    ENDPOINT_ENV_VARS,
    MAX_RETRY_BACKOFF_SECONDS,
    MODEL_ENV_VAR,
    SERVER_MODEL_ENV_VAR,
    VLMResponseError,
    VLMUnavailable,
    _decode_first_object,
    _extract_openai_content,
    configured_vlm_backend,
    normalize_endpoint,
)

logger = logging.getLogger(__name__)

STOP = set("的了我在看哪个什么怎么吗吧呢啊是有和把被给让对于到之前刚才一下帮找回里提到")
BROWSER_APPS = {"Edge", "Chrome", "Firefox", "Brave", "Bilibili"}
RULES = (
    (r"报错|错误|异常|爆|oom|traceback|红色", 2.5, "红色报错事件", "kind", {"traceback"}),
    (r"网页|浏览器|issue|github|搜", 1.6, "浏览器网页", "app", BROWSER_APPS),
    (r"b ?站|bilibili|视频|教程|up ?主", 2.6, "视频", "kind", {"video"}),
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
            webpages = [event for event in reversed(prefix) if event["app"] in BROWSER_APPS]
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


def _event_seconds(event: dict) -> float | None:
    if (timestamp := event.get("recorded_at")) is not None:
        return float(timestamp) / 1000.0
    raw = str(event.get("time") or "").strip()
    parts = raw.split(":")
    if len(parts) == 3 and all(p.isdigit() for p in parts):
        h, m, s = (int(p) for p in parts)
        return float(h * 3600 + m * 60 + s)
    return None


def _title_tokens(title: str) -> set[str]:
    norm = re.findall(r"[a-z0-9_.+-]{2,}|[\u4e00-\u9fff]{2,}", str(title or "").lower())
    return set(norm)


def _bigrams(text: str) -> set[str]:
    cleaned = _norm(text)
    if len(cleaned) < 2:
        return {cleaned} if cleaned else set()
    return {cleaned[i : i + 2] for i in range(len(cleaned) - 1)}


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def _should_merge_pair(
    tail: dict,
    nxt: dict,
    *,
    low_strength_threshold: float,
    similarity_threshold: float,
    max_gap_seconds: int,
) -> bool:
    if tail.get("is_starred") or nxt.get("is_starred"):
        return False
    t_sal = float(tail.get("salience_score") or 0.0)
    n_sal = float(nxt.get("salience_score") or 0.0)
    # Never swallow high-salience anchor events into an adjacent routine slice.
    if t_sal >= 0.80 or n_sal >= 0.80:
        return False
    t_sec = _event_seconds(tail)
    n_sec = _event_seconds(nxt)
    if t_sec is not None and n_sec is not None and abs(n_sec - t_sec) > max_gap_seconds:
        return False

    t_mem = float(tail.get("memory_strength") or 0.0)
    n_mem = float(nxt.get("memory_strength") or 0.0)
    same_app = tail.get("app") == nxt.get("app")
    same_cat = tail.get("category") == nxt.get("category")

    # Path 1: consecutive low-memory-strength slices within the same app or activity category.
    if t_mem < low_strength_threshold and n_mem < low_strength_threshold and (same_app or same_cat):
        return True

    # Path 2: similar consecutive episodes (same app + similar title, shared keywords, or high summary overlap).
    kw_sim = _jaccard(_keywords(tail), _keywords(nxt))
    if kw_sim >= similarity_threshold:
        return True
    if same_app:
        t_title = _norm(tail.get("window_title") or "")
        n_title = _norm(nxt.get("window_title") or "")
        if t_title and n_title and (t_title == n_title or _jaccard(_title_tokens(tail.get("window_title") or ""), _title_tokens(nxt.get("window_title") or "")) >= similarity_threshold):
            return True
    sum_sim = _jaccard(_bigrams(tail.get("summary") or ""), _bigrams(nxt.get("summary") or ""))
    return sum_sim >= 0.50


def _merge_cluster(cluster: list[dict]) -> dict:
    if len(cluster) == 1:
        return dict(cluster[0])
    rep = max(cluster, key=lambda e: (float(e.get("salience_score") or 0.0), float(e.get("memory_strength") or 0.0)))
    merged = dict(rep)
    merged["merged_count"] = len(cluster)

    total_dur = sum(int(e.get("duration") or 3) for e in cluster)
    first_sec = _event_seconds(cluster[0])
    last_sec = _event_seconds(cluster[-1])
    if first_sec is not None and last_sec is not None and last_sec >= first_sec:
        total_dur = max(total_dur, round(last_sec - first_sec) + int(cluster[-1].get("duration") or 3))
    merged["duration"] = max(3, min(600, total_dur))

    seen_kw: dict[str, str] = {}
    for ev in cluster:
        for word in ev.get("keywords") or []:
            key = word.strip().casefold()
            if key and key not in seen_kw:
                seen_kw[key] = word.strip()
    merged["keywords"] = list(seen_kw.values())[:6]

    asr_rows: list[dict] = []
    seen_asr: set[str] = set()
    for ev in cluster:
        for row in ev.get("asr") or []:
            text = str(row.get("text") or "").strip()
            if text and text not in seen_asr:
                seen_asr.add(text)
                asr_rows.append(dict(row))
    merged["asr"] = asr_rows

    base_summary = re.sub(r"^（已合并 \d+ 条[^）]*）", "", str(rep.get("summary") or "")).strip()
    first_t = str(cluster[0].get("time") or "")
    last_t = str(cluster[-1].get("time") or "")
    span_label = f"{first_t}–{last_t}" if first_t and last_t and first_t != last_t else first_t
    prefix = f"（已合并 {len(cluster)} 条相似/低强度片段 · {span_label}）" if span_label else f"（已合并 {len(cluster)} 条相似/低强度片段）"
    merged["summary"] = f"{prefix}{base_summary}" if base_summary else prefix
    return merged


def compress_events(
    events: list[dict],
    *,
    low_strength_threshold: float = 0.62,
    similarity_threshold: float = 0.45,
    max_gap_seconds: int = 300,
) -> list[dict]:
    """Non-destructively merge consecutive low-strength or similar unstarred events."""
    if len(events) <= 1:
        return [dict(e) for e in events]
    clusters: list[list[dict]] = [[events[0]]]
    for event in events[1:]:
        last_cluster = clusters[-1]
        if _should_merge_pair(
            last_cluster[-1],
            event,
            low_strength_threshold=low_strength_threshold,
            similarity_threshold=similarity_threshold,
            max_gap_seconds=max_gap_seconds,
        ):
            last_cluster.append(event)
        else:
            clusters.append([event])
    return [_merge_cluster(group) for group in clusters]


def _local_ranked_candidates(query: str, events: list[dict]) -> list[tuple[float, dict, list[str]]]:
    normalized = _norm(query)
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
    return scored


def recall(query: str, events: list[dict]) -> dict:
    normalized = _norm(query)
    if not normalized:
        return {"answer": "请先输入想回忆的内容。", "hits": []}
    picked = _scripted(query, events)
    if not picked:
        scored = _local_ranked_candidates(query, events)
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


def _resolve_recall_llm_config() -> tuple[str, str | None, str] | None:
    if is_global_privacy_enabled():
        try:
            return normalize_endpoint(local_privacy_endpoint(), allow_remote=False), None, local_privacy_model()
        except (VLMUnavailable, ValueError):
            return None
    mode = configured_vlm_backend()
    api_key = (os.environ.get(API_KEY_ENV_VAR) or "").strip() or None
    base = ""
    for env_name in ENDPOINT_ENV_VARS:
        candidate = (os.environ.get(env_name) or "").strip()
        if candidate:
            base = candidate
            break
    if mode not in {"openai", "auto"} and not (api_key or base):
        return None
    if mode == "transformers" or mode == "mock":
        return None
    try:
        endpoint = normalize_endpoint(base or None, allow_remote=bool(api_key))
    except VLMUnavailable:
        return None
    model = (
        (os.environ.get(SERVER_MODEL_ENV_VAR) or "").strip()
        or (os.environ.get(MODEL_ENV_VAR) or "").strip()
        or "gemini-4-hydrogen"
    )
    return endpoint, api_key, model


def recall_with_llm(
    query: str,
    events: list[dict],
    *,
    timeout: float = 35.0,
    max_retries: int = 2,
    sleep=time.sleep,
) -> dict | None:
    """Query the shared OpenAI-compatible Gemini endpoint for semantic memory recall."""
    if not _norm(query):
        return None
    config = _resolve_recall_llm_config()
    if config is None:
        return None
    endpoint, api_key, model = config

    context_events = events
    if len(context_events) > 40:
        compressed = compress_events(context_events)
        context_events = compressed if len(compressed) <= 40 else context_events
    if len(context_events) > 50:
        ranked = [row[1] for row in _local_ranked_candidates(query, context_events)[:30]]
        keep_ids = {e["event_id"] for e in ranked} | {e["event_id"] for e in context_events[-15:]}
        context_events = [e for e in context_events if e["event_id"] in keep_ids][:50]

    lines = []
    valid_ids: set[int] = set()
    for ev in context_events:
        eid = int(ev["event_id"])
        valid_ids.add(eid)
        kw = ", ".join((ev.get("keywords") or [])[:5])
        asr_txt = " / ".join(str(r.get("text") or "").strip() for r in (ev.get("asr") or []) if str(r.get("text") or "").strip())
        asr_part = f" | speech={asr_txt[:120]}" if asr_txt else ""
        lines.append(
            f"[id={eid} time={_recorded_time(ev)} app={ev.get('app','')} "
            f"salience={float(ev.get('salience_score') or 0):.2f}] "
            f"title={ev.get('window_title','')} | summary={ev.get('summary','')} | kw={kw}{asr_part}"
        )

    events_block = "\n".join(lines) if lines else "(当前会话暂无录制切片)"
    system_msg = (
        "You are CortexClip's episodic memory recall assistant. "
        "Answer the user's question in concise Chinese strictly using the provided recorded events "
        "(or reply helpfully as the assistant when no events are recorded yet, with hits=[]). "
        "Return ONLY valid JSON with keys: "
        '"answer" (string, concise helpful answer referencing concrete time/app/summary; if no event matches, explain honestly), '
        '"hits" (array of up to 3 objects: {"event_id": int, "score": float 0..1, "reason": string}). '
        "Only cite event_id numbers that exist in the event list."
    )
    user_msg = f"Recorded events:\n{events_block}\n\nUser query: {query.strip()}"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_msg},
            {"role": "user", "content": user_msg},
        ],
        "temperature": 0.2,
        "max_tokens": 1024,
    }
    headers = {"Content-Type": "application/json", "User-Agent": "CortexClip/1.0"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    request = urllib.request.Request(
        endpoint,
        json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers,
        method="POST",
    )

    response = None
    for attempt in range(max(0, int(max_retries)) + 1):
        try:
            response = urllib.request.urlopen(request, timeout=timeout)
            break
        except urllib.error.HTTPError as exc:
            if (exc.code == 429 or 500 <= exc.code < 600) and attempt < max_retries:
                delay = min(MAX_RETRY_BACKOFF_SECONDS, DEFAULT_RETRY_BACKOFF_SECONDS * (2 ** attempt))
                close_exc = getattr(exc, "close", None)
                if callable(close_exc):
                    try:
                        close_exc()
                    except Exception:  # noqa: BLE001
                        pass
                sleep(delay)
                continue
            logger.warning("Gemini recall HTTP %s at %s", exc.code, endpoint)
            return None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            logger.warning("Gemini recall request failed at %s: %s", endpoint, exc)
            return None

    try:
        body = json.load(response)
        raw_text = _extract_openai_content(body).strip()
        fenced = re.match(r"^\s*```(?:json|JSON)?\s*(.*?)\s*```\s*$", raw_text, re.DOTALL)
        if fenced:
            raw_text = fenced.group(1).strip()
        try:
            parsed = json.loads(raw_text)
        except json.JSONDecodeError:
            parsed = _decode_first_object(raw_text)
    except (ValueError, VLMResponseError, UnicodeDecodeError) as exc:
        logger.warning("Gemini recall returned invalid JSON: %s", exc)
        return None
    finally:
        close_resp = getattr(response, "close", None)
        if callable(close_resp):
            try:
                close_resp()
            except Exception:  # noqa: BLE001
                pass

    if not isinstance(parsed, dict):
        return None
    answer = str(parsed.get("answer") or "").strip()
    if not answer:
        return None
    clean_hits = []
    seen_hits: set[int] = set()
    raw_hits = parsed.get("hits")
    if isinstance(raw_hits, list):
        for item in raw_hits:
            if not isinstance(item, dict):
                continue
            try:
                eid = int(item.get("event_id"))
            except (TypeError, ValueError):
                continue
            if eid not in valid_ids or eid in seen_hits:
                continue
            seen_hits.add(eid)
            try:
                score = float(item.get("score", 0.75))
            except (TypeError, ValueError):
                score = 0.75
            if not math.isfinite(score):
                score = 0.75
            score = max(0.0, min(0.99, round(score, 3)))
            reason = str(item.get("reason") or "语义相关").strip()[:80] or "语义相关"
            clean_hits.append({"event_id": eid, "score": score, "reason": reason})
            if len(clean_hits) >= 3:
                break
    return {
        "answer": answer,
        "hits": clean_hits,
        "provider": "local-gemma4" if is_global_privacy_enabled() else "gemini",
    }


def recall_smart(query: str, events: list[dict]) -> dict:
    if not _norm(query):
        return {"answer": "请先输入想回忆的内容。", "hits": []}
    llm_result = recall_with_llm(query, events)
    if llm_result is not None:
        return llm_result
    return recall(query, events)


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
