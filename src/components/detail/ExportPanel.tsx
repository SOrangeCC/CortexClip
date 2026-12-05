import { useState } from 'react'
import { Check, FileText, Film, Loader2, Subtitles } from 'lucide-react'
import type { MemoryEvent } from '../../types'
import { buildMarkdown, buildSrt, downloadText, listExportFiles, type ExportFile } from '../../lib/exportMemory'

interface Props {
  event: MemoryEvent
  onDone: (msg: string) => void
}

const STEPS = ['切片裁剪', '字幕对齐', '打包 MP4 + SRT + MD']
const STEP_MS = 520

const ICON = { mp4: Film, srt: Subtitles, md: FileText } as const

// 导出记忆包：三步动画 → 生成文件预览卡 → 真实下载 Markdown 回顾文件
export function ExportPanel({ event, onDone }: Props) {
  const [step, setStep] = useState(-1)
  const [files, setFiles] = useState<ExportFile[] | null>(null)
  const busy = step >= 0 && step < STEPS.length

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

  return (
    <div className="space-y-2">
      <button
        onClick={run}
        disabled={busy}
        className="btn w-full justify-center border-cyanx/40 bg-cyanx/10 text-cyanx hover:bg-cyanx/20 disabled:opacity-70"
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Film size={14} />}
        {busy ? `${STEPS[Math.min(step, STEPS.length - 1)]}中…` : '📦 导出记忆包（MP4 + SRT + MD）'}
      </button>
      {busy && (
        <div className="h-1 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-gradient-to-r from-cyanx to-violetx transition-all duration-500" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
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
                className="glass rounded-lg p-2 text-left transition-colors hover:border-cyanx/40"
              >
                <div className="flex items-center justify-between">
                  <Icon size={14} className="text-cyanx" />
                  <Check size={12} className="text-emeraldx" />
                </div>
                <div className="mt-1 truncate font-mono text-[9.5px] text-slate-300">{f.name}</div>
                <div className="text-[9.5px] text-slate-500">{f.size} · {f.note}</div>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
