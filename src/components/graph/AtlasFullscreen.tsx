import { useCallback, useEffect, useRef, useState } from 'react'

export function useAtlasFullscreen() {
  const panelRef = useRef<HTMLDivElement>(null)
  const open = useRef(false)
  const entryButton = useRef<HTMLButtonElement | null>(null)
  const [expanded, setExpanded] = useState(false)

  const close = useCallback(() => {
    open.current = false
    setExpanded(false)
    if (document.fullscreenElement && document.fullscreenElement === panelRef.current) {
      void document.exitFullscreen().catch(() => {})
    }
  }, [])

  const toggleFullscreen = useCallback(() => {
    const panel = panelRef.current
    if (!panel) return
    if (open.current) {
      close()
      return
    }
    entryButton.current = panel.querySelector<HTMLButtonElement>('.cc-sky-expand')
    open.current = true
    setExpanded(true)
    // The embedded terminal already fills the window. Its fixed layout also works
    // when a mobile browser or an embedding policy declines native fullscreen.
    if (document.fullscreenEnabled && typeof panel.requestFullscreen === 'function') {
      void panel.requestFullscreen().then(() => {
        if (!open.current && document.fullscreenElement === panel) {
          void document.exitFullscreen().catch(() => {})
        }
      }, () => {})
    }
  }, [close])

  useEffect(() => {
    const panel = panelRef.current
    function changed() {
      if (document.fullscreenElement !== panel) {
        open.current = false
        setExpanded(false)
      }
    }
    document.addEventListener('fullscreenchange', changed)
    return () => {
      open.current = false
      document.removeEventListener('fullscreenchange', changed)
    }
  }, [])

  useEffect(() => {
    const panel = panelRef.current
    if (!expanded || !panel) return
    const exitButton = Array.from(panel.querySelectorAll<HTMLButtonElement>('.cc-sky-expand'))
      .find(button => button.getClientRects().length > 0)
    const background: HTMLElement[] = []
    for (let el: HTMLElement = panel; el.parentElement && el !== document.body; el = el.parentElement) {
      for (const sibling of el.parentElement.children) {
        if (sibling !== el && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true
          background.push(sibling)
        }
      }
    }
    exitButton?.focus({ preventScroll: true })

    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    // Some browsers deliver an Escape close request to the enclosing terminal dialog.
    const hostDialog = window.frameElement?.closest('dialog')
    function cancel(e: Event) {
      e.preventDefault()
      close()
    }
    document.addEventListener('keydown', escape)
    hostDialog?.addEventListener('cancel', cancel)
    return () => {
      document.removeEventListener('keydown', escape)
      hostDialog?.removeEventListener('cancel', cancel)
      background.forEach(el => { el.inert = false })
      if (entryButton.current?.isConnected) entryButton.current.focus({ preventScroll: true })
    }
  }, [expanded, close])

  return { panelRef, expanded, toggleFullscreen }
}
