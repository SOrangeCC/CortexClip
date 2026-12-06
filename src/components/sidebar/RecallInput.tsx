/*! From Uiverse.io by Lakshay-art - https://uiverse.io/Lakshay-art/curvy-earwig-22
 * MIT License, Copyright (c) Lakshay-art (Lakshay Gupta) */
import { useId } from 'react'
import { ArrowUp } from 'lucide-react'
import './recall-input.css'

interface Props {
  value: string
  onChange: (value: string) => void
  busy: boolean
}

export function RecallInput({ value, onChange, busy }: Props) {
  const gradient = 'cc-recall-search-' + useId().replace(/:/g, '')
  return (
    <div className="cc-recall-search">
      <div aria-hidden="true" className="cc-search-grid" />
      <div aria-hidden="true" className="cc-search-layer cc-search-glow" />
      {[0, 1, 2].map(i => <div key={i} aria-hidden="true" className="cc-search-layer cc-search-shadow" />)}
      <div aria-hidden="true" className="cc-search-layer cc-search-white" />
      <div aria-hidden="true" className="cc-search-layer cc-search-border" />
      <div className="cc-search-field">
        <input type="text" name="memoryQuery" aria-label="检索情景记忆" placeholder="描述想找回的画面或对话…"
          autoComplete="off" value={value} onChange={e => onChange(e.target.value)} />
        <i aria-hidden="true" className="cc-search-end-mask" />
        <i aria-hidden="true" className="cc-search-pink-mask" />
        <svg className="cc-search-lens" width="24" height="24" viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <defs><linearGradient id={gradient} gradientTransform="rotate(50)"><stop stopColor="#f8e7f8" /><stop offset=".5" stopColor="#b6a9b7" /></linearGradient></defs>
          <circle cx="11" cy="11" r="8" stroke={`url(#${gradient})`} />
          <path d="M16.65 16.65 22 22" stroke="#998b9a" />
        </svg>
        <i aria-hidden="true" className="cc-search-submit-border" />
        <button type="submit" aria-label="发送查询" title="发送查询" disabled={busy || !value.trim()}>
          <ArrowUp size={21} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  )
}
