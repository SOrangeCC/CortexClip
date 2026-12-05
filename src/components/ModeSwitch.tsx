import { Cloud, Server } from 'lucide-react'

interface Props {
  mock: boolean
  onChange: (mock: boolean) => void
}

// Mock / Live 后端切换：Live 请求 http://127.0.0.1:8000，失败时自动回退 Mock
export function ModeSwitch({ mock, onChange }: Props) {
  const tab = (active: boolean) =>
    `flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
      active ? 'bg-cyanx/20 text-cyanx' : 'text-slate-400 hover:text-slate-200'
    }`
  return (
    <div className="flex items-center rounded-full border border-white/10 bg-black/30 p-0.5" title="Live 模式请求 http://127.0.0.1:8000">
      <button aria-pressed={mock} onClick={() => onChange(true)} className={tab(mock)}>
        <Cloud size={11} />
        Mock
      </button>
      <button aria-pressed={!mock} onClick={() => onChange(false)} className={tab(!mock)}>
        <Server size={11} />
        Live
      </button>
    </div>
  )
}
