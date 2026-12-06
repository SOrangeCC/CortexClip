import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Banknote, ChevronDown, KeyRound, Loader2, MessageCircle, ShieldCheck, Trash2, type LucideIcon } from 'lucide-react'
import { SettingSwitch } from './SettingSwitch'
import { api, apiErrorMessage } from '../api/client'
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

function GlobalPrivacyShieldSetting({ mock }: { mock: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const description = useId()
  const request = useRef(0)

  const sync = useCallback(async (next?: boolean) => {
    const version = ++request.current
    setBusy(true)
    setError('')
    try {
      const state = next === undefined
        ? await api.getGlobalPrivacyShield(mock)
        : await api.setGlobalPrivacyShield(next, mock)
      if (version === request.current) setEnabled(state.enabled)
    } catch (err) {
      if (version === request.current) {
        setEnabled(null)
        setError(mock ? '无法访问浏览器中的演示设置' : apiErrorMessage(err))
      }
    } finally {
      if (version === request.current) setBusy(false)
    }
  }, [mock])

  useEffect(() => {
    void sync()
    return () => { request.current++ }
  }, [sync])

  return <>
    <SettingSwitch label="全局隐私盾" icon={ShieldCheck} checked={enabled === true}
      disabled={busy || enabled === null} onChange={sync} describedBy={description} />
    <p id={description} className="mt-1 text-[11px] leading-snug text-label2">
      仅保存开关状态，采集控制待接入。
    </p>
    {error && <div role="alert" className="mt-1 text-[12px] text-coral">
      {error} <button type="button" className="underline" onClick={() => void sync()}>重新读取</button>
    </div>}
  </>
}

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
    // Collapsing this inline menu on mousedown can move the clicked setting before mouseup.
    document.addEventListener('click', close)
    document.addEventListener('keydown', onKeyDown)
    hostDialog?.addEventListener('cancel', dismiss)
    return () => {
      document.removeEventListener('click', close)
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
          <GlobalPrivacyShieldSetting key={mock ? 'mock' : 'live'} mock={mock} />
          <div className="my-2.5 border-t-[0.5px] border-sep" />
          <div className="label-dim mb-2">{mock ? '演示排除设置' : '前台窗口排除设置'}</div>
          <div className="space-y-0.5">
            {BLACKLIST_APPS.map(app => (
              <SettingSwitch key={app} label={app} icon={ICON[app]} checked={blacklist[app]}
                disabled={recording} onChange={() => onToggle(app)} />
            ))}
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
