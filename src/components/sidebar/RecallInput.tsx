/*! From Uiverse.io by Lakshay-art - https://uiverse.io/Lakshay-art/curvy-earwig-22
 * MIT License, Copyright (c) Lakshay-art (Lakshay Gupta) */
import { useId } from 'react'
import { ArrowUpRight } from 'lucide-react'

interface Props {
  value: string
  onChange: (value: string) => void
  busy: boolean
}

export function RecallInput({ value, onChange, busy }: Props) {
  const id = 'cc-search-' + useId().replace(/:/g, '')
  return (
    <div className="cc-search">
      <span className="cc-search-grid" aria-hidden="true" />
      <span className="cc-search-glow" aria-hidden="true" />
      {[0, 1, 2].map(layer => <span className="cc-search-dark" key={layer} aria-hidden="true" />)}
      <span className="cc-search-white" aria-hidden="true" />
      <span className="cc-search-border" aria-hidden="true" />
      <div className="cc-search-main">
        <input type="text" className="cc-search-input" aria-label="检索情景记忆" placeholder="描述想找回的画面或对话…"
          autoComplete="off" value={value} onChange={e => onChange(e.target.value)} />
        {!value && <span className="cc-search-mask" aria-hidden="true" />}
        <span className="cc-search-pink" aria-hidden="true" />
        <span className="cc-search-action-border" aria-hidden="true" />
        <button type="submit" className="cc-search-action" aria-label="发送查询" title="发送查询" disabled={busy || !value.trim()}>
          <ArrowUpRight size={21} />
        </button>
        <svg aria-hidden="true" className="cc-search-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round">
          <defs>
            <linearGradient id={id} gradientTransform="rotate(50)"><stop stopColor="#f8e7f8" /><stop offset=".5" stopColor="#b6a9b7" /></linearGradient>
            <linearGradient id={id + '-handle'}><stop stopColor="#b6a9b7" /><stop offset=".5" stopColor="#837484" /></linearGradient>
          </defs>
          <circle cx="11" cy="11" r="8" stroke={`url(#${id})`} />
          <path d="m22 22-5.35-5.35" stroke={`url(#${id}-handle)`} />
        </svg>
      </div>
    </div>
  )
}
