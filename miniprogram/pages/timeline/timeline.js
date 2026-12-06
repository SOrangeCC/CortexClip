const { loadConfig, saveConfig } = require('../../config/showcase')
const provider = require('../../services/provider')
const {
  APP_COLOR,
  APP_SHORT,
  COLORS,
  FORGET_STOPS,
  KIND_LABEL,
  applyForgetting,
  clamp,
  decayStepToForgetPos,
  eventColor,
  hoursAt,
  hoursLabel,
  shortTime,
  strengthLabel,
  timeToSec,
} = require('../../services/algorithms')

function getDpr() {
  try {
    if (typeof wx.getWindowInfo === 'function') {
      return wx.getWindowInfo().pixelRatio || 2
    }
    return wx.getSystemInfoSync().pixelRatio || 2
  } catch (err) {
    return 2
  }
}

function hwBadgeClass(mode) {
  if (mode === 'DEJA_VU') return 'hw-deja'
  if (mode === 'PRIVACY') return 'hw-privacy'
  if (mode === 'SLEEP') return 'hw-sleep'
  return 'hw-rec'
}

Page({
  data: {
    mode: 'demo',
    sessionId: 'demo-session-001',
    sessionIds: [],
    sessionIndex: 0,
    events: [],
    selectedId: 10,
    selectedSummary: null,
    sliderVal: 0,
    forgetLabel: '此刻',
    strengthLabel: strengthLabel(0),
    forgetStops: FORGET_STOPS,
    activeStopIndex: 0,
    hardware: { m: 'REC', s: 97, n: 12, sim: 0, msg: 'CORTEX DEMO', p: 94, decay_step: 0 },
    hwBadgeClass: 'hw-rec',
    loading: true,
    errorMsg: '',
  },

  onLoad() {
    this._rawEvents = []
    this._imageErrors = {}
    this._isDragging = false
    this._lastManualDragAt = 0
    this._lastDecayStep = null
    this._pollTimer = null
    this._canvas = null
    this._ctx = null
    this._canvasW = 0
    this._canvasH = 0
    this._dpr = getDpr()
    this._anchors = []
  },

  onShow() {
    const app = getApp()
    if (app && app.globalData && typeof app.globalData.forgetPos === 'number') {
      const pos = clamp(app.globalData.forgetPos, 0, 3)
      this.setData({
        sliderVal: Math.round(pos * 100),
        forgetLabel: hoursLabel(hoursAt(pos)),
        activeStopIndex: Math.round(pos),
      })
    }
    this.refreshAll()
    this.startPolling()
  },

  onHide() {
    this.stopPolling()
  },

  onUnload() {
    this.stopPolling()
  },

  onPullDownRefresh() {
    this.refreshAll().finally(() => {
      wx.stopPullDownRefresh()
    })
  },

  async refreshAll() {
    const cfg = loadConfig()
    if (cfg.mode !== this.data.mode || (cfg.mode === 'live' && cfg.sessionId !== this.data.sessionId)) {
      this._lastDecayStep = null
      this.setData({ sliderVal: 0, activeStopIndex: 0 })
    }
    this.setData({ mode: cfg.mode, loading: true, errorMsg: '' })

    try {
      const [sessRes, tlRes] = await Promise.all([
        provider.loadSessions().catch(() => ({ mode: cfg.mode, sessions: [] })),
        provider.loadTimeline(cfg.sessionId),
      ])

      const sessions = sessRes.sessions || []
      const sessionIds = sessions.map((s) => s.session_id)
      const sessionId = tlRes.sessionId || cfg.sessionId || sessionIds[0] || ''
      const idx = Math.max(0, sessionIds.indexOf(sessionId))

      this._rawEvents = tlRes.events || []
      this._imageErrors = {}

      let selectedId = this.data.selectedId
      if (!this._rawEvents.some((e) => e.event_id === selectedId) && this._rawEvents.length > 0) {
        selectedId = this._rawEvents[this._rawEvents.length - 1].event_id
      }

      const app = getApp()
      if (app && app.globalData) {
        app.globalData.selectedEventId = selectedId
      }

      this.setData({
        mode: tlRes.mode,
        sessionId,
        sessionIds,
        sessionIndex: idx,
        selectedId,
        loading: false,
      })

      this.recomputeDecayedEvents()
      await this.syncHardwareStatus()
    } catch (err) {
      this.setData({
        loading: false,
        errorMsg: err && err.message ? err.message : '加载失败，请检查网络或配置',
      })
    }
  },

  recomputeDecayedEvents() {
    const pos = clamp((Number(this.data.sliderVal) || 0) / 100, 0, 3)
    const hours = hoursAt(pos)
    const now = Date.now()
    const decayed = applyForgetting(this._rawEvents, hours, now)
    this._lastStrengthUpdate = now

    const formatted = decayed.map((e) => {
      const color = eventColor(e)
      const appColor = APP_COLOR[e.app] || COLORS.blue
      const strengthPct = Math.round(clamp(e.memory_strength, 0, 1) * 100)
      return {
        ...e,
        shortTime: shortTime(e.time),
        appColor,
        appShort: APP_SHORT[e.app] || String(e.app || 'APP').slice(0, 4).toUpperCase(),
        kindLabel: KIND_LABEL[e.kind] || e.kind || '记忆',
        topKeywords: (e.keywords || []).slice(0, 3),
        strengthPct,
        strengthColor: color,
        imageError: Boolean(this._imageErrors[e.event_id]),
      }
    })

    const selected = formatted.find((e) => e.event_id === this.data.selectedId) || formatted[0] || null
    const selectedSummary = selected
      ? {
          event_id: selected.event_id,
          time: selected.time,
          title: `${selected.app} · ${selected.kindLabel} · ${strengthLabel(hours)} ${selected.strengthPct}%`,
        }
      : null

    const app = getApp()
    if (app && app.globalData) {
      app.globalData.forgetPos = pos
    }

    this.setData(
      {
        events: formatted,
        selectedSummary,
        forgetLabel: hoursLabel(hours),
        strengthLabel: strengthLabel(hours),
      },
      () => {
        this.ensureAndDrawWave()
      },
    )
  },

  startPolling() {
    this.stopPolling()
    this._pollTimer = setInterval(() => {
      if (this.data.mode === 'live' && Date.now() - this._lastStrengthUpdate >= 60000) {
        this.recomputeDecayedEvents()
      }
      this.syncHardwareStatus()
    }, 2000)
  },

  stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer)
      this._pollTimer = null
    }
  },

  async syncHardwareStatus() {
    try {
      const hw = await provider.loadHardwareStatus(this.data.sessionId, this.data.selectedId)
      if (!hw) return

      const updateData = {
        hardware: hw,
        hwBadgeClass: hwBadgeClass(hw.m),
      }

      // Live 模式同步 ESP32 旋转编码器 decay_step，不打架手动拖拽
      if (this.data.mode === 'live' && typeof hw.decay_step === 'number') {
        const now = Date.now()
        const canSyncSlider = !this._isDragging && now - this._lastManualDragAt > 3000
        const stepChanged = this._lastDecayStep !== null && this._lastDecayStep !== hw.decay_step
        if (canSyncSlider && stepChanged) {
          this._lastDecayStep = hw.decay_step
          const pos = decayStepToForgetPos(hw.decay_step)
          const sliderVal = Math.round(pos * 100)
          if (Math.abs(sliderVal - this.data.sliderVal) > 1) {
            updateData.sliderVal = sliderVal
            updateData.activeStopIndex = Math.round(pos)
            this.setData(updateData, () => {
              this.recomputeDecayedEvents()
            })
            return
          }
        }
        this._lastDecayStep = hw.decay_step
      }

      this.setData(updateData)
    } catch (err) {
      // 轮询失败静默忽略，避免刷屏
    }
  },

  ensureAndDrawWave() {
    if (this._canvas && this._ctx && this._canvasW > 0) {
      this.drawWave()
      return
    }
    wx.createSelectorQuery()
      .in(this)
      .select('#waveCanvas')
      .fields({ node: true, size: true })
      .exec((res) => {
        const info = res && res[0]
        if (!info || !info.node || !info.width || !info.height) return
        const dpr = getDpr()
        const canvas = info.node
        canvas.width = Math.round(info.width * dpr)
        canvas.height = Math.round(info.height * dpr)
        this._canvas = canvas
        this._ctx = canvas.getContext('2d')
        this._canvasW = info.width
        this._canvasH = info.height
        this._dpr = dpr
        this.drawWave()
      })
  },

  drawWave() {
    const ctx = this._ctx
    const w = this._canvasW
    const h = this._canvasH
    if (!ctx || w <= 0 || h <= 0) return

    const dpr = this._dpr || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    const list = [...this.data.events].sort((a, b) => {
      if (a.recorded_at !== undefined && b.recorded_at !== undefined) return a.recorded_at - b.recorded_at
      if (a.recorded_at !== undefined) return 1
      if (b.recorded_at !== undefined) return -1
      return timeToSec(a.time) - timeToSec(b.time)
    })

    if (list.length === 0) {
      this._anchors = []
      return
    }

    const left = 46
    const right = Math.max(left + 32, w - 12)
    const start = left + 10
    const end = right - 10
    const span = Math.max(1, end - start)

    const firstCapture = list.find((e) => e.recorded_at !== undefined)?.recorded_at
    const lastSampleTime = list.reduce(
      (last, e) => (e.recorded_at === undefined ? Math.max(last, timeToSec(e.time)) : last),
      0,
    )
    const eventTime = (e) =>
      e.recorded_at !== undefined && firstCapture !== undefined
        ? (lastSampleTime ? lastSampleTime + 95 : 0) + (e.recorded_at - firstCapture) / 1000
        : timeToSec(e.time)

    const firstTime = eventTime(list[0])
    const timeRange = eventTime(list[list.length - 1]) - firstTime

    const axisY = Math.max(76, h - 22)
    const peakBase = axisY * 0.56
    const peakHeight = Math.max(18, peakBase - 16)
    const salienceY = axisY * 0.75
    const speechY = axisY * 0.96

    // 参考线与标签
    const tracks = [
      [peakBase, '强度'],
      [salienceY, '显著'],
      [speechY, '语音'],
    ]
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    tracks.forEach(([y, label]) => {
      ctx.beginPath()
      ctx.moveTo(left, y)
      ctx.lineTo(right, y)
      ctx.strokeStyle = 'rgba(60, 60, 67, 0.12)'
      ctx.lineWidth = 1
      ctx.stroke()

      ctx.fillStyle = 'rgba(60, 60, 67, 0.45)'
      ctx.fillText(label, left - 6, y)
    })

    const xs = list.map((e) =>
      timeRange > 0 ? start + ((eventTime(e) - firstTime) / timeRange) * span : (start + end) / 2,
    )
    const anchors = list.map((ev, i) => {
      const x = xs[i]
      const begin = i > 0 ? (xs[i - 1] + x) / 2 : left
      const finish = i + 1 < xs.length ? (x + xs[i + 1]) / 2 : right
      const y = peakBase - peakHeight * clamp(ev.memory_strength, 0, 1)
      return { event: ev, x, y, begin, finish }
    })
    this._anchors = anchors

    // 生成平滑山脊波形点
    const hills = []
    const flanks = [0, 0.24, 0.46, 0.7, 0.88, 1]
    const profile = [0, 0.045, 0.18, 0.33, 0.67, 1]
    anchors.forEach(({ x, y, begin, finish }) => {
      const amp = peakBase - y
      for (let j = hills.length ? 1 : 0; j < flanks.length; j++) {
        hills.push({ x: begin + flanks[j] * (x - begin), y: peakBase - amp * profile[j] })
      }
      for (let j = flanks.length - 2; j >= 0; j--) {
        hills.push({ x: finish - flanks[j] * (finish - x), y: peakBase - amp * profile[j] })
      }
    })

    // 渐变填充
    if (hills.length >= 2) {
      const grad = ctx.createLinearGradient(0, 12, 0, peakBase)
      grad.addColorStop(0, 'rgba(50, 173, 230, 0.32)')
      grad.addColorStop(1, 'rgba(50, 173, 230, 0.02)')

      ctx.beginPath()
      ctx.moveTo(hills[0].x, peakBase)
      ctx.lineTo(hills[0].x, hills[0].y)
      for (let i = 1; i < hills.length; i++) {
        const prev = hills[i - 1]
        const cur = hills[i]
        const mx = (prev.x + cur.x) / 2
        const my = (prev.y + cur.y) / 2
        ctx.quadraticCurveTo(prev.x, prev.y, mx, my)
      }
      const lastPt = hills[hills.length - 1]
      ctx.lineTo(lastPt.x, lastPt.y)
      ctx.lineTo(lastPt.x, peakBase)
      ctx.closePath()
      ctx.fillStyle = grad
      ctx.fill()

      // 波形描边
      ctx.beginPath()
      ctx.moveTo(hills[0].x, hills[0].y)
      for (let i = 1; i < hills.length; i++) {
        const prev = hills[i - 1]
        const cur = hills[i]
        const mx = (prev.x + cur.x) / 2
        const my = (prev.y + cur.y) / 2
        ctx.quadraticCurveTo(prev.x, prev.y, mx, my)
      }
      ctx.lineTo(lastPt.x, lastPt.y)
      ctx.strokeStyle = COLORS.cyan
      ctx.lineWidth = 2
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke()
    }

    // 显著度与语音密度包络柱
    let idx = 0
    const step = Math.max(2.5, (right - left) / 140)
    let barCount = 0
    for (let x = left; x <= right; x += step) {
      while (idx + 1 < anchors.length && x > anchors[idx].finish) idx++
      const a = anchors[idx]
      const half = x < a.x ? a.x - a.begin : a.finish - a.x
      const d = Math.min(1, Math.abs(x - a.x) / Math.max(1, half))
      const env = Math.pow(Math.cos((d * Math.PI) / 2), 2.4)
      const tex = 0.72 + 0.28 * Math.cos((x - a.x) * 0.71)
      const sal = 0.8 + env * tex * a.event.salience_score * axisY * 0.095
      ctx.beginPath()
      ctx.moveTo(x, salienceY - sal)
      ctx.lineTo(x, salienceY + sal)
      ctx.strokeStyle = 'rgba(142, 142, 147, 0.55)'
      ctx.lineWidth = Math.max(1, step * 0.45)
      ctx.stroke()

      if (barCount % 2 === 1) {
        const speech = (a.event.breakdown && a.event.breakdown.speech) || 0
        const sh = 1 + speech * axisY * 0.14
        ctx.beginPath()
        ctx.moveTo(x, speechY)
        ctx.lineTo(x, speechY - sh)
        ctx.strokeStyle = 'rgba(0, 122, 255, 0.55)'
        ctx.lineWidth = Math.max(1.2, step * 0.8)
        ctx.stroke()
      }
      barCount++
    }

    // 节点与选中光环
    const tickStep = Math.max(1, Math.ceil((anchors.length * 44) / span))
    anchors.forEach(({ event, x, y }, i) => {
      const color = eventColor(event)
      const isSelected = event.event_id === this.data.selectedId

      if (isSelected) {
        ctx.save()
        ctx.beginPath()
        ctx.setLineDash([3, 3])
        ctx.moveTo(x, y + 6)
        ctx.lineTo(x, axisY)
        ctx.strokeStyle = color
        ctx.lineWidth = 1.2
        ctx.stroke()
        ctx.restore()

        ctx.beginPath()
        ctx.arc(x, y, 8, 0, Math.PI * 2)
        ctx.strokeStyle = color
        ctx.lineWidth = 1.5
        ctx.stroke()
      }

      ctx.beginPath()
      ctx.arc(x, y, isSelected ? 4.8 : (event.salience_score >= 0.85 || event.is_starred ? 4 : 3.2), 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = '#FFFFFF'
      ctx.lineWidth = 1.4
      ctx.stroke()

      if (i % tickStep === 0 || isSelected) {
        ctx.fillStyle = isSelected ? '#007AFF' : 'rgba(60, 60, 67, 0.55)'
        ctx.font = isSelected ? 'bold 10px -apple-system, sans-serif' : '10px -apple-system, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.fillText(shortTime(event.time), x, axisY + 4)
      }
    })
  },

  onWaveTap(e) {
    if (!this._anchors || this._anchors.length === 0) return
    const clientX = e && e.detail ? e.detail.x : null
    if (clientX === null) return

    wx.createSelectorQuery()
      .in(this)
      .select('#waveCanvas')
      .boundingClientRect((rect) => {
        if (!rect) return
        const localX = clientX - rect.left
        let nearest = this._anchors[0]
        let bestDist = Math.abs(localX - nearest.x)
        for (let i = 1; i < this._anchors.length; i++) {
          const dist = Math.abs(localX - this._anchors[i].x)
          if (dist < bestDist) {
            bestDist = dist
            nearest = this._anchors[i]
          }
        }
        if (nearest && nearest.event) {
          this.selectEvent(nearest.event.event_id)
        }
      })
      .exec()
  },

  selectEvent(eventId) {
    const app = getApp()
    if (app && app.globalData) {
      app.globalData.selectedEventId = eventId
    }
    const found = this.data.events.find((e) => e.event_id === eventId)
    const selectedSummary = found
      ? {
          event_id: found.event_id,
          time: found.time,
          title: `${found.app} · ${found.kindLabel} · ${this.data.strengthLabel} ${found.strengthPct}%`,
        }
      : null
    this.setData({ selectedId: eventId, selectedSummary }, () => {
      this.drawWave()
    })
    this.syncHardwareStatus()
  },

  onSliderChanging(e) {
    this._isDragging = true
    this._lastManualDragAt = Date.now()
    const sliderVal = Number(e.detail.value || 0)
    this.setData({ sliderVal, activeStopIndex: Math.round(sliderVal / 100) })
    this.recomputeDecayedEvents()
  },

  onSliderChange(e) {
    this._isDragging = false
    this._lastManualDragAt = Date.now()
    const sliderVal = Number(e.detail.value || 0)
    this.setData({ sliderVal, activeStopIndex: Math.round(sliderVal / 100) })
    this.recomputeDecayedEvents()
  },

  onStopTap(e) {
    const idx = Number(e.currentTarget.dataset.index || 0)
    this._lastManualDragAt = Date.now()
    this.setData({ sliderVal: idx * 100, activeStopIndex: idx })
    this.recomputeDecayedEvents()
  },

  onResetForget() {
    this._lastManualDragAt = Date.now()
    this.setData({ sliderVal: 0, activeStopIndex: 0 })
    this.recomputeDecayedEvents()
  },

  onModePillTap() {
    const cfg = loadConfig()
    if (cfg.mode === 'demo' && !cfg.baseUrl) {
      wx.navigateTo({ url: '/pages/connect/connect' })
      return
    }
    const nextMode = cfg.mode === 'demo' ? 'live' : 'demo'
    saveConfig({ mode: nextMode })
    this.refreshAll()
  },

  onSessionChange(e) {
    const idx = Number(e.detail.value || 0)
    const sessionId = this.data.sessionIds[idx]
    if (!sessionId) return
    saveConfig({ sessionId })
    this.refreshAll()
  },

  onOpenConnect() {
    wx.navigateTo({ url: '/pages/connect/connect' })
  },

  onRetry() {
    this.refreshAll()
  },

  onCardTap(e) {
    const eventId = Number(e.currentTarget.dataset.id || 0)
    if (!eventId) return
    this.selectEvent(eventId)
    wx.navigateTo({ url: `/pages/detail/detail?eventId=${eventId}` })
  },

  onOpenSelected() {
    if (!this.data.selectedId) return
    wx.navigateTo({ url: `/pages/detail/detail?eventId=${this.data.selectedId}` })
  },

  onThumbError(e) {
    const eventId = Number(e.currentTarget.dataset.id || 0)
    if (!eventId) return
    this._imageErrors[eventId] = true
    const updated = this.data.events.map((ev) =>
      ev.event_id === eventId ? { ...ev, imageError: true } : ev,
    )
    this.setData({ events: updated })
  },
})
