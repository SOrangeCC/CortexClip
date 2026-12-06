/*! From Uiverse.io by Nawsome - https://uiverse.io/Nawsome/spicy-wolverine-85
 * MIT License, Copyright (c) Nawsome */
import './memory-loader.css'

export function MemoryLoader({ children }: { children: string }) {
  return (
    <div className="cc-memory-loader" role="status">
      <span className="cc-memory-loader-frame" aria-hidden="true">
        <span className="cc-memory-loader-stage">
          {[1, 2, 3, 4, 5].map(bar => <i key={bar} className="cc-memory-loader-bar" />)}
          <i className="cc-memory-loader-ball" />
        </span>
      </span>
      <span>{children}</span>
    </div>
  )
}
