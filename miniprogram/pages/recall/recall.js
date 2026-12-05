const { loadConfig } = require('../../config/showcase')
const provider = require('../../services/provider')
const { DEMO_QUERIES, recordingTime } = require('../../services/algorithms')

Page({
  data: {
    mode: 'demo',
    activeTab: 'recall',
    query: DEMO_QUERIES[0],
    demoQueries: DEMO_QUERIES,
    recalling: false,
    recallResult: { answer: '', hits: [] },
    recallHits: [],
    consolidating: false,
    consolidation: {
      storyline: [],
      todos: [],
      compression_stats: { raw_frames: 360, memories: 0, redundancy_percent: 0 },
    },
  },

  onLoad() {
    this._events = []
    this._sessionId = ''
  },

  onShow() {
    this.ensureEvents().then(() => {
      if (!this.data.recallResult.answer) {
        this.executeRecall()
      }
      if (this.data.activeTab === 'consolidate') {
        this.loadConsolidation()
      }
    })
  },

  onPullDownRefresh() {
    this.ensureEvents(true)
      .then(() => {
        if (this.data.activeTab === 'recall') return this.executeRecall()
        return this.loadConsolidation()
      })
      .finally(() => {
        wx.stopPullDownRefresh()
      })
  },

  async ensureEvents(forceReload) {
    const cfg = loadConfig()
    this.setData({ mode: cfg.mode })
    const app = getApp()
    const cached = app && app.globalData && Array.isArray(app.globalData.events) ? app.globalData.events : []
    const cachedSid = (app && app.globalData && app.globalData.sessionId) || cfg.sessionId || ''

    if (!forceReload && cached.length > 0) {
      this._events = cached
      this._sessionId = cachedSid
      return
    }
    try {
      const tlRes = await provider.loadTimeline(cfg.sessionId)
      this._events = tlRes.events || []
      this._sessionId = tlRes.sessionId || ''
    } catch (err) {
      this._events = []
    }
  },

  onTabSwitch(e) {
    const tab = e.currentTarget.dataset.tab
    if (!tab || tab === this.data.activeTab) return
    this.setData({ activeTab: tab })
    if (tab === 'consolidate') {
      this.loadConsolidation()
    }
  },

  onQueryInput(e) {
    this.setData({ query: e.detail.value })
  },

  onDemoQueryTap(e) {
    const q = e.currentTarget.dataset.q || ''
    this.setData({ query: q }, () => {
      this.executeRecall()
    })
  },

  onRunRecall() {
    this.executeRecall()
  },

  async executeRecall() {
    if (this.data.recalling) return
    this.setData({ recalling: true })
    try {
      const res = await provider.runRecall(this.data.query, this._sessionId, this._events)
      const evMap = new Map(this._events.map((ev) => [ev.event_id, ev]))
      const hits = (res && Array.isArray(res.hits) ? res.hits : []).map((h) => {
        const ev = evMap.get(h.event_id)
        return {
          event_id: h.event_id,
          scorePct: Math.round((Number(h.score) || 0) * 100),
          reason: h.reason || '语义相关',
          app: ev ? ev.app : '记忆切片',
          time: ev ? recordingTime(ev) : `#${h.event_id}`,
          window_title: ev ? ev.window_title : '',
        }
      })
      this.setData({
        recallResult: res || { answer: '', hits: [] },
        recallHits: hits,
        recalling: false,
      })
    } catch (err) {
      this.setData({ recalling: false })
      wx.showToast({ title: (err && err.message) || '召回失败', icon: 'none' })
    }
  },

  async loadConsolidation() {
    if (this.data.consolidating) return
    this.setData({ consolidating: true })
    try {
      const res = await provider.loadConsolidate(this._sessionId, this._events)
      this.setData({
        consolidation: res || {
          storyline: [],
          todos: [],
          compression_stats: { raw_frames: 0, memories: 0, redundancy_percent: 0 },
        },
        consolidating: false,
      })
    } catch (err) {
      this.setData({ consolidating: false })
      wx.showToast({ title: (err && err.message) || '巩固加载失败', icon: 'none' })
    }
  },

  onOpenEvent(e) {
    const eventId = Number(e.currentTarget.dataset.id || 0)
    if (!eventId) return
    wx.navigateTo({ url: `/pages/detail/detail?eventId=${eventId}` })
  },
})
