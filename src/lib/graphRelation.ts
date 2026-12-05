import type { GraphEdge, MemoryEvent } from '../types'
import { timeToSec } from './time'

export interface GraphRelation {
  title: string
  first: MemoryEvent
  second: MemoryEvent
  sharedKeywords: string[]
  questions: { label: string; answer: string }[]
}

// These explanations belong only to the annotated links in the bundled CUDA case.
// Live recordings can reuse the same IDs with entirely different content.
const demoReasons: Record<string, string> = {
  '1-2': '论文里记下的显存预算是接下来微调实验的背景。这次实验在第一个训练步骤就出现了显存溢出。',
  '2-3': 'train.py 首次报显存不足后，打开了讨论同类报错的 GitHub Issue #4127。帖子给出了减小 batch_size 和开启梯度检查点的建议。',
  '3-8': 'Issue #4127 建议减小 batch_size 并开启梯度检查点。后续 config.yaml 的编辑记录显示，batch_size 从 32 改成 8，同时启用了梯度检查点。',
  '5-8': '教程把 batch_size 8 与梯度检查点列入 12GB 显卡的微调方案。随后的配置记录采用了这两项设置。',
  '8-9': '配置文件把 batch_size 调到 8。下一次编辑保留了这个值，并在 preprocess.py 中将 image_size 从 448 提高到 896。',
  '9-10': 'preprocess.py 将 image_size 提高到 896。随后 train.py 再次显存溢出，报错记录把这次峰值归因于分辨率提高后的激活显存增长。',
  '10-11': '第二次显存溢出后，重跑记录把 image_size 调回 448，并设置了缓存分配器参数。该次训练的显存稳定在 8.9GB。',
  '11-12': '修复后的训练正常运行，随后执行 pytest 回归测试，记录了 190 passed 的结果。',
}

function clockInterval(events: readonly MemoryEvent[]) {
  // The API supplies local clock readings in capture order. Include observed
  // midnight rollovers between endpoints. Full dates are unavailable.
  let previous = timeToSec(events[0].time)
  let seconds = 0
  for (const event of events.slice(1)) {
    const next = timeToSec(event.time)
    seconds += (next - previous + 86400) % 86400
    previous = next
  }
  if (!Number.isFinite(seconds)) return ''
  if (!seconds) return '同一秒'
  const hours = Math.floor(seconds / 3600)
  const mins = Math.floor(seconds % 3600 / 60)
  const secs = seconds % 60
  return [hours && `${hours} 小时`, mins && `${mins} 分`, secs && `${secs} 秒`].filter(Boolean).join(' ')
}

export function describeGraphRelation(edge: GraphEdge, events: readonly MemoryEvent[], mock: boolean): GraphRelation | null {
  const sourceIndex = events.findIndex(event => event.event_id === edge.source)
  const targetIndex = events.findIndex(event => event.event_id === edge.target)
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return null
  const start = Math.min(sourceIndex, targetIndex), end = Math.max(sourceIndex, targetIndex)
  const first = events[start], second = events[end]
  const normalize = (word: string) => word.trim().toLowerCase()
  const otherKeywords = new Set(second.keywords.map(normalize))
  const common = new Map<string, string>()
  for (const keyword of first.keywords) {
    const key = normalize(keyword)
    if (key && otherKeywords.has(key) && !common.has(key)) common.set(key, keyword.trim())
  }
  const sharedKeywords = Array.from(common.values())
  const quotedWords = sharedKeywords.map(word => `「${word}」`).join('、')
  const curated = mock && edge.label === '因果排查链' && edge.kind === 'causal'
  const labelTerm = edge.label.match(/^(?:共享关键词\s*[:：·]|时序相邻\s*·)\s*(.+)$/)?.[1]
  let title: string
  let reason: string
  if (curated) {
    title = '排查步骤'
    reason = demoReasons[`${first.event_id}-${second.event_id}`] ?? '这两条记录在内置案例中被标为同一次排查的两个步骤。'
  } else if (edge.kind === 'keyword' || labelTerm) {
    title = edge.kind === 'keyword' ? '共享关键词' : '相邻记录中的共同线索'
    const term = labelTerm ? `「${common.get(normalize(labelTerm)) ?? labelTerm}」` : quotedWords
    const evidence = term ? `图谱用${term}连接这两条记录。` : '图谱将这两条记录标为关键词关联。'
    reason = edge.kind === 'keyword' ? evidence : `它们在采集顺序上相邻。${evidence}`
  } else {
    title = '时间相邻'
    reason = '图谱按采集顺序把相邻的两条记录连在一起。这条线提供的是时间线索。'
  }
  const interval = clockInterval(events.slice(start, end + 1))
  const timing = interval === '同一秒' ? '两条记录的钟点相同。'
    : interval ? `按记录中的钟点推算，两个起点相隔 ${interval}。` : ''
  const firstText = first.summary.trim() || first.window_title.trim() || first.app
  const secondText = second.summary.trim() || second.window_title.trim() || second.app
  const between = end - start - 1
  return {
    title, first, second, sharedKeywords,
    questions: [
      { label: '为什么相连？', answer: reason },
      { label: '分别记录了什么？', answer: `${first.time} · ${firstText}\n\n${second.time} · ${secondText}` },
      { label: '时间上相隔多久？', answer: `${first.time} 在前，${second.time} 在后。${timing}${between ? `中间还有 ${between} 条记录。` : '两条记录在时间轴上相邻。'}` },
    ],
  }
}
