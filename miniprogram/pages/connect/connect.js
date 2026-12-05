const { loadConfig, normalizeBaseUrl, saveConfig } = require('../../config/showcase')
const api = require('../../services/api')

Page({
  data: {
    mode: 'demo',
    baseUrl: '',
    token: '',
    showToken: false,
    testing: false,
    testResult: null,
  },

  onLoad() {
    const cfg = loadConfig()
    this.setData({
      mode: cfg.mode,
      baseUrl: cfg.baseUrl,
      token: cfg.token,
    })
  },

  onModeSelect(e) {
    const mode = e.currentTarget.dataset.mode === 'live' ? 'live' : 'demo'
    this.setData({ mode, testResult: null })
  },

  onBaseUrlInput(e) {
    this.setData({ baseUrl: e.detail.value })
  },

  onTokenInput(e) {
    this.setData({ token: e.detail.value })
  },

  onToggleToken() {
    this.setData({ showToken: !this.data.showToken })
  },

  async onTestConnection() {
    const baseUrl = normalizeBaseUrl(this.data.baseUrl)
    if (!baseUrl) {
      this.setData({
        testResult: {
          ok: false,
          title: '请先填写 Base URL',
          detail: '例如 http://192.168.1.23:8000（不要以斜杠结尾）',
        },
      })
      return
    }

    this.setData({ testing: true, testResult: null })
    try {
      const res = await api.testConnection({
        mode: 'live',
        baseUrl,
        token: String(this.data.token || '').trim(),
      })
      const count = res.sessions.length
      const hwText = res.hardware ? ` · 硬件模式 ${res.hardware.m}` : ''
      this.setData({
        testing: false,
        testResult: {
          ok: true,
          title: `连接成功 (${res.latencyMs}ms)`,
          detail: `检测到 ${count} 个可用会话${hwText}。可点击“保存并应用”切换到 Live 实时只读展示。`,
        },
      })
    } catch (err) {
      this.setData({
        testing: false,
        testResult: {
          ok: false,
          title: '连接失败',
          detail: (err && err.message) || '请检查 PC 服务、Token 与局域网设置',
        },
      })
    }
  },

  onSave() {
    const mode = this.data.mode === 'live' ? 'live' : 'demo'
    const baseUrl = normalizeBaseUrl(this.data.baseUrl)
    const token = String(this.data.token || '').trim()

    if (mode === 'live' && !baseUrl) {
      wx.showToast({ title: 'Live 模式需填写 PC 后端地址', icon: 'none' })
      return
    }

    saveConfig({ mode, baseUrl, token })
    const app = getApp()
    if (app && app.globalData) {
      app.globalData.events = []
    }

    wx.showToast({
      title: mode === 'live' ? '已切换至 Live 只读' : '已切换至 Demo 演示',
      icon: 'success',
    })

    setTimeout(() => {
      const pages = getCurrentPages()
      if (pages.length > 1) {
        wx.navigateBack()
      } else {
        wx.switchTab({ url: '/pages/timeline/timeline' })
      }
    }, 350)
  },
})
