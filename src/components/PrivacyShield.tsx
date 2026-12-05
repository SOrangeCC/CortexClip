import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ShieldCheck, Trash2 } from 'lucide-react'
import { BLACKLIST_APPS, type BlacklistApp } from '../state/useEvents'

interface Props {
  blacklist: Record<BlacklistApp, boolean>
  onToggle: (app: BlacklistApp) => void
  onForget: () => void
}

const ICON: Record<BlacklistApp, string> = { 微信: '💬', 密码管理器: '🔑', 银行网页: '🏦' }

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
      <button onClick={() => setOpen((o) => !o)} className="btn border-emeraldx/35 bg-emeraldx/10 text-emerald-300 hover:bg-emeraldx/20">
        <ShieldCheck size={14} />
        🛡️ 隐私盾
        <span className="rounded bg-emeraldx/25 px-1 font-mono text-[10px]">{active}</span>
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="glass-strong animate-fadeUp absolute right-0 top-full z-50 mt-2 w-[288px] rounded-xl p-3 shadow-2xl">
          <div className="label-dim mb-2">采集黑名单（命中即不录制）</div>
          <div className="space-y-1">
            {BLACKLIST_APPS.map((a) => (
              <button key={a} onClick={() => onToggle(a)} className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 hover:bg-white/5">
                <span className="text-[12.5px] text-slate-200">{ICON[a]} {a}</span>
                <span className={`relative h-5 w-9 rounded-full transition-colors ${blacklist[a] ? 'bg-emeraldx' : 'bg-white/15'}`}>
                  <i className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${blacklist[a] ? 'left-[18px]' : 'left-0.5'}`} />
                </span>
              </button>
            ))}
          </div>
          <div className="my-2.5 border-t border-white/10" />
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
                  className="btn flex-1 justify-center border-coral/60 bg-coral/25 text-rose-200 hover:bg-coral/40"
                >
                  确认删除
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => setConfirm(true)} className="btn w-full justify-center border-coral/50 bg-coral/15 text-rose-300 hover:bg-coral/25">
              <Trash2 size={13} />
              一键遗忘最近 5 分钟
            </button>
          )}
          <p className="mt-2 text-[10px] leading-snug text-slate-500">所有数据仅保存在本机，隐私盾规则实时生效。</p>
        </div>
      )}
    </div>
  )
}
