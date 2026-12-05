import { Cloud, Server } from 'lucide-react'

interface Props {
  mock: boolean
  onChange: (mock: boolean) => void
}

// Mock / Live 后端切换：Live 请求 http://127.0.0.1:8000，失败时自动回退 Mock
export function ModeSwitch({ mock, onChange }: Props) {
  const tab = (active: boolean) =>
    `flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[12px] font-medium transition-all ${
      active ? 'bg-thumb text-label shadow-[0_1px_3px_rgba(0,0,0,.35),0_0_0_0.5px_rgba(0,0,0,.1)]' : 'text-label2 hover:text-label'
    }`
  return (
    <div className="flex items-center rounded-[9px] bg-fill p-[2px]" title="Live 模式请求 http://127.0.0.1:8000">
      <button type="button" aria-pressed={mock} onClick={() => onChange(true)} className={tab(mock)}>
        <Cloud size={11} />
        Mock
      </button>
      <button type="button" aria-pressed={!mock} onClick={() => onChange(false)} className={tab(!mock)}>
        <Server size={11} />
        Live
      </button>
    </div>
  )
}
