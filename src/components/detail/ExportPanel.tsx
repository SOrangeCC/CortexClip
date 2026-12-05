import { useEffect, useRef, useState } from 'react'
import { Check, Download, FileText, Film, Loader2, Subtitles } from 'lucide-react'
import type { ExportStatus, MemoryEvent } from '../../types'
import { api, errorText } from '../../api/client'
import { buildMarkdown, buildSrt, downloadText, listExportFiles, type ExportFile } from '../../lib/exportMemory'

interface Props {
  mock: boolean
  event: MemoryEvent
  onDone: (msg: string) => void
}

const STEPS = ['切片裁剪', '字幕对齐', '打包 MP4 + SRT + MD']
const STEP_MS = 520

const ICON = { mp4: Film, srt: Subtitles, md: FileText } as const

// 导出记忆包：三步动画 → 生成文件预览卡 → 真实下载 Markdown 回顾文件
export function ExportPanel({ mock, event, onDone }: Props) {
  const [step, setStep] = useState(-1)
  const [files, setFiles] = useState<ExportFile[] | null>(null)
  const busy = step >= 0 && step < STEPS.length

  // Live：导出整个会话的记忆包（ZIP），由后端后台任务生成，这里轮询状态
  const [job, setJob] = useState<ExportStatus | null>(null)
  const [error, setError] = useState('')
  const exporting = job?.state === 'exporting'
  const doneRef = useRef(onDone)
  doneRef.current = onDone

  const finishLive = (st: ExportStatus) => {
    setJob(st)
    if (st.state === 'ready') doneRef.current(`记忆包已生成：${st.events ?? 0} 条记忆，${st.clips ?? 0} 个视频片段`)
    if (st.state === 'failed') setError(st.error ?? '后端导出失败')
  }

  useEffect(() => {
    if (!exporting) return
    let cancelled = false
    const id = window.setInterval(() => {
      api
        .exportStatus()
        .then((st) => {
          if (!cancelled && st.state !== 'exporting') finishLive(st)
        })
        .catch((e) => {
          if (cancelled) return
          setJob(null)
          setError(errorText(e))
        })
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [exporting])

  const runLive = async () => {
    if (exporting) return
    setError('')
    setJob(null)
    try {
      finishLive(await api.exportStart())
    } catch (e) {
      setError(errorText(e))
    }
  }

  const run = () => {
    if (busy) return
    setFiles(null)
    setStep(0)
    STEPS.forEach((_, i) =>
      window.setTimeout(() => {
        if (i < STEPS.length - 1) return setStep(i + 1)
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

  if (!mock) {
    return (
      <div className="space-y-2">
        <button type="button" onClick={() => void runLive()} disabled={exporting} className="btn w-full py-2 disabled:opacity-70">
          {exporting ? <Loader2 size={14} className="animate-spin" /> : <Film size={14} strokeWidth={1.8} />}
          {exporting ? '后端正在打包记忆包…' : '导出本次会话记忆包（ZIP）'}
        </button>
        {error && <p className="text-[12px] leading-snug text-coral">{error}</p>}
        {job?.state === 'ready' && (
          <div className="animate-fadeUp space-y-1.5 rounded-[12px] bg-fill p-2.5">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-label">
              <Check size={13} className="text-emeraldx" />
              已生成：{job.events ?? 0} 条记忆 · {job.clips ?? 0} 个片段
            </div>
            {job.warning && <p className="text-[11px] leading-snug text-label2">{job.warning}</p>}
            {job.path && <p className="break-all text-[10.5px] leading-snug text-label2">保存位置（后端所在电脑）：{job.path}</p>}
            {job.download_url && (
              <a href={job.download_url} download className="btn btn-primary w-full">
                <Download size={13} strokeWidth={1.8} />
                下载 ZIP
              </a>
            )}
          </div>
        )}
      </div>
    )
  }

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
