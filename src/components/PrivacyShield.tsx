import { useEffect, useRef, useState } from 'react'
import { Banknote, ChevronDown, KeyRound, MessageCircle, ShieldCheck, Trash2, type LucideIcon } from 'lucide-react'
import { BLACKLIST_APPS, type BlacklistApp } from '../state/useEvents'

interface Props {
  blacklist: Record<BlacklistApp, boolean>
  onToggle: (app: BlacklistApp) => void
  onForget: () => void
}

const ICON: Record<BlacklistApp, LucideIcon> = { 微信: MessageCircle, 密码管理器: KeyRound, 银行网页: Banknote }

// 隐私盾：采集黑名单开关 + 一键物理删除最近 5 分钟的记忆
export function PrivacyShield({ blacklist, onToggle, onForget }: Props) {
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
      <button onClick={() => setOpen((o) => !o)} className="btn">
        <ShieldCheck size={14} strokeWidth={1.8} />
        隐私盾
        <span className="rounded-full bg-white/15 px-1.5 font-mono text-[10px]">{active}</span>
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="glass-strong animate-fadeUp absolute right-0 top-full z-50 mt-2 w-[288px] rounded-2xl p-3">
          <div className="label-dim mb-2">采集黑名单（命中即不录制）</div>
          <div className="space-y-0.5">
            {BLACKLIST_APPS.map((a) => {
              const Icon = ICON[a]
              return (
                <button key={a} onClick={() => onToggle(a)} className="flex w-full items-center justify-between rounded-xl px-2 py-1.5 hover:bg-white/[0.07]">
                  <span className="flex items-center gap-2 text-[12.5px] text-slate-100">
                    <Icon size={14} strokeWidth={1.8} className="text-slate-400" />
                    {a}
                  </span>
                  <span className={`relative h-[22px] w-[38px] rounded-full transition-colors ${blacklist[a] ? 'bg-emeraldx' : 'bg-white/20'}`}>
                    <i className={`absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,.4)] transition-all ${blacklist[a] ? 'left-[18px]' : 'left-[2px]'}`} />
                  </span>
                </button>
              )
            })}
          </div>
          <div className="my-2.5 border-t-[0.5px] border-white/15" />
          {confirm ? (
            <div className="space-y-2">
              <p className="text-[11.5px] leading-snug text-rose-300">将物理删除时间轴最近的 2 条记忆，且无法恢复。确认继续？</p>
              <div className="flex gap-2">
                <button onClick={() => setConfirm(false)} className="btn flex-1 justify-center">取消</button>
                <button
                  onClick={() => {
                    onForget()
                    setConfirm(false)
                    setOpen(false)
                  }}
                  className="btn flex-1 justify-center !bg-coral/30 text-rose-100 hover:!bg-coral/45"
                >
                  确认删除
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirm(true)} className="btn w-full justify-center !bg-coral/20 text-rose-200 hover:!bg-coral/30">
              <Trash2 size={13} strokeWidth={1.8} />
              一键遗忘最近 5 分钟
            </button>
          )}
          <p className="mt-2 text-[10px] leading-snug text-slate-500">所有数据仅保存在本机，隐私盾规则实时生效。</p>
        </div>
      )}
    </div>
  )
}
