const { loadConfig } = require('../../config/showcase')
const provider = require('../../services/provider')
const {
  APP_COLOR,
  COLORS,
  KIND_LABEL,
  decayedStrength,
  clamp,
  eventBadgeClass,
  eventColor,
  eventToneName,
  hoursAt,
  mmss,
  recordingTime,
  strengthLabel,
} = require('../../services/algorithms')

Page({
  data: {
    mode: 'demo',
    loading: true,
    imageError: false,
    event: null,
    salienceBars: [],
    asrRows: [],
    hint: {
      triggered: false,
      message: '',
      related_event_id: null,
      similarity: 0,
      simPct: 0,
      shared_keywords: [],
    },
  },

  onLoad(options) {
    this._eventId = Number(options && options.eventId ? options.eventId : 0)
  },

  onShow() {
    this.loadDetail()
  },

  async loadDetail() {
    const cfg = loadConfig()
    const app = getApp()
    const hours = hoursAt(app && app.globalData && app.globalData.forgetPos)
    let events = app && app.globalData && Array.isArray(app.globalData.events) ? app.globalData.events : []
    let sessionId = (app && app.globalData && app.globalData.sessionId) || cfg.sessionId || ''

    this.setData({ mode: cfg.mode, loading: true, imageError: false })

    try {
      if (cfg.mode === 'live' || events.length === 0) {
        const tlRes = await provider.loadTimeline(sessionId)
        events = tlRes.events || []
        sessionId = tlRes.sessionId || ''
      }

      const targetId = this._eventId || (app && app.globalData && app.globalData.selectedEventId) || (events[0] && events[0].event_id) || 0
      const rawEv = events.find((e) => e.event_id === targetId) || events[0] || null
      if (!rawEv) {
        this.setData({ loading: false, event: null })
        return
      }

      if (app && app.globalData) {
        app.globalData.selectedEventId = rawEv.event_id
      }

      const color = eventColor(rawEv)
      const appColor = APP_COLOR[rawEv.app] || COLORS.blue
      const breakdown = rawEv.breakdown || { visual: 0, speech: 0, semantic: 0 }

      const formattedEv = {
        ...rawEv,
        color,
        appColor,
        kindLabel: KIND_LABEL[rawEv.kind] || rawEv.kind || '记忆切片',
        toneName: eventToneName(rawEv),
        badgeClass: eventBadgeClass(rawEv),
        fullTime: recordingTime(rawEv),
        strengthPct: Math.round(decayedStrength(rawEv, hours) * 100),
        strengthLabel: strengthLabel(hours),
        saliencePct: Math.round(clamp(rawEv.salience_score, 0, 1) * 100),
      }

      const salienceBars = [
        { key: 'visual', label: '视觉变化 (Visual)', pct: Math.round(clamp(breakdown.visual, 0, 1) * 100), color: COLORS.coral },
        { key: 'speech', label: '语音密度 (Speech)', pct: Math.round(clamp(breakdown.speech, 0, 1) * 100), color: COLORS.blue },
        { key: 'semantic', label: '语义关键度 (Semantic)', pct: Math.round(clamp(breakdown.semantic, 0, 1) * 100), color: COLORS.violet },
      ]

      const asrRows = (rawEv.asr || []).map((row, idx) => ({
        index: idx,
        mmss: mmss(row.t),
        text: row.text,
      }))

      this.setData({
        loading: false,
        event: formattedEv,
        salienceBars,
        asrRows,
      })

      const hintRes = await provider.loadHint(rawEv.event_id, sessionId, events).catch(() => null)
      if (hintRes && hintRes.triggered) {
        this.setData({
          hint: {
            ...hintRes,
            simPct: Math.round((Number(hintRes.similarity) || 0) * 100),
          },
        })
      } else {
        this.setData({
          hint: { triggered: false, message: '', related_event_id: null, similarity: 0, simPct: 0, shared_keywords: [] },
        })
      }
    } catch (err) {
      this.setData({ loading: false })
      wx.showToast({ title: (err && err.message) || '详情加载失败', icon: 'none' })
    }
  },

  onPreviewImage() {
    const ev = this.data.event
    if (!ev || !ev.frame_path) return
    wx.previewImage({
      current: ev.frame_path,
      urls: [ev.frame_path],
    })
  },

  onFrameError() {
    this.setData({ imageError: true })
  },

  onJumpRelated() {
    const relId = this.data.hint && this.data.hint.related_event_id
    if (!relId) return
    wx.navigateTo({ url: `/pages/detail/detail?eventId=${relId}` })
  },
})
