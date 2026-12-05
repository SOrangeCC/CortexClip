import { ArrowUpRight, Network, Sparkles } from 'lucide-react'
import { AtlasPattern } from './AtlasPattern'

interface Props {
  onTrigger: () => void
  onJumpOom: () => void
  onOpenGraph: () => void
}

// 路演辅助条：一键触发主动联想，方便现场演示既视感唤醒
export function DemoBar({ onTrigger, onJumpOom, onOpenGraph }: Props) {
  return (
    <section className="cc-case" aria-labelledby="case-title">
      <AtlasPattern />
      <div className="cc-case-copy">
        <h2 id="case-title">显存调试回顾</h2>
      </div>
      <div className="cc-case-actions">
        <button onClick={onJumpOom}>定位 10:24 再次报错<ArrowUpRight size={13} /></button>
        <button onClick={onTrigger}><Sparkles size={14} />触发主动联想</button>
        <button onClick={onOpenGraph}><Network size={14} />查看联想星图</button>
      </div>
    </section>
  )
}
