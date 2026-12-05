/*! From Uiverse.io by Nawsome - https://uiverse.io/Nawsome/spicy-wolverine-85
 * MIT License, Copyright (c) Nawsome */
export function MemoryLoader({ children }: { children: string }) {
  return (
    <div className="cc-memory-loader" role="status">
      <span aria-hidden="true" className="cc-loader-plate">
        <span className="cc-loader-stairs">
          {[1, 2, 3, 4, 5].map(step => <i className="cc-loader-bar" key={step} />)}
          <i className="cc-loader-ball" />
        </span>
      </span>
      <span>{children}</span>
    </div>
  )
}
