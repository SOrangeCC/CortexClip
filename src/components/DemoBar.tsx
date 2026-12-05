import { Sparkles } from 'lucide-react'

interface Props {
  onTrigger: () => void
  onJumpOom: () => void
  onOpenGraph: () => void
}

// 路演辅助条：一键触发主动联想，方便现场演示既视感唤醒
export function DemoBar({ onTrigger, onJumpOom, onOpenGraph }: Props) {
  return (
    <div className="flex items-center gap-2 px-1">
      <span className="label-dim">路演演示</span>
      <button onClick={onJumpOom} className="chip hover:bg-white/15">定位 10:24 再次报错</button>
      <button onClick={onTrigger} className="chip hover:bg-white/15">
        <Sparkles size={11} strokeWidth={1.8} />
        触发主动联想
      </button>
      <button onClick={onOpenGraph} className="chip hover:bg-white/15">查看联想星图</button>
    </div>
  )
}
