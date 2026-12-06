const { loadConfig } = require('../../config/showcase')
const provider = require('../../services/provider')
const {
  applyForgetting,
  clamp,
  computeAttention,
  eventBadgeClass,
  eventColor,
  eventToneName,
  hoursAt,
  strengthLabel,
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

function layoutGraphNodes(nodes, edges, w, h) {
  const n = nodes.length
  if (n === 0) return []
  const cx = w / 2
  const cy = h / 2
  const radius = Math.min(w, h) * 0.34

  // 初始椭圆/星座环分布
  const pos = nodes.map((node, i) => {
    const angle = (i / n) * Math.PI * 2 - Math.PI / 2
    const ringFactor = i % 2 === 0 ? 1 : 0.72
    return {
      id: node.id,
      x: cx + Math.cos(angle) * radius * ringFactor,
      y: cy + Math.sin(angle) * radius * ringFactor,
      vx: 0,
      vy: 0,
      node,
    }
  })

  const byId = new Map(pos.map((p) => [p.id, p]))
  const pad = 34

  // 轻量确定性力学松弛（40 次迭代，< 2ms）
  for (let iter = 0; iter < 40; iter++) {
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        const a = pos[i]
        const b = pos[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const distSq = dx * dx + dy * dy + 1
        const dist = Math.sqrt(distSq)
        const repulse = 1200 / distSq
        const fx = (dx / dist) * repulse
        const fy = (dy / dist) * repulse
        a.vx -= fx
        a.vy -= fy
        b.vx += fx
        b.vy += fy
      }
    }

    edges.forEach((ed) => {
      const a = byId.get(ed.source)
      const b = byId.get(ed.target)
      if (!a || !b) return
      const dx = b.x - a.x
      const dy = b.y - a.y
      const dist = Math.sqrt(dx * dx + dy * dy) || 1
      const targetLen = ed.kind === 'causal' ? 56 : 78
      const spring = (dist - targetLen) * 0.035
      const fx = (dx / dist) * spring
      const fy = (dy / dist) * spring
      a.vx += fx
      a.vy += fy
      b.vx -= fx
      b.vy -= fy
    })

    pos.forEach((p) => {
      p.vx += (cx - p.x) * 0.015
      p.vy += (cy - p.y) * 0.015
      p.x = clamp(p.x + p.vx * 0.45, pad, w - pad)
      p.y = clamp(p.y + p.vy * 0.45, pad, h - pad)
      p.vx *= 0.6
      p.vy *= 0.6
    })
  }

  return pos
}

Page({
  data: {
    nodeCount: 0,
    edgeCount: 0,
    selectedId: 10,
    selectedDetail: null,
    selectedNeighborCount: 0,
    strengthLabel: strengthLabel(0),
    attention: [],
  },

  onLoad() {
    this._events = []
    this._graph = { nodes: [], edges: [] }
    this._nodeCoords = []
    this._canvas = null
    this._ctx = null
    this._canvasW = 0
    this._canvasH = 0
    this._dpr = getDpr()
  },

  onShow() {
    this.loadData()
  },

  onPullDownRefresh() {
    this.loadData().finally(() => {
      wx.stopPullDownRefresh()
    })
  },

  async loadData() {
    const cfg = loadConfig()
    const app = getApp()
    const cachedEvents = app && app.globalData && Array.isArray(app.globalData.events) ? app.globalData.events : []
    const forgetPos = app && app.globalData && typeof app.globalData.forgetPos === 'number' ? app.globalData.forgetPos : 0

    try {
      let events = cachedEvents
      let sessionId = cfg.sessionId || (app && app.globalData ? app.globalData.sessionId : '')
      if (cfg.mode === 'live' || events.length === 0) {
        const tlRes = await provider.loadTimeline(sessionId)
        events = tlRes.events || []
        sessionId = tlRes.sessionId
      }

      const graph = await provider.loadGraph(sessionId, events)
      const hours = hoursAt(forgetPos)
      this._events = applyForgetting(events, hours)
      this._graph = {
        nodes: Array.isArray(graph && graph.nodes) ? graph.nodes : [],
        edges: Array.isArray(graph && graph.edges) ? graph.edges : [],
      }

      let selectedId = (app && app.globalData && app.globalData.selectedEventId) || this.data.selectedId
      if (!events.some((e) => e.event_id === selectedId) && events.length > 0) {
        selectedId = events[0].event_id
      }

      this.setData({
        nodeCount: this._graph.nodes.length,
        edgeCount: this._graph.edges.length,
        selectedId,
        strengthLabel: strengthLabel(hours),
        attention: computeAttention(events),
      })

      this.updateSelectedCard(selectedId)
      this.ensureAndDrawGraph()
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '星图加载失败', icon: 'none' })
    }
  },

  updateSelectedCard(selectedId) {
    const ev = this._events.find((e) => e.event_id === selectedId)
    if (!ev) {
      this.setData({ selectedDetail: null, selectedNeighborCount: 0 })
      return
    }
    const neighbors = new Set()
    this._graph.edges.forEach((ed) => {
      if (ed.source === selectedId) neighbors.add(ed.target)
      if (ed.target === selectedId) neighbors.add(ed.source)
    })
    const color = eventColor(ev)
    this.setData({
      selectedId,
      selectedNeighborCount: neighbors.size,
      selectedDetail: {
        event_id: ev.event_id,
        app: ev.app,
        time: ev.time,
        window_title: ev.window_title,
        summary: ev.summary,
        topKeywords: (ev.keywords || []).slice(0, 4),
        strengthPct: Math.round(clamp(ev.memory_strength, 0, 1) * 100),
        color,
        toneName: eventToneName(ev),
        badgeClass: eventBadgeClass(ev),
      },
    })
  },

  ensureAndDrawGraph() {
    if (this._canvas && this._ctx && this._canvasW > 0) {
      this.drawGraph()
      return
    }
    wx.createSelectorQuery()
      .in(this)
      .select('#graphCanvas')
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
        this.drawGraph()
      })
  },

  drawGraph() {
    const ctx = this._ctx
    const w = this._canvasW
    const h = this._canvasH
    if (!ctx || w <= 0 || h <= 0) return

    const dpr = this._dpr || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)

    // 星空微光背景点缀
    for (let i = 0; i < 28; i++) {
      const sx = ((i * 73 + 19) % 100) / 100 * w
      const sy = ((i * 47 + 31) % 100) / 100 * h
      ctx.beginPath()
      ctx.arc(sx, sy, i % 4 === 0 ? 1.2 : 0.7, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(255, 255, 255, ${i % 3 === 0 ? 0.28 : 0.14})`
      ctx.fill()
    }

    const evMap = new Map(this._events.map((e) => [e.event_id, e]))
    const layoutNodes = layoutGraphNodes(this._graph.nodes, this._graph.edges, w, h)
    const coordMap = new Map(layoutNodes.map((p) => [p.id, p]))
    this._nodeCoords = layoutNodes

    const selectedId = this.data.selectedId
    const neighbors = new Set()
    this._graph.edges.forEach((ed) => {
      if (ed.source === selectedId) neighbors.add(ed.target)
      if (ed.target === selectedId) neighbors.add(ed.source)
    })

    // 绘制连线
    this._graph.edges.forEach((ed) => {
      const a = coordMap.get(ed.source)
      const b = coordMap.get(ed.target)
      if (!a || !b) return
      const isFocusEdge = ed.source === selectedId || ed.target === selectedId

      ctx.save()
      ctx.beginPath()
      if (ed.kind === 'keyword') {
        ctx.setLineDash([4, 4])
        ctx.strokeStyle = isFocusEdge ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.2)'
        ctx.lineWidth = isFocusEdge ? 1.5 : 1
      } else {
        ctx.strokeStyle = isFocusEdge ? '#64D2FF' : 'rgba(100, 210, 255, 0.36)'
        ctx.lineWidth = isFocusEdge ? 2.1 : 1.2
      }
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
      ctx.restore()
    })

    // 绘制发光节点（大小与亮度随 memory_strength 变化）
    layoutNodes.forEach((p) => {
      const ev = evMap.get(p.id)
      const strength = clamp(ev ? ev.memory_strength : (p.node.memory_strength ?? 0.4), 0.08, 1)
      const color = ev ? eventColor(ev) : '#64D2FF'
      const isSelected = p.id === selectedId
      const isNeighbor = neighbors.has(p.id)
      const r = 5 + strength * 6.5

      // 发光光晕
      const glowRadius = r * (isSelected ? 2.8 : 2.1)
      const grad = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, glowRadius)
      grad.addColorStop(0, color)
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
      ctx.beginPath()
      ctx.arc(p.x, p.y, glowRadius, 0, Math.PI * 2)
      ctx.fillStyle = grad
      ctx.globalAlpha = isSelected ? 0.58 : 0.28 * strength + 0.1
      ctx.fill()
      ctx.globalAlpha = 1

      if (isSelected) {
        ctx.beginPath()
        ctx.arc(p.x, p.y, r + 4.5, 0, Math.PI * 2)
        ctx.strokeStyle = '#FFFFFF'
        ctx.lineWidth = 1.6
        ctx.stroke()
      }

      ctx.beginPath()
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.fill()
      ctx.strokeStyle = isSelected || isNeighbor ? '#FFFFFF' : 'rgba(255,255,255,0.55)'
      ctx.lineWidth = isSelected ? 1.8 : 1
      ctx.stroke()

      // 节点编号或关键标签
      if (isSelected || isNeighbor || strength >= 0.65) {
        ctx.font = isSelected ? 'bold 10px -apple-system, sans-serif' : '9px -apple-system, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'top'
        ctx.fillStyle = isSelected ? '#FFFFFF' : 'rgba(235, 235, 245, 0.8)'
        ctx.fillText(p.node.label || `#${p.id}`, p.x, p.y + r + 4)
      }
    })
  },

  onGraphTap(e) {
    if (!this._nodeCoords || this._nodeCoords.length === 0) return
    const clientX = e && e.detail ? e.detail.x : null
    const clientY = e && e.detail ? e.detail.y : null
    if (clientX === null || clientY === null) return

    wx.createSelectorQuery()
      .in(this)
      .select('#graphCanvas')
      .boundingClientRect((rect) => {
        if (!rect) return
        const lx = clientX - rect.left
        const ly = clientY - rect.top

        let nearest = null
        let bestDist = Infinity
        this._nodeCoords.forEach((p) => {
          const d = Math.hypot(lx - p.x, ly - p.y)
          if (d < bestDist) {
            bestDist = d
            nearest = p
          }
        })

        if (nearest && bestDist <= 34) {
          const app = getApp()
          if (app && app.globalData) {
            app.globalData.selectedEventId = nearest.id
          }
          this.updateSelectedCard(nearest.id)
          this.drawGraph()
        }
      })
      .exec()
  },

  onOpenDetail() {
    if (!this.data.selectedId) return
    wx.navigateTo({ url: `/pages/detail/detail?eventId=${this.data.selectedId}` })
  },
})
