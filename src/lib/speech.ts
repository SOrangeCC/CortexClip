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

// 优先使用浏览器 Web Speech API（zh-CN）
export function startVoice(h: VoiceHandlers): VoiceSession {
  const Ctor = getCtor()
  if (!Ctor) {
    h.onError('当前浏览器不支持语音识别，请输入文字。')
    h.onEnd()
    return { stop() {} }
  }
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
    h.onError(ev.error === 'not-allowed' ? '麦克风权限被拒绝，请输入文字。' : `语音识别出错：${ev.error}`)
  }
  rec.onend = () => h.onEnd()
  try {
    rec.start()
  } catch {
    h.onError('无法启动语音识别，请检查麦克风权限或输入文字。')
    h.onEnd()
    return { stop() {} }
  }
  return { stop: () => rec.stop() }
}
