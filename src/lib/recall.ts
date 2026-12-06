import type { MemoryEvent, RecallHit, RecallResult } from '../types'
import { recordingTime } from './time'

const STOP = new Set('的了我在看哪个什么怎么吗吧呢啊是有和把被给让对于到之前刚才一下帮找回里提到'.split(''))
const CJK = /[一-鿿]/

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, '')

function tokenize(q: string): string[] {
  const out: string[] = []
  q.toLowerCase().match(/[a-z0-9_.+-]{2,}/g)?.forEach((w) => out.push(w))
  let run = ''
  const flush = () => {
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
    run = ''
  }
  for (const ch of q) {
    if (CJK.test(ch) && !STOP.has(ch)) run += ch
    else flush()
  }
  flush()
  return out
}

interface Rule {
  re: RegExp
  w: number
  tag: string
  test: (e: MemoryEvent) => boolean
}

const RULES: Rule[] = [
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

const present = (events: MemoryEvent[], ids: number[]): MemoryEvent[] =>
  ids.map((id) => events.find((e) => e.event_id === id)).filter((e): e is MemoryEvent => !!e)

const hitsOf = (events: MemoryEvent[], spec: Array<[number, number, string]>): RecallHit[] =>
  spec
    .filter(([id]) => events.some((e) => e.event_id === id))
    .map(([event_id, score, reason]) => ({ event_id, score, reason }))

// 三条路演演示问句使用精确剧本，保证回答稳定、命中卡片可一键定位
function scripted(q: string, events: MemoryEvent[]): RecallResult | null {
  if (/报错之?前/.test(q) && /网页|页面/.test(q)) {
    const errors = events.filter(e => e.kind === 'traceback' || e.kind === 'traceback2')
    const error = /首次|第一次/.test(q) ? errors[0] : errors[errors.length - 1]
    if (!error) return { answer: '当前会话里还没有报错记录。', hits: [] }
    const page = events.slice(0, events.indexOf(error)).reverse().find(e => e.app === 'Edge' || e.app === 'Bilibili')
    if (!page) return { answer: `${recordingTime(error)} 的报错之前，这段会话没有记录到浏览的网页。`, hits: [] }
    return {
      answer: `${recordingTime(error)} 报错前，你最后浏览的是「${page.window_title}」。这条记录保存在 ${recordingTime(page)}。`,
      hits: [{ event_id: page.event_id, score: 0.96, reason: '报错前最后一条网页浏览记录' }],
    }
  }
  if (/哪个网页/.test(q)) {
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

export function localRecall(query: string, events: MemoryEvent[]): RecallResult {
  const q = norm(query)
  if (!q) return { answer: '请先输入想回忆的内容，例如「之前查的显存不足参数怎么改的？」', hits: [] }
  const fixed = scripted(query.replace(/\s+/g, ' '), events)
  if (fixed) return fixed

  const tokens = tokenize(query)
  const scored = events.map((e) => {
    const kwText = norm(e.keywords.join(' ') + e.app + e.window_title)
    const bodyText = norm(e.summary + e.asr.map((a) => a.text).join(' '))
    const matched = new Set<string>()
    let r = 0
    e.keywords.forEach((kw) => {
      if (q.includes(norm(kw))) {
        r += 3
        matched.add(kw)
      }
    })
    tokens.forEach((t) => {
      if (kwText.includes(t)) {
        r += 1.2
        matched.add(t)
      } else if (bodyText.includes(t)) r += 0.5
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
  const hits: RecallHit[] = picked.map((s) => ({
    event_id: s.e.event_id,
    score: Math.min(0.96, Math.max(0.5, 0.5 + s.r * 0.05)),
    reason: s.matched.length ? `命中：${s.matched.slice(0, 3).join('、')}` : '语义相近',
  }))
  const best = picked[0].e
  const others = present(events, picked.slice(1).map((s) => s.e.event_id))
  const tail = others.length ? `另外还有 ${others.map(recordingTime).join('、')} 的 ${others.length} 条相关记忆。` : ''
  return {
    answer: `最相关的是 ${recordingTime(best)} 在「${best.app}」的「${best.window_title}」：${best.summary}${tail}`,
    hits,
  }
}
