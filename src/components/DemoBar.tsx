import { ArrowUpRight, Network, Sparkles } from 'lucide-react'

interface Props {
  onTrigger: () => void
  onJumpOom: () => void
  onOpenGraph: () => void
}

// 路演辅助条：一键触发主动联想，方便现场演示既视感唤醒
export function DemoBar({ onTrigger, onJumpOom, onOpenGraph }: Props) {
  return (
    <section className="cc-case glass" aria-labelledby="case-title">
      <div className="cc-case-copy">
        <div className="label-dim">路演演示</div>
        <h2 id="case-title">显存调试回顾</h2>
      </div>
      <div className="cc-case-actions">
        <button type="button" onClick={onJumpOom} className="btn">
          定位 10:24 再次报错
          <ArrowUpRight size={13} strokeWidth={1.8} />
        </button>
        <button type="button" onClick={onTrigger} className="btn btn-primary">
          <Sparkles size={13} strokeWidth={1.8} />
          触发主动联想
        </button>
        <button type="button" onClick={onOpenGraph} className="btn">
          <Network size={13} strokeWidth={1.8} />
          查看联想星图
        </button>
      </div>
    </section>
  )
}
