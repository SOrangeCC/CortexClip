interface VoiceHandlers {
  onText: (text: string, isFinal: boolean) => void
  onEnd: () => void
  onError: (msg: string) => void
}

export interface VoiceSession {
  stop: () => void
}

type RecognitionCtor = new () => {
  lang: string
  interimResults: boolean
  continuous: boolean
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((ev: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

const getCtor = (): RecognitionCtor | null => {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: RecognitionCtor
    webkitSpeechRecognition?: RecognitionCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export const speechSupported = (): boolean => getCtor() !== null

export const DEMO_PHRASES = [
  '刚才红色报错前，我在看哪个网页？',
  '之前查的显存不足参数怎么改的？',
  '帮我找回刚才 B 站视频里提到的优化结论',
]

// 优先使用浏览器 Web Speech API（zh-CN）
export function startVoice(h: VoiceHandlers): VoiceSession {
  const Ctor = getCtor()
  if (!Ctor) return simulateVoice(h)
  const rec = new Ctor()
  rec.lang = 'zh-CN'
  rec.interimResults = true
  rec.continuous = false
  rec.onresult = (ev) => {
    let text = ''
    let final = false
    for (let i = 0; i < ev.results.length; i++) {
      text += ev.results[i][0].transcript
      final = ev.results[i].isFinal
    }
    h.onText(text, final)
  }
  rec.onerror = (ev) => {
    h.onError(ev.error === 'not-allowed' ? '麦克风权限被拒绝，已切换为演示语音输入' : `语音识别出错：${ev.error}`)
  }
  rec.onend = () => h.onEnd()
  try {
    rec.start()
  } catch {
    return simulateVoice(h)
  }
  return { stop: () => rec.stop() }
}

let phraseCursor = 0

// 降级方案：逐字"听写"一句演示语音，保证无麦克风/不支持时仍可完整演示
export function simulateVoice(h: VoiceHandlers): VoiceSession {
  const phrase = DEMO_PHRASES[phraseCursor++ % DEMO_PHRASES.length]
  let i = 0
  let stopped = false
  const timer = window.setInterval(() => {
    if (stopped) return
    i += 1
    h.onText(phrase.slice(0, i), i >= phrase.length)
    if (i >= phrase.length) {
      window.clearInterval(timer)
      h.onEnd()
    }
  }, 70)
  return {
    stop: () => {
      if (stopped) return
      stopped = true
      window.clearInterval(timer)
      h.onText(phrase, true)
      h.onEnd()
    },
  }
}
