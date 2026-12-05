import { useEffect, useRef, useState } from 'react'
import { Mic } from 'lucide-react'
import { speechSupported, startVoice, type VoiceSession } from '../../lib/speech'

interface Props {
  disabled?: boolean
  onText: (text: string) => void
  onSubmit: (text: string) => void
  onNotice: (msg: string) => void
}

// 按住说话：优先浏览器 Web Speech API（zh-CN），不支持或无权限时降级为模拟语音输入
export function MicButton({ disabled, onText, onSubmit, onNotice }: Props) {
  const [active, setActive] = useState(false)
  const sessionRef = useRef<VoiceSession | null>(null)
  const textRef = useRef('')
  const submitted = useRef(false)

  useEffect(() => () => sessionRef.current?.stop(), [])

  const begin = () => {
    if (disabled || active) return
    textRef.current = ''
    submitted.current = false
    setActive(true)
    if (!speechSupported()) onNotice('当前浏览器不支持 Web Speech API，已启用模拟语音输入演示')
    sessionRef.current = startVoice({
      onText: (t) => {
        textRef.current = t
        onText(t)
      },
      onError: (m) => onNotice(m),
      onEnd: () => {
        setActive(false)
        if (!submitted.current && textRef.current.trim()) {
          submitted.current = true
          onSubmit(textRef.current)
        }
      },
    })
  }

  const end = () => {
    if (!active) return
    sessionRef.current?.stop()
  }

  return (
    <button
      type="button"
      onPointerDown={begin}
      onPointerUp={end}
      onPointerLeave={end}
      onContextMenu={(e) => e.preventDefault()}
      disabled={disabled}
      aria-label="按住说话"
      title="按住说话，松开发送"
      className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-all ${
        active ? 'border-emeraldx bg-emeraldx/25 text-emeraldx shadow-[0_0_18px_#10B981]' : 'border-white/15 bg-white/5 text-slate-300 hover:border-emeraldx/60 hover:text-emeraldx'
      } disabled:opacity-40`}
    >
      {active && <span className="pulse-ring absolute inset-0 rounded-full border border-emeraldx" />}
      <Mic size={16} />
    </button>
  )
}
