import { ArrowUp, Search } from 'lucide-react'

interface Props {
  value: string
  onChange: (value: string) => void
  busy: boolean
}

// 搜索框：iOS 搜索栏样式（灰色填充胶囊，左侧放大镜，右侧圆形发送钮）
export function RecallInput({ value, onChange, busy }: Props) {
  return (
    <div className="relative min-w-0 flex-1">
      <Search size={14} strokeWidth={2} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-label2" />
      <input
        type="text"
        aria-label="检索情景记忆"
        placeholder="描述想找回的画面或对话…"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-full bg-fill pl-8 pr-10 text-[13px] text-label outline-none placeholder:text-label3 focus-visible:ring-2 focus-visible:ring-accent/70"
      />
      <button
        type="submit"
        aria-label="发送查询"
        title="发送查询"
        disabled={busy || !value.trim()}
        className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-accent text-white transition-opacity disabled:opacity-30"
      >
        <ArrowUp size={15} strokeWidth={2.4} />
      </button>
    </div>
  )
}
