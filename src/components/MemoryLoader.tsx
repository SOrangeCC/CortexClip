// 加载提示：系统活动指示器（12 刻度菊花）+ 文案
export function MemoryLoader({ children }: { children: string }) {
  return (
    <div className="cc-memory-loader flex items-center gap-2.5 text-[12.5px] text-label2" role="status">
      <svg className="cc-spinner" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <line
            key={i}
            x1="10" y1="2.4" x2="10" y2="5.6"
            stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
            opacity={0.18 + (i / 11) * 0.82}
            transform={`rotate(${i * 30} 10 10)`}
          />
        ))}
      </svg>
      <span>{children}</span>
    </div>
  )
}
