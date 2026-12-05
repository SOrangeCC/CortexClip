import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Banknote, ChevronDown, KeyRound, Loader2, MessageCircle, ShieldCheck, Trash2, type LucideIcon } from 'lucide-react'
import { BLACKLIST_APPS, type BlacklistApp } from '../state/useEvents'

interface Props {
  blacklist: Record<BlacklistApp, boolean>
  onToggle: (app: BlacklistApp) => void
  onForget: () => void
  mock: boolean
  liveSessionId: string | null
  recording: boolean
  forgetBusy: boolean
  liveLoading: boolean
}

const ICON: Record<BlacklistApp, LucideIcon> = { 微信: MessageCircle, 密码管理器: KeyRound, 银行网页: Banknote }

export function PrivacyShield({ blacklist, onToggle, onForget, mock, liveSessionId, recording, forgetBusy, liveLoading }: Props) {
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState<{ mock: boolean; sessionId: string | null } | null>(null)
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const forget = useRef<HTMLButtonElement>(null)
  const active = BLACKLIST_APPS.filter((a) => blacklist[a]).length
  const forgetBlocked = forgetBusy || recording || (!mock && (liveLoading || !liveSessionId))
  const confirming = target !== null && target.mock === mock && target.sessionId === liveSessionId

  const cancelConfirmation = useCallback(() => {
    setTarget(null)
    requestAnimationFrame(() => forget.current?.focus())
  }, [])

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setOpen(false)
        setTarget(null)
      }
    }
    const dismiss = (e: Event) => {
      if (e.defaultPrevented) return
      e.preventDefault()
      if (confirming) {
        cancelConfirmation()
      } else {
        setOpen(false)
        setTarget(null)
        trigger.current?.focus()
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss(e)
    }
    const hostDialog = window.frameElement?.closest('dialog')
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKeyDown)
    hostDialog?.addEventListener('cancel', dismiss)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKeyDown)
      hostDialog?.removeEventListener('cancel', dismiss)
    }
  }, [open, confirming, cancelConfirmation])

  useEffect(() => {
    if (confirming) cancel.current?.focus()
  }, [confirming])

  useEffect(() => {
    setTarget(null)
  }, [mock, liveSessionId])

  return (
    <div ref={box} className="relative">
      <button type="button" ref={trigger} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => {
        setOpen(!open)
        setTarget(null)
      }} className="btn">
        <ShieldCheck size={14} strokeWidth={1.8} />
        隐私盾
        <span className="rounded-full bg-fillstrong px-1.5 text-[11px] tabular-nums">{active}</span>
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div id={id} role="region" aria-label="隐私盾设置" className="cc-privacy-menu animate-fadeUp absolute right-0 top-full z-50 mt-2 w-[296px] rounded-[18px] bg-pop p-3.5 shadow-[0_10px_32px_rgba(0,0,0,.22),0_0_0_0.5px_var(--sep)]">
          <div className="label-dim mb-2">{mock ? '演示排除设置' : '前台窗口排除设置'}</div>
          <div className="space-y-0.5">
            {BLACKLIST_APPS.map((app) => {
              const Icon = ICON[app]
              return (
                <button key={app} type="button" role="switch" aria-checked={blacklist[app]} disabled={recording}
                  onClick={() => onToggle(app)} className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 hover:bg-fill disabled:opacity-60">
                  <span className="flex items-center gap-2 text-[12.5px] text-label">
                    <Icon size={14} strokeWidth={1.8} className="text-label2" />
                    {app}
                  </span>
                  <span aria-hidden="true" className={`relative h-[24px] w-[40px] rounded-full transition-colors ${blacklist[app] ? 'bg-emeraldx' : 'bg-track'}`}>
                    <i className={`absolute top-[2px] h-[20px] w-[20px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,.3)] transition-all ${blacklist[app] ? 'left-[18px]' : 'left-[2px]'}`} />
                  </span>
                </button>
              )
            })}
          </div>
          {!mock && (
            <p className="mt-2 text-[11px] leading-snug text-label2">
              下次录制按常见进程名或前台窗口标题匹配。启用任一规则后，整段录制关闭音频。
            </p>
          )}
          <div className="my-2.5 border-t-[0.5px] border-sep" />
          {confirming ? (
            <div className="space-y-2">
              <p id={`${id}-confirmation`} className="break-words text-[12px] leading-snug text-coral">
                {mock ? '从演示时间轴移除最近的 2 条记忆？' : `永久删除「${liveSessionId}」最近 5 分钟的记录和相关文件？`}
              </p>
              <div className="flex gap-2">
                <button type="button" ref={cancel} onClick={cancelConfirmation} className="btn flex-1 justify-center">取消</button>
                <button
                  type="button"
                  disabled={forgetBlocked}
                  aria-describedby={`${id}-confirmation`}
                  onClick={() => {
                    onForget()
                    setTarget(null)
                    trigger.current?.focus()
                  }}
                  className="btn btn-danger flex-1 justify-center disabled:opacity-60"
                >
                  确认删除
                </button>
              </div>
            </div>
          ) : (
            <>
              <button type="button" ref={forget} disabled={forgetBlocked} onClick={() => setTarget({ mock, sessionId: liveSessionId })} className="btn btn-tint-red w-full justify-center disabled:opacity-60">
                {forgetBusy ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                {forgetBusy ? '正在删除…' : mock ? '遗忘最近两条演示记忆' : '遗忘最近 5 分钟'}
              </button>
              {!forgetBusy && (recording || (!mock && (liveLoading || !liveSessionId))) && (
                <p className="mt-2 text-[11px] leading-snug text-label2">
                  {recording
                    ? (mock ? '停止演示录制后可删除。' : '录制与索引完成后可删除。')
                    : '会话加载成功后可删除。'}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
