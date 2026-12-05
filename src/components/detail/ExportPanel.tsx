import { useEffect, useRef, useState } from 'react'
import { Check, Download, FileText, Film, Loader2, Subtitles } from 'lucide-react'
import { api, apiErrorMessage } from '../../api/client'
import type { ExportStatus, MemoryEvent } from '../../types'
import { buildMarkdown, buildSrt, downloadText, listExportFiles, type ExportFile } from '../../lib/exportMemory'

interface MockProps {
  event: MemoryEvent
  onDone: (msg: string) => void
}

interface Props extends MockProps {
  mock: boolean
  liveSessionId: string | null
  exportAllowed: boolean
}

const STEPS = ['切片裁剪', '字幕对齐', '打包 MP4 + SRT + MD']
const STEP_MS = 520
const EXPORT_POLL_MS = 1000

const ICON = { mp4: Film, srt: Subtitles, md: FileText } as const

export function ExportPanel({ event, onDone, mock, liveSessionId, exportAllowed }: Props) {
  if (mock) return <MockExportPanel key={event.event_id} event={event} onDone={onDone} />
  if (!liveSessionId || !exportAllowed) {
    return (
      <button type="button" disabled className="btn w-full py-2 disabled:opacity-70">
        <Film size={14} strokeWidth={1.8} />
        {liveSessionId ? '会话处理完成后可导出' : '选择会话后可导出'}
      </button>
    )
  }
  return <LiveExportPanel key={liveSessionId} sessionId={liveSessionId} onDone={onDone} />
}

function LiveExportPanel({ sessionId, onDone }: { sessionId: string; onDone: (msg: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ExportStatus | null>(null)
  const [error, setError] = useState('')
  const operation = useRef<{ timer?: number } | null>(null)

  useEffect(() => () => {
    if (operation.current?.timer !== undefined) window.clearTimeout(operation.current.timer)
    operation.current = null
  }, [])

  const run = () => {
    if (operation.current) return
    const pending: { timer?: number } = {}
    operation.current = pending
    setResult(null)
    setError('')
    setBusy(true)

    const fail = (message: string) => {
      if (operation.current !== pending) return
      operation.current = null
      setBusy(false)
      setError(message)
    }

    const requestFailed = (reason: unknown) => fail(apiErrorMessage(reason))

    const update = (status: ExportStatus) => {
      if (operation.current !== pending) return
      if (status.state === 'exporting') {
        pending.timer = window.setTimeout(() => {
          void api.exportStatus(sessionId).then(update, requestFailed)
        }, EXPORT_POLL_MS)
        return
      }
      if (status.state !== 'ready' || !status.download_url) {
        fail(status.error || '记忆包未就绪，请重新导出。')
        return
      }
      operation.current = null
      setBusy(false)
      setResult(status)
      onDone('会话记忆包已生成，可以下载 ZIP。')
    }

    void api.startExport(sessionId).then(update, requestFailed)
  }

  return (
    <div className="space-y-2" aria-busy={busy}>
      {result?.download_url ? (
        <a href={result.download_url} download className="btn btn-primary w-full py-2">
          <Download size={14} strokeWidth={1.8} />
          下载会话记忆包（ZIP）
        </a>
      ) : (
        <button type="button" onClick={run} disabled={busy} className="btn w-full py-2 disabled:opacity-70">
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Film size={14} strokeWidth={1.8} />}
          {busy ? '正在打包会话记忆…' : '导出会话记忆包（ZIP）'}
        </button>
      )}
      {result && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-label2">
          <span>{result.events ?? 0} 条记忆 · {result.clips ?? 0} 段视频</span>
          <button type="button" onClick={run} className="text-accent hover:underline">重新获取</button>
          {result.warning && <span className="basis-full">部分视频切片未能生成，其他内容仍可下载。</span>}
        </div>
      )}
      {error && <p role="alert" className="break-words text-[11px] text-coral">{error}</p>}
    </div>
  )
}

// 导出记忆包：三步动画 → 生成文件预览卡 → 真实下载 Markdown 回顾文件
function MockExportPanel({ event, onDone }: MockProps) {
  const [step, setStep] = useState(-1)
  const [files, setFiles] = useState<ExportFile[] | null>(null)
  const timers = useRef<number[]>([])
  const busy = step >= 0 && step < STEPS.length

  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), [])

  const run = () => {
    if (busy) return
    setFiles(null)
    setStep(0)
    timers.current = STEPS.map((_, i) =>
      window.setTimeout(() => {
        if (i < STEPS.length - 1) return setStep(i + 1)
        timers.current = []
        setStep(STEPS.length)
        const list = listExportFiles(event)
        setFiles(list)
        const md = list.find((f) => f.kind === 'md')
        if (md) downloadText(md.name, buildMarkdown(event))
        onDone(`记忆包已导出，Markdown 回顾已保存：${md?.name ?? ''}`)
      }, (i + 1) * STEP_MS),
    )
  }

  const saveSrt = (f: ExportFile) => downloadText(f.name, buildSrt(event), 'application/x-subrip;charset=utf-8')

  return (
    <div className="space-y-2">
      <button onClick={run} disabled={busy} className="btn w-full py-2 disabled:opacity-70">
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Film size={14} strokeWidth={1.8} />}
        {busy ? `${STEPS[Math.min(step, STEPS.length - 1)]}中…` : '导出记忆包（MP4 + SRT + MD）'}
      </button>
      {busy && (
        <div className="h-[4px] overflow-hidden rounded-full bg-track">
          <div className="h-full rounded-full bg-accent transition-all duration-500" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
      )}
      {files && (
        <div className="animate-fadeUp grid grid-cols-3 gap-1.5">
          {files.map((f) => {
            const Icon = ICON[f.kind]
            return (
              <button
                key={f.name}
                onClick={() => f.kind === 'srt' && saveSrt(f)}
                title={f.kind === 'srt' ? '点击下载字幕文件' : f.note}
                className="rounded-[12px] bg-fill p-2 text-left transition-colors hover:bg-fillstrong"
              >
                <div className="flex items-center justify-between">
                  <Icon size={14} strokeWidth={1.8} className="text-label2" />
                  <Check size={12} className="text-emeraldx" />
                </div>
                <div className="mt-1 truncate text-[10.5px] text-label">{f.name}</div>
                <div className="text-[10.5px] text-label2">{f.size} · {f.note}</div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
