import type { ConsolidateResult, MemoryEvent, StoryItem, TodoItem } from '../types'
import { recordingTime } from './time'

const STORY_COPY: Record<number, { title: string; detail: string }> = {
  2: { title: '训练启动即遭遇 CUDA OOM', detail: 'batch_size=32 的首个 step 就耗尽 12GB 显存，红色 Traceback 成为整个排查链的起点。' },
  3: { title: '在 GitHub Issue #4127 找到同类问题', detail: '高赞方案：降低 batch_size、开启梯度检查点、设置 max_split_size_mb。' },
  4: { title: '查官方文档确认显存碎片机制', detail: '缓存分配器会切碎显存块，PYTORCH_CUDA_ALLOC_CONF 可缓解。' },
  5: { title: 'B 站教程补全量化参数结论', detail: 'NF4 + double quant、group_size=128、梯度检查点配合 batch_size=8。' },
  8: { title: '把方案落地到 config.yaml', detail: 'batch_size 32→8，梯度累积 4 步，并启用 gradient_checkpointing。' },
  10: { title: '同类 OOM 再次出现', detail: 'image_size 提到 896 引发新的显存溢出，系统唤醒了 18 分钟前的 Issue 记忆。' },
  11: { title: '参照旧方案修复并重跑', detail: 'image_size 调回 448 并设置 max_split_size_mb:128，显存稳定在 8.9GB。' },
  12: { title: '回归测试全部通过', detail: 'pytest 输出 190 passed，调试闭环结束。' },
}

const TODO_POOL: Array<{ id: string; text: string; event_id: number }> = [
  { id: 'todo-1', text: '将 image_size 固定为 448，并在 config.yaml 注明 896 会触发 CUDA OOM', event_id: 10 },
  { id: 'todo-2', text: '把 PYTORCH_CUDA_ALLOC_CONF=max_split_size_mb:128 写入启动脚本', event_id: 4 },
  { id: 'todo-3', text: '在 README 记录 NF4 + double quant + group_size 128 推荐配置', event_id: 5 },
  { id: 'todo-4', text: '为 train.py 增加显存预检，超出预算时提前告警', event_id: 2 },
  { id: 'todo-5', text: '把 Issue #4127 的解法整理进团队排障手册', event_id: 3 },
]

const MEMORY_COUNT = 8
const BASE_FRAMES = 360

export function buildConsolidation(events: MemoryEvent[], liveCount = 0): ConsolidateResult {
  const chosen = events
    .filter((e) => e.category !== 'idle')
    .sort((a, b) => b.salience_score + (b.is_starred ? 1 : 0) - (a.salience_score + (a.is_starred ? 1 : 0)))
    .slice(0, MEMORY_COUNT)
    .sort((a, b) => a.event_id - b.event_id)

  const storyline: StoryItem[] = chosen.map((e) => {
    const copy = STORY_COPY[e.event_id]
    return {
      event_id: e.event_id,
      time: recordingTime(e),
      title: copy?.title ?? e.window_title,
      detail: copy?.detail ?? e.summary,
    }
  })

  const have = new Set(events.map((e) => e.event_id))
  const todos: TodoItem[] = TODO_POOL.filter((t) => have.has(t.event_id))

  const raw = BASE_FRAMES + liveCount * 15
  const memories = storyline.length
  const ratio = Math.round(((raw - memories) / raw) * 1000) / 10
  return { storyline, todos, compression_stats: { raw_frames: raw, memories, ratio } }
}

export function consolidationMarkdown(r: ConsolidateResult, done: Set<string>): string {
  const { raw_frames, memories, ratio } = r.compression_stats
  const lines: string[] = [
    '# CortexClip · 睡眠巩固回顾',
    '',
    `> 原始采集 ${raw_frames} 帧 → 提炼 ${memories} 条长期记忆 · 冗余压缩率 ${ratio}%`,
    '',
    '## 因果回顾日志',
    ...r.storyline.map((s) => `- **${s.time}** ${s.title}：${s.detail}`),
    '',
    '## 待办事项',
    ...r.todos.map((t) => `- [${done.has(t.id) ? 'x' : ' '}] ${t.text}`),
    '',
  ]
  return lines.join('\n')
}
