export type AppKey =
  | 'PDF阅读器'
  | 'VS Code'
  | 'Edge'
  | 'Bilibili'
  | '终端'
  | '桌面'
  | '音乐'

export type EventKind =
  | 'paper'
  | 'run'
  | 'traceback'
  | 'issue'
  | 'docs'
  | 'video'
  | 'idle'
  | 'music'
  | 'edit'
  | 'scale'
  | 'traceback2'
  | 'success'

export interface SalienceBreakdown {
  visual: number
  speech: number
  semantic: number
}

export interface AsrLine {
  t: number
  text: string
}

export interface MemoryEvent {
  event_id: number
  time: string
  app: AppKey
  window_title: string
  kind: EventKind
  summary: string
  keywords: string[]
  salience_score: number
  memory_strength: number
  base_strength: number
  is_starred: boolean
  duration: number
  frame_path: string
  asr: AsrLine[]
  breakdown: SalienceBreakdown
  category: 'code' | 'doc' | 'video' | 'idle'
}

export interface RecallHit {
  event_id: number
  score: number
  reason: string
}

export interface RecallResult {
  answer: string
  hits: RecallHit[]
}

export interface StarResult {
  event_id: number
  is_starred: boolean
  memory_strength: number
}

export interface GraphNode {
  id: number
  label: string
  app: AppKey
  memory_strength: number
}

export interface GraphEdge {
  source: number
  target: number
  label: string
  kind: 'keyword' | 'causal'
}

export interface GraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface StoryItem {
  event_id: number
  time: string
  title: string
  detail: string
}

export interface TodoItem {
  id: string
  text: string
  event_id: number
}

export interface ConsolidateResult {
  storyline: StoryItem[]
  todos: TodoItem[]
  compression_stats: {
    raw_frames: number
    memories: number
    ratio: number
  }
}

export interface ProactiveHint {
  triggered: boolean
  message: string
  related_event_id: number | null
  similarity: number
}

export type ToastTone = 'info' | 'success' | 'warn' | 'error'

export interface ToastMsg {
  id: number
  tone: ToastTone
  text: string
}
