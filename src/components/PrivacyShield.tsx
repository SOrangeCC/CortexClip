import { useEffect, useRef, useState } from 'react'
import { Banknote, ChevronDown, KeyRound, MessageCircle, ShieldCheck, Trash2, type LucideIcon } from 'lucide-react'
import { BLACKLIST_APPS, type BlacklistApp } from '../state/useEvents'

interface Props {
  live: boolean
  blacklist: Record<BlacklistApp, boolean>
  onToggle: (app: BlacklistApp) => void
  onForget: () => void
}

const ICON: Record<BlacklistApp, LucideIcon> = { 微信: MessageCircle, 密码管理器: KeyRound, 银行网页: Banknote }

// 隐私盾：采集黑名单开关 + 一键物理删除最近 5 分钟的记忆
export function PrivacyShield({ live, blacklist, onToggle, onForget }: Props) {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const active = BLACKLIST_APPS.filter((a) => blacklist[a]).length

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setOpen(false)
        setConfirm(false)
      }
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="btn">
        <ShieldCheck size={14} strokeWidth={1.8} />
        隐私盾
        <span className="rounded-full bg-fillstrong px-1.5 text-[11px] tabular-nums">{active}</span>
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="cc-privacy-menu animate-fadeUp absolute right-0 top-full z-50 mt-2 w-[296px] rounded-[18px] bg-pop p-3.5 shadow-[0_10px_32px_rgba(0,0,0,.22),0_0_0_0.5px_var(--sep)]">
          <div className="label-dim mb-2">采集黑名单（命中即不录制）</div>
          <div className="space-y-0.5">
            {BLACKLIST_APPS.map((a) => {
              const Icon = ICON[a]
              return (
                <button key={a} type="button" role="switch" aria-checked={blacklist[a]} onClick={() => onToggle(a)} className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 hover:bg-fill">
                  <span className="flex items-center gap-2 text-[12.5px] text-label">
                    <Icon size={14} strokeWidth={1.8} className="text-label2" />
                    {a}
                  </span>
                  <span className={`relative h-[24px] w-[40px] rounded-full transition-colors ${blacklist[a] ? 'bg-emeraldx' : 'bg-track'}`}>
                    <i className={`absolute top-[2px] h-[20px] w-[20px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,.3)] transition-all ${blacklist[a] ? 'left-[18px]' : 'left-[2px]'}`} />
                  </span>
                </button>
              )
            })}
          </div>
          <div className="my-2.5 border-t-[0.5px] border-sep" />
          {confirm ? (
            <div className="space-y-2">
              <p className="text-[12px] leading-snug text-coral">将物理删除时间轴最近的 2 条记忆，且无法恢复。确认继续？</p>
              <div className="flex gap-2">
                <button onClick={() => setConfirm(false)} className="btn flex-1">取消</button>
                <button
                  onClick={() => {
                    onForget()
                    setConfirm(false)
                    setOpen(false)
                  }}
                  className="btn btn-danger flex-1"
                >
                  确认删除
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirm(true)} className="btn btn-tint-red w-full">
              <Trash2 size={13} strokeWidth={1.8} />
              一键遗忘最近 5 分钟
            </button>
          )}
          <p className="mt-2 text-[10px] leading-snug text-label2">
            {live ? '黑名单开关目前只在界面生效，后端的排除参数尚未接入。「一键遗忘」由后端执行。' : '所有数据仅保存在本机，隐私盾规则实时生效。'}
          </p>
        </div>
      )}
    </div>
  )
}
