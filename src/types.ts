export type AppKey = string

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
  recorded_at?: number
  last_reviewed_at?: number | null
  review_count?: number
  stability_hours?: number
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
  merged_count?: number
}

export interface RecallHit {
  event_id: number
  score: number
  reason: string
}

export interface RecallResult {
  answer: string
  hits: RecallHit[]
  provider?: string
}

export interface StarResult {
  event_id: number
  is_starred: boolean
  memory_strength: number
}

export type ReviewResult = Required<Pick<MemoryEvent,
  'event_id' | 'last_reviewed_at' | 'review_count' | 'stability_hours' | 'base_strength' | 'memory_strength'>>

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

export interface CaptureSession {
  record_state?: RecordState
  session_id: string
  events: number
  start_ms: number | null
  end_ms: number | null
}

export type RecordState = 'idle' | 'recording' | 'stopping' | 'indexing' | 'stopped' | 'failed'

export interface RecordStatus {
  started_at_ms?: number
  session_id: string
  state: RecordState
  capture?: { elapsed_seconds: number; audio: boolean; warnings: string[] }
  warnings?: string[]
  error?: string
}

export interface CaptureExclusions {
  exclude_processes: string[]
  exclude_window_titles: string[]
}

export interface ExportStatus {
  session_id: string
  state: 'idle' | 'exporting' | 'ready' | 'failed'
  download_url?: string
  clips?: number
  events?: number
  warning?: string
  error?: string
}

export interface DeleteRecentResult {
  deleted_event_ids: number[]
  deleted_events: number
  deleted_files: number
  deleted_asr_segments: number
  wal_truncated: boolean
}

export type ToastTone = 'info' | 'success' | 'warn' | 'error'

export interface ToastMsg {
  id: number
  tone: ToastTone
  text: string
}

export type HardwareMode = 'REC' | 'DEJA_VU' | 'PRIVACY' | 'SLEEP'

export interface HardwareStatus {
  m: HardwareMode
  s: number
  n: number
  sim: number
  msg: string
  p: number
  decay_step: number
}

export interface HardwareDecayResult {
  decay_step: number
}

export interface HardwareSyncSnapshot {
  status: HardwareStatus
  seq: number
  action: string
  sessionId: string | null
}
