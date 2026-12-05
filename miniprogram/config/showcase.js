const STORAGE_KEY = 'cortexclip_showcase_config_v1'

const DEFAULT_CONFIG = {
  mode: 'demo',
  baseUrl: '',
  token: '',
  sessionId: '',
}

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '')
}

function sanitizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const mode = src.mode === 'live' ? 'live' : 'demo'
  return {
    mode,
    baseUrl: normalizeBaseUrl(src.baseUrl),
    token: String(src.token || '').trim(),
    sessionId: String(src.sessionId || '').trim(),
  }
}

function loadConfig() {
  try {
    const saved = wx.getStorageSync(STORAGE_KEY)
    return sanitizeConfig(saved || DEFAULT_CONFIG)
  } catch (err) {
    return { ...DEFAULT_CONFIG }
  }
}

function saveConfig(patch) {
  const current = loadConfig()
  const next = sanitizeConfig({ ...current, ...(patch || {}) })
  try {
    wx.setStorageSync(STORAGE_KEY, next)
  } catch (err) {
    // 忽略本地存储写入异常
  }
  return next
}

function resetConfig() {
  const next = { ...DEFAULT_CONFIG }
  try {
    wx.setStorageSync(STORAGE_KEY, next)
  } catch (err) {
    // 忽略本地存储写入异常
  }
  return next
}

module.exports = {
  DEFAULT_CONFIG,
  normalizeBaseUrl,
  loadConfig,
  saveConfig,
  resetConfig,
}
