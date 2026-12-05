import { Cloud, Server } from 'lucide-react'

interface Props {
  mock: boolean
  onChange: (mock: boolean) => void
}

// Mock / Live 后端切换：Live 请求 http://127.0.0.1:8000，失败时自动回退 Mock
export function ModeSwitch({ mock, onChange }: Props) {
  const tab = (active: boolean) =>
    `flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-all ${
      active ? 'bg-white/20 text-white shadow-[inset_0_1px_0_rgba(255,255,255,.3)]' : 'text-slate-400 hover:text-slate-200'
    }`
  return (
    <div className="flex items-center rounded-full border-[0.5px] border-white/15 bg-black/20 p-[3px]" title="Live 模式请求 http://127.0.0.1:8000">
      <button onClick={() => onChange(true)} className={tab(mock)}>
        <Cloud size={11} />
        Mock
      </button>
      <button onClick={() => onChange(false)} className={tab(!mock)}>
        <Server size={11} />
        Live
      </button>
    </div>
  )
}
