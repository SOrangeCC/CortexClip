import { Sparkles } from 'lucide-react'

interface Props {
  onTrigger: () => void
  onJumpOom: () => void
  onOpenGraph: () => void
}

// 路演辅助条：一键触发主动联想，方便现场演示既视感唤醒
export function DemoBar({ onTrigger, onJumpOom, onOpenGraph }: Props) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-dashed border-white/15 bg-black/20 px-3 py-1.5">
      <span className="label-dim">路演演示条</span>
      <button onClick={onJumpOom} className="chip hover:border-coral/60 hover:text-coral">定位 10:24 再次报错</button>
      <button onClick={onTrigger} className="chip border-violetx/50 bg-violetx/15 text-violet-200 hover:bg-violetx/25">
        <Sparkles size={11} />
        触发主动联想
      </button>
      <button onClick={onOpenGraph} className="chip hover:border-cyanx/60 hover:text-cyanx">查看联想星图</button>
    </div>
  )
}
