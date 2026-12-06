import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  Banknote,
  ChevronDown,
  KeyRound,
  Loader2,
  MessageCircle,
  MessageSquare,
  Plus,
  ShieldCheck,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import { SettingSwitch } from './SettingSwitch'
import { api, apiErrorMessage, type PrivacyModeStatus, type PrivacyShieldStatus } from '../api/client'
import { BLACKLIST_APPS, type BlacklistApp } from '../state/useEvents'

interface Props {
  blacklist: Record<BlacklistApp, boolean>
  onToggle: (app: BlacklistApp) => void
  customApps: string[]
  onAddCustomApp: (app: string) => void | Promise<void>
  onRemoveCustomApp: (app: string) => void | Promise<void>
  onSyncShield: (shield: PrivacyShieldStatus) => void
  onEnableAllBlacklist: () => void
  onForget: () => void
  mock: boolean
  liveSessionId: string | null
  recording: boolean
  forgetBusy: boolean
  liveLoading: boolean
}

const ICON: Record<BlacklistApp, LucideIcon> = {
  微信: MessageCircle,
  QQ: MessageSquare,
  密码管理器: KeyRound,
  银行网页: Banknote,
}

function GlobalPrivacyShieldSetting({
  mock,
  recording,
  onSyncShield,
  onEnableAllBlacklist,
}: {
  mock: boolean
  recording: boolean
  onSyncShield: (shield: PrivacyShieldStatus) => void
  onEnableAllBlacklist: () => void
}) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [privacyMode, setPrivacyMode] = useState<PrivacyModeStatus | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const description = useId()
  const request = useRef(0)

  const sync = useCallback(async (next?: boolean) => {
    const version = ++request.current
    setBusy(true)
    setError('')
    try {
      if (mock) {
        const state = next === undefined
          ? await api.getGlobalPrivacyShield(true)
          : await api.setGlobalPrivacyShield(next, true)
        if (version === request.current) {
          setEnabled(state.enabled)
          setPrivacyMode(null)
          if (next === true) onEnableAllBlacklist()
        }
        return
      }
      if (next === undefined) {
        try {
          const pm = await api.getPrivacyMode()
          if (version === request.current) {
            setPrivacyMode(pm)
            setEnabled(pm.enabled)
            onSyncShield(pm.privacy_shield)
          }
          return
        } catch {
          const state = await api.getGlobalPrivacyShield(false)
          if (version === request.current) {
            setEnabled(state.enabled)
            setPrivacyMode(null)
          }
          return
        }
      }
      const pm = await api.setPrivacyMode(next)
      if (version === request.current) {
        setPrivacyMode(pm)
        setEnabled(pm.enabled)
        onSyncShield(pm.privacy_shield)
        if (next) onEnableAllBlacklist()
      }
    } catch (err) {
      if (version === request.current) {
        setEnabled(null)
        setError(mock ? '无法访问浏览器中的演示设置' : apiErrorMessage(err))
      }
    } finally {
      if (version === request.current) setBusy(false)
    }
  }, [mock, onEnableAllBlacklist, onSyncShield])

  useEffect(() => {
    void sync()
    return () => { request.current++ }
  }, [sync])

  useEffect(() => {
    if (mock || !enabled || privacyMode?.server_status !== 'starting') return
    let cancelled = false
    const timer = window.setInterval(() => {
      void api.getPrivacyMode().then((pm) => {
        if (!cancelled) {
          setPrivacyMode(pm)
          setEnabled(pm.enabled)
        }
      }).catch(() => {})
    }, 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [mock, enabled, privacyMode?.server_status])

  const statusText = (() => {
    if (error) return null
    if (enabled === null) return '正在读取隐私模式状态…'
    if (mock) {
      return enabled
        ? '已模拟全局隐私模式：切换至本地 Gemma 4 12B，云端请求阻断且默认启用全部 4 项隐私盾规则。'
        : '开启后将模拟切换到本地 Gemma 4 12B 全链路接管，并自动开启全部隐私盾。'
    }
    if (!enabled) {
      return '开启后将切换至本地 Gemma 4 12B 接管全部 VLM / ASR / 召回，阻断云端 API，并默认开启所有隐私盾规则。'
    }
    if (privacyMode?.error) {
      return `已阻断云端，本地模型异常：${privacyMode.error}`
    }
    if (privacyMode?.server_status === 'starting') {
      return '已阻断云端 API，正在拉起本地 Gemma 4 12B（llama-server）…'
    }
    if (privacyMode?.server_status === 'ready') {
      return `已全面接管：本地 ${privacyMode.model_alias || 'gemma-4-12b-local'} 就绪（云端已阻断，视觉与召回纯本地运行）。`
    }
    return '已启用全局隐私模式：云端 API 已阻断，等待本地 Gemma 4 12B 服务。'
  })()

  return <>
    <SettingSwitch
      label="全局隐私模式（Gemma 4 12B 本地）"
      icon={ShieldCheck}
      checked={enabled === true}
      disabled={busy || enabled === null || recording}
      onChange={(nextVal) => void sync(nextVal)}
      describedBy={description}
    />
    {statusText && (
      <p id={description} className="mt-1 flex items-center gap-1.5 text-[11px] leading-snug text-label2">
        {privacyMode?.server_status === 'starting' && enabled && <Loader2 size={11} className="shrink-0 animate-spin" />}
        <span>{statusText}</span>
      </p>
    )}
    {error && <div role="alert" className="mt-1 text-[12px] text-coral">
      {error} <button type="button" className="underline" onClick={() => void sync()}>重新读取</button>
    </div>}
  </>
}

export function PrivacyShield({
  blacklist,
  onToggle,
  customApps,
  onAddCustomApp,
  onRemoveCustomApp,
  onSyncShield,
  onEnableAllBlacklist,
  onForget,
  mock,
  liveSessionId,
  recording,
  forgetBusy,
  liveLoading,
}: Props) {
  const [open, setOpen] = useState(false)
  const [customInput, setCustomInput] = useState('')
  const [target, setTarget] = useState<{ mock: boolean; sessionId: string | null } | null>(null)
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const forget = useRef<HTMLButtonElement>(null)
  const active = BLACKLIST_APPS.filter((a) => blacklist[a]).length + customApps.length
  const forgetBlocked = forgetBusy || recording || (!mock && (liveLoading || !liveSessionId))
  const confirming = target !== null && target.mock === mock && target.sessionId === liveSessionId

  const submitCustomApp = () => {
    const clean = customInput.trim()
    if (!clean || recording) return
    void onAddCustomApp(clean)
    setCustomInput('')
  }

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
        <div id={id} role="region" aria-label="隐私盾设置" className="cc-privacy-menu animate-fadeUp absolute right-0 top-full z-50 mt-2 w-[320px] max-h-[calc(100vh-88px)] overflow-y-auto scroll-thin rounded-[18px] bg-pop p-3.5 shadow-[0_10px_32px_rgba(0,0,0,.22),0_0_0_0.5px_var(--sep)]">
          <GlobalPrivacyShieldSetting
            key={mock ? 'mock' : 'live'}
            mock={mock}
            recording={recording}
            onSyncShield={onSyncShield}
            onEnableAllBlacklist={onEnableAllBlacklist}
          />
          <div className="my-2.5 border-t-[0.5px] border-sep" />
          <div className="label-dim mb-1.5">{mock ? '演示排除设置' : '前台窗口排除设置'}</div>
          <div className="space-y-0.5">
            {BLACKLIST_APPS.map(app => (
              <SettingSwitch key={app} label={app} icon={ICON[app]} checked={blacklist[app]}
                disabled={recording} onChange={() => onToggle(app)} />
            ))}
          </div>
          <div className="my-2.5 border-t-[0.5px] border-sep" />
          <div className="label-dim mb-1.5">自定义不分析软件</div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={customInput}
              disabled={recording}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  submitCustomApp()
                }
              }}
              placeholder="添加不分析软件，如 飞书 / Telegram.exe"
              className="min-w-0 flex-1 rounded-[10px] border border-sep bg-fill px-2.5 py-1.5 text-[12px] text-label placeholder:text-label3 focus:outline-none focus:ring-1 focus:ring-indigo"
            />
            <button
              type="button"
              disabled={recording || !customInput.trim()}
              onClick={submitCustomApp}
              aria-label="添加自定义软件"
              className="btn shrink-0 px-2.5 py-1.5 text-[12px] disabled:opacity-50"
            >
              <Plus size={13} />
              添加
            </button>
          </div>
          {customApps.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {customApps.map((app) => (
                <span
                  key={app}
                  className="inline-flex items-center gap-1 rounded-full bg-fillstrong px-2.5 py-0.5 text-[11.5px] text-label"
                >
                  <span className="max-w-[180px] truncate">{app}</span>
                  <button
                    type="button"
                    disabled={recording}
                    aria-label={`移除 ${app}`}
                    onClick={() => void onRemoveCustomApp(app)}
                    className="rounded-full p-0.5 text-label2 hover:text-coral disabled:opacity-40"
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {!mock && (
            <p className="mt-2 text-[11px] leading-snug text-label2">
              下次录制按常见进程名或前台窗口标题匹配（含自定义规则）。启用任一规则后，整段录制关闭音频。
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
