import { useEffect, useRef, useState } from 'react'
import { Download, Film, Loader2 } from 'lucide-react'
import { api, apiErrorMessage } from '../../api/client'
import type { ExportStatus } from '../../types'

interface Props {
  onDone: (msg: string) => void
  liveSessionId: string | null
  exportAllowed: boolean
}

const EXPORT_POLL_MS = 1000


export function ExportPanel({ onDone, liveSessionId, exportAllowed }: Props) {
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
