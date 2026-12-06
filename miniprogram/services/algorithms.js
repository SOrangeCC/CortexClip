const { DEJAVU_SOURCE_ID, DEJAVU_TARGET_ID } = require('../data/demoSnapshot')

// Apple 浅色模式语义色板
const COLORS = {
  cyan: '#32ADE6',
  coral: '#FF3B30',
  violet: '#AF52DE',
  emerald: '#34C759',
  amber: '#FFCC00',
  slate: '#8E8E93',
  blue: '#007AFF',
  pink: '#FF2D55',
  teal: '#30B0C7',
  edge: '#1C1C1E',
}

const APP_COLOR = {
  'PDF阅读器': COLORS.blue,
  'VS Code': COLORS.cyan,
  Edge: COLORS.teal,
  Bilibili: COLORS.pink,
  '终端': COLORS.emerald,
  '桌面': COLORS.slate,
  '音乐': COLORS.amber,
}

const APP_SHORT = {
  'PDF阅读器': 'PDF',
  'VS Code': 'IDE',
  Edge: 'WEB',
  Bilibili: 'BIL',
  '终端': 'TERM',
  '桌面': 'DESK',
  '音乐': 'BGM',
}

const KIND_LABEL = {
  paper: '论文精读',
  traceback: '首次 CUDA OOM',
  issue: 'GitHub Issue',
  docs: '官方文档',
  video: 'B 站量化教程',
  idle: '桌面空闲',
  music: '切歌',
  edit: '改 batch_size',
  scale: '调图像缩放',
  traceback2: '再次 OOM',
  run: '修复重跑',
  success: '190 passed',
}

const HIGH_SALIENCE = 0.85

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v))
}

function eventColor(e) {
  if (!e) return COLORS.cyan
  if (e.is_starred) return COLORS.violet
  if (e.salience_score >= HIGH_SALIENCE) return COLORS.coral
  if (e.category === 'idle') return COLORS.slate
  return COLORS.cyan
}

function eventToneName(e) {
  if (!e) return '常规认知'
  if (e.is_starred) return '已巩固'
  if (e.salience_score >= HIGH_SALIENCE) return '高显著异常'
  if (e.category === 'idle') return '低显著'
  return '常规认知'
}

function eventBadgeClass(e) {
  if (!e) return 'cc-badge-cyan'
  if (e.is_starred) return 'cc-badge-violet'
  if (e.salience_score >= HIGH_SALIENCE) return 'cc-badge-coral'
  if (e.category === 'idle') return 'cc-badge-slate'
  return 'cc-badge-cyan'
}

// 时间工具
function pad2(n) {
  return String(Math.floor(n)).padStart(2, '0')
}

function timeToSec(t) {
  const parts = String(t || '00:00:00').split(':')
  const h = Number(parts[0] || 0)
  const m = Number(parts[1] || 0)
  const s = Number(parts[2] || 0)
  return (Number.isFinite(h) ? h : 0) * 3600 + (Number.isFinite(m) ? m : 0) * 60 + (Number.isFinite(s) ? s : 0)
}

function localClock(milliseconds) {
  const date = new Date(milliseconds)
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad2).join(':')
}

function recordingTime(event) {
  if (!event) return '00:00:00'
  if (event.recorded_at === undefined || event.recorded_at === null) return event.time || '00:00:00'
  const date = new Date(event.recorded_at)
  const day = [date.getFullYear(), pad2(date.getMonth() + 1), pad2(date.getDate())].join('-')
  return day + ' ' + localClock(event.recorded_at)
}

function shortTime(t) {
  return String(t || '00:00').slice(0, 5)
}

function mmss(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return `${pad2(s / 60)}:${pad2(s % 60)}`
}

function minutesBetween(a, b) {
  return Math.max(1, Math.round(Math.abs(timeToSec(b) - timeToSec(a)) / 60))
}

function pct(v) {
  return `${Math.round((Number(v) || 0) * 100)}%`
}

// 艾宾浩斯遗忘曲线
const FORGET_STOPS = [
  { label: '此刻', hours: 0 },
  { label: '+12小时', hours: 12 },
  { label: '+3天', hours: 72 },
  { label: '+7天', hours: 168 },
]

const HARDWARE_DECAY_MAX_STEP = 10

function hoursAt(pos) {
  const last = FORGET_STOPS.length - 1
  const p = Math.min(last, Math.max(0, Number(pos) || 0))
  const i = Math.min(last - 1, Math.floor(p))
  const a = FORGET_STOPS[i].hours
  const b = FORGET_STOPS[i + 1].hours
  return a + (b - a) * (p - i)
}

function hoursLabel(hours) {
  if (hours <= 0) return '此刻'
  if (hours < 1) return `+${Math.round(hours * 60)}分钟`
  if (hours < 24) return `+${Math.round(hours)}小时`
  return `+${Number((hours / 24).toFixed(1))}天`
}

function strengthLabel(hours) {
  return hours > 0 ? `${hoursLabel(hours)} 预计强度` : '当前估计强度'
}

function stabilityHours(salience, reviewCount = 0) {
  const s = clamp(Number(salience) || 0, 0, 1)
  return (24 + 150 * s * s) * (1 + clamp(Math.floor(reviewCount) || 0, 0, 8))
}

function decayedStrength(e, hours = 0, now = Date.now()) {
  if (e.is_starred) return 1
  const anchor = Number.isFinite(e.last_reviewed_at) ? e.last_reviewed_at : e.recorded_at
  const ageHours = Number.isFinite(anchor) ? (now - anchor) / 3600000 : 0
  const elapsed = Math.max(0, ageHours + hours)
  const stability = Number.isFinite(e.stability_hours) && e.stability_hours > 0
    ? e.stability_hours
    : stabilityHours(e.salience_score, e.review_count)
  const base = Number.isFinite(e.base_strength) ? e.base_strength : e.memory_strength
  return clamp(base, 0, 1) * Math.exp(-elapsed / stability)
}

function applyForgetting(events, hours, now = Date.now()) {
  return (events || []).map((e) => ({
    ...e,
    memory_strength: decayedStrength(e, hours, now),
  }))
}

function decayStepToForgetPos(step) {
  const num = Number(step)
  const clamped = Math.min(HARDWARE_DECAY_MAX_STEP, Math.max(0, Number.isFinite(num) ? num : 0))
  return (clamped / HARDWARE_DECAY_MAX_STEP) * (FORGET_STOPS.length - 1)
}

// 个人注意力偏好（5 主题）
const TOPICS = [
  { topic: '代码报错', color: COLORS.coral, base: 92, kinds: ['traceback', 'traceback2'] },
  { topic: '技术文档', color: COLORS.blue, base: 78, kinds: ['issue', 'docs'] },
  { topic: '视频教程', color: COLORS.pink, base: 65, kinds: ['video'] },
  { topic: '参数调优', color: COLORS.emerald, base: 52, kinds: ['edit', 'scale', 'run', 'success'] },
  { topic: '论文精读', color: COLORS.violet, base: 38, kinds: ['paper'] },
]

function computeAttention(events) {
  const list = events || []
  return TOPICS.map((t) => {
    const starredCount = list.filter((e) => e.is_starred && t.kinds.includes(e.kind)).length
    return {
      topic: t.topic,
      color: t.color,
      base: t.base,
      starredCount,
      value: Math.min(99, t.base + starredCount * 4),
    }
  })
}

function topicOfKind(kind) {
  const found = TOPICS.find((t) => t.kinds.includes(kind))
  return found ? found.topic : null
}

// 记忆星图构建（因果排查链 + 共享关键词边）
const CAUSAL = [
  [1, 2],
  [2, 3],
  [3, 8],
  [5, 8],
  [8, 9],
  [9, 10],
  [10, 11],
  [11, 12],
]
const MAX_KEYWORD_FANOUT = 4

function buildGraph(events) {
  const sorted = [...(events || [])].sort((a, b) => a.event_id - b.event_id)
  const ids = new Set(sorted.map((e) => e.event_id))
  const edges = []
  const seen = new Set()

  const add = (s, t, label, kind) => {
    if (s === t || !ids.has(s) || !ids.has(t)) return
    const key = s < t ? `${s}-${t}` : `${t}-${s}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ source: s, target: t, label, kind })
  }

  CAUSAL.forEach(([s, t]) => add(s, t, '因果排查链', 'causal'))

  const byKeyword = new Map()
  sorted.forEach((e) => {
    ;(e.keywords || []).forEach((kw) => {
      const list = byKeyword.get(kw) || []
      list.push(e.event_id)
      byKeyword.set(kw, list)
    })
  })
  byKeyword.forEach((list, kw) => {
    if (list.length < 2 || list.length > MAX_KEYWORD_FANOUT) return
    for (let i = 0; i < list.length - 1; i++) {
      add(list[i], list[i + 1], `共享关键词: ${kw}`, 'keyword')
    }
  })

  const degree = new Map()
  edges.forEach((ed) => {
    degree.set(ed.source, (degree.get(ed.source) || 0) + 1)
    degree.set(ed.target, (degree.get(ed.target) || 0) + 1)
  })
  sorted.forEach((e, i) => {
    if (i === 0 || (degree.get(e.event_id) || 0) > 0) return
    add(sorted[i - 1].event_id, e.event_id, e.event_id > 12 ? '时序因果链' : '时序相邻', 'causal')
  })

  const nodes = sorted.map((e) => ({
    id: e.event_id,
    label: KIND_LABEL[e.kind] || e.kind || `#${e.event_id}`,
    app: e.app,
    memory_strength: e.memory_strength,
    salience_score: e.salience_score,
    is_starred: e.is_starred,
    category: e.category,
    time: e.time,
  }))

  return { nodes, edges }
}

// 语义召回（3 条演示问句 + 关键词/规则打分）
const DEMO_QUERIES = [
  '红色报错前我看过哪个网页？',
  '之前查的显存不足参数怎么改的？',
  'B站视频里的优化结论是什么？',
]

const STOP = new Set('的了我在看哪个什么怎么吗吧呢啊是有和把被给让对于到之前刚才一下帮找回里提到'.split(''))
const CJK = /[\u4e00-\u9fff]/

function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '')
}

function tokenize(q) {
  const out = []
  const ascii = String(q || '').toLowerCase().match(/[a-z0-9_.+-]{2,}/g)
  if (ascii) ascii.forEach((w) => out.push(w))
  let run = ''
  const flush = () => {
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
    run = ''
  }
  for (const ch of String(q || '')) {
    if (CJK.test(ch) && !STOP.has(ch)) run += ch
    else flush()
  }
  flush()
  return out
}

const RULES = [
  { re: /报错|错误|异常|爆|oom|traceback|红色/i, w: 2.5, tag: '红色报错事件', test: (e) => e.kind === 'traceback' || e.kind === 'traceback2' },
  { re: /网页|浏览器|issue|github|搜/i, w: 1.6, tag: '浏览器网页', test: (e) => e.app === 'Edge' },
  { re: /b ?站|bilibili|视频|教程|up ?主/i, w: 2.6, tag: 'B 站视频', test: (e) => e.app === 'Bilibili' },
  { re: /参数|配置|改|调/i, w: 1.4, tag: '参数调整', test: (e) => e.kind === 'edit' || e.kind === 'scale' || e.kind === 'run' },
  { re: /论文|pdf/i, w: 2.2, tag: '论文阅读', test: (e) => e.kind === 'paper' },
  { re: /测试|通过|pytest|成功/i, w: 2.2, tag: '测试通过', test: (e) => e.kind === 'success' },
  { re: /音乐|歌|播放/i, w: 2.2, tag: '音乐播放', test: (e) => e.kind === 'music' },
  { re: /空闲|桌面|离开/i, w: 2.2, tag: '桌面空闲', test: (e) => e.kind === 'idle' },
  { re: /文档|官方/i, w: 1.6, tag: '官方文档', test: (e) => e.kind === 'docs' },
]

function hitsOf(events, spec) {
  return spec
    .filter(([id]) => events.some((e) => e.event_id === id))
    .map(([event_id, score, reason]) => ({ event_id, score, reason }))
}

function scriptedRecall(q, events) {
  if (/红色报错前|报错前.*网页|哪个网页/.test(q)) {
    const hits = hitsOf(events, [
      [3, 0.93, '标题含 CUDA OOM，与红色报错同主题，且紧接首次报错之后打开'],
      [4, 0.74, '随后查阅的 PyTorch 显存管理文档，属于同一排查链'],
      [5, 0.61, '第二次报错前最近浏览的页面：B 站量化教程'],
    ])
    return {
      answer:
        '红色 CUDA OOM 报错（10:04）之后，你最先打开的网页是 Edge 里的 GitHub Issue #4127「CUDA out of memory when fine-tuning on 12GB GPU」（10:06），随后又看了 PyTorch 官方显存管理文档（10:09）和 B 站量化教程（10:12）。与报错最相关的是 Issue #4127。',
      hits,
    }
  }
  if (/显存不足/.test(q) && /参数|改/.test(q)) {
    const hits = hitsOf(events, [
      [8, 0.95, '在 config.yaml 中直接修改了显存相关参数'],
      [3, 0.88, '参数方案的出处：GitHub Issue #4127 的高赞回复'],
      [11, 0.79, '修复重跑：image_size 调回 448 并设置 max_split_size_mb'],
    ])
    return {
      answer:
        '显存不足时你做了三处修改：① batch_size 由 32 降到 8，梯度累积设为 4 步，并打开 gradient_checkpointing（10:18，config.yaml）；② 设置环境变量 PYTORCH_CUDA_ALLOC_CONF=max_split_size_mb:128 缓解碎片（出自 Issue #4127）；③ 再次报错后把 image_size 从 896 调回 448（10:26），显存稳定在 8.9GB。',
      hits,
    }
  }
  if (/(b ?站|bilibili|视频).*(结论|优化)|优化结论/i.test(q)) {
    const hits = hitsOf(events, [
      [5, 0.96, 'B 站教程视频，ASR 字幕中直接给出三条优化结论'],
      [8, 0.72, '你随后按这些结论修改了 config.yaml'],
    ])
    return {
      answer:
        'B 站《4-bit 量化显存优化实战》（10:12）给出三条结论：① 量化类型选 NF4 并开启 double quant；② group_size 取 128，精度与显存最均衡；③ 梯度检查点配合 batch_size 8，显存可压到 9GB 以内。视频最后还提醒：输入图片分辨率别开太大，是隐形的显存杀手。',
      hits,
    }
  }
  return null
}

function runRecall(query, events) {
  const list = events || []
  const q = norm(query)
  if (!q) {
    return { answer: '请先输入想回忆的内容，例如「之前查的显存不足参数怎么改的？」', hits: [] }
  }
  const fixed = scriptedRecall(String(query || '').replace(/\s+/g, ' '), list)
  if (fixed && fixed.hits.length > 0) return fixed

  const tokens = tokenize(query)
  const scored = list.map((e) => {
    const kwText = norm((e.keywords || []).join(' ') + (e.app || '') + (e.window_title || ''))
    const bodyText = norm((e.summary || '') + (e.asr || []).map((a) => a.text).join(' '))
    const matched = new Set()
    let r = 0
    ;(e.keywords || []).forEach((kw) => {
      if (kw && q.includes(norm(kw))) {
        r += 3
        matched.add(kw)
      }
    })
    tokens.forEach((t) => {
      if (kwText.includes(t)) {
        r += 1.2
        matched.add(t)
      } else if (bodyText.includes(t)) {
        r += 0.5
      }
    })
    RULES.forEach((rule) => {
      if (rule.re.test(query) && rule.test(e)) {
        r += rule.w
        matched.add(rule.tag)
      }
    })
    return { e, r, matched: [...matched] }
  })

  const top = Math.max(0, ...scored.map((s) => s.r))
  if (top < 1.5) {
    return {
      answer: '在当前会话的情景记忆里没有找到足够相似的片段。可以换个说法，例如提到应用名、报错类型或参数名。',
      hits: [],
    }
  }
  const picked = scored
    .filter((s) => s.r >= Math.max(1.5, top * 0.4))
    .sort((a, b) => b.r - a.r)
    .slice(0, 3)

  const hits = picked.map((s) => ({
    event_id: s.e.event_id,
    score: Math.min(0.96, Math.max(0.5, 0.5 + s.r * 0.05)),
    reason: s.matched.length ? `命中：${s.matched.slice(0, 3).join('、')}` : '语义相近',
  }))

  const best = picked[0].e
  const others = picked.slice(1).map((s) => s.e)
  const tail = others.length ? `另外还有 ${others.map(recordingTime).join('、')} 的 ${others.length} 条相关记忆。` : ''
  return {
    answer: `最相关的是 ${recordingTime(best)} 在「${best.app}」的「${best.window_title}」：${best.summary}${tail}`,
    hits,
  }
}

// 睡眠巩固（Storyline + Todos + compression_stats）
const STORY_COPY = {
  2: { title: '训练启动即遭遇 CUDA OOM', detail: 'batch_size=32 的首个 step 就耗尽 12GB 显存，红色 Traceback 成为整个排查链的起点。' },
  3: { title: '在 GitHub Issue #4127 找到同类问题', detail: '高赞方案：降低 batch_size、开启梯度检查点、设置 max_split_size_mb。' },
  4: { title: '查官方文档确认显存碎片机制', detail: '缓存分配器会切碎显存块，PYTORCH_CUDA_ALLOC_CONF 可缓解。' },
  5: { title: 'B 站教程补全量化参数结论', detail: 'NF4 + double quant、group_size=128、梯度检查点配合 batch_size=8。' },
  8: { title: '把方案落地到 config.yaml', detail: 'batch_size 32→8，梯度累积 4 步，并启用 gradient_checkpointing。' },
  10: { title: '同类 OOM 再次出现', detail: 'image_size 提到 896 引发新的显存溢出，系统唤醒了 18 分钟前的 Issue 记忆。' },
  11: { title: '参照旧方案修复并重跑', detail: 'image_size 调回 448 并设置 max_split_size_mb:128，显存稳定在 8.9GB。' },
  12: { title: '回归测试全部通过', detail: 'pytest 输出 190 passed，调试闭环结束。' },
}

const TODO_POOL = [
  { id: 'todo-1', text: '将 image_size 固定为 448，并在 config.yaml 注明 896 会触发 CUDA OOM', event_id: 10 },
  { id: 'todo-2', text: '把 PYTORCH_CUDA_ALLOC_CONF=max_split_size_mb:128 写入启动脚本', event_id: 4 },
  { id: 'todo-3', text: '在 README 记录 NF4 + double quant + group_size 128 推荐配置', event_id: 5 },
  { id: 'todo-4', text: '为 train.py 增加显存预检，超出预算时提前告警', event_id: 2 },
  { id: 'todo-5', text: '把 Issue #4127 的解法整理进团队排障手册', event_id: 3 },
]

const MEMORY_COUNT = 8
const BASE_FRAMES = 360

function buildConsolidate(events, rawFrames) {
  const list = events || []
  const nonIdle = list.filter((e) => e.category !== 'idle')
  const pool = nonIdle.length ? nonIdle : list

  const chosen = [...pool]
    .sort((a, b) => (b.salience_score + (b.is_starred ? 1 : 0)) - (a.salience_score + (a.is_starred ? 1 : 0)))
    .slice(0, MEMORY_COUNT)
    .sort((a, b) => a.event_id - b.event_id)

  const storyline = chosen.map((e) => {
    const copy = STORY_COPY[e.event_id]
    return {
      event_id: e.event_id,
      time: recordingTime(e),
      title: copy ? copy.title : (e.window_title || e.app),
      detail: copy ? copy.detail : e.summary,
    }
  })

  const have = new Set(list.map((e) => e.event_id))
  const todos = TODO_POOL.filter((t) => have.has(t.event_id))

  const raw = typeof rawFrames === 'number' && rawFrames > 0 ? rawFrames : BASE_FRAMES
  const memories = storyline.length
  const redundancy_percent = raw > 0 ? Math.round(((raw - memories) / raw) * 1000) / 10 : 0

  return {
    storyline,
    todos,
    compression_stats: {
      raw_frames: raw,
      memories,
      redundancy_percent,
      ratio: redundancy_percent,
    },
  }
}

// 既视感唤醒（相似度 >= 0.5 且共享关键词 >= 2；并兼容黄金对 10 <-> 3）
function sharedKeywordsBetween(a, b) {
  const mapA = new Map()
  ;(a.keywords || []).forEach((k) => {
    const key = String(k || '').trim().toLowerCase()
    if (key) mapA.set(key, String(k).trim())
  })
  const shared = []
  const union = new Set(mapA.keys())
  ;(b.keywords || []).forEach((k) => {
    const key = String(k || '').trim().toLowerCase()
    if (!key) return
    union.add(key)
    if (mapA.has(key) && !shared.includes(mapA.get(key))) {
      shared.push(mapA.get(key))
    }
  })
  return { shared, unionSize: union.size }
}

function computeHint(events, currentId) {
  const list = events || []
  const idx = list.findIndex((e) => e.event_id === currentId)
  if (idx < 0) {
    return { triggered: false, message: '', related_event_id: null, similarity: 0, shared_keywords: [] }
  }
  const cur = list[idx]

  // 黄金既视感触发对（事件 10 <-> 事件 3）
  if (currentId === DEJAVU_SOURCE_ID) {
    const target = list.find((e) => e.event_id === DEJAVU_TARGET_ID)
    if (target) {
      const { shared } = sharedKeywordsBetween(cur, target)
      const minutes = minutesBetween(target.time, cur.time)
      const kindName = target.kind === 'issue' ? 'GitHub Issue' : target.app
      return {
        triggered: true,
        related_event_id: target.event_id,
        similarity: 0.89,
        shared_keywords: shared.length ? shared : ['CUDA OOM', '显存'],
        message: `既视感唤醒：${minutes} 分钟前你在 ${kindName} 查阅过高度相似的 CUDA OOM 解法（相似度 89%），点击一键回溯`,
      }
    }
  }

  let best = null
  for (let i = 0; i < idx; i++) {
    const candidate = list[i]
    const { shared, unionSize } = sharedKeywordsBetween(cur, candidate)
    if (shared.length < 2 || unionSize === 0) continue
    const sim = shared.length / unionSize
    if (sim >= 0.5 && (!best || sim >= best.similarity)) {
      best = {
        event: candidate,
        similarity: sim,
        shared_keywords: shared.slice(0, 5),
      }
    }
  }

  if (!best) {
    return { triggered: false, message: '', related_event_id: null, similarity: 0, shared_keywords: [] }
  }

  const pctNum = Math.round(best.similarity * 100)
  return {
    triggered: true,
    related_event_id: best.event.event_id,
    similarity: best.similarity,
    shared_keywords: best.shared_keywords,
    message: `既视感唤醒：${recordingTime(best.event)} 在「${best.event.app}」记录了高度相似内容（相似度 ${pctNum}%），共同关键词：${best.shared_keywords.join('、')}`,
  }
}

module.exports = {
  COLORS,
  APP_COLOR,
  APP_SHORT,
  KIND_LABEL,
  HIGH_SALIENCE,
  clamp,
  eventColor,
  eventToneName,
  eventBadgeClass,
  timeToSec,
  localClock,
  recordingTime,
  shortTime,
  mmss,
  minutesBetween,
  pct,
  FORGET_STOPS,
  HARDWARE_DECAY_MAX_STEP,
  hoursAt,
  hoursLabel,
  strengthLabel,
  stabilityHours,
  decayedStrength,
  applyForgetting,
  decayStepToForgetPos,
  computeAttention,
  topicOfKind,
  buildGraph,
  DEMO_QUERIES,
  runRecall,
  buildConsolidate,
  sharedKeywordsBetween,
  computeHint,
}
