const { normalizeBaseUrl } = require('../config/showcase')
const { localClock, timeToSec } = require('./algorithms')

const REQUEST_TIMEOUT_MS = 6000

function enc(val) {
  return encodeURIComponent(String(val || ''))
}

function buildHeaders(cfg, hasBody) {
  const headers = {}
  if (hasBody) {
    headers['Content-Type'] = 'application/json'
  }
  const token = cfg && cfg.token ? String(cfg.token).trim() : ''
  if (token) {
    headers.Authorization = `Bearer ${token}`
    headers['X-Cortex-Showcase-Token'] = token
  }
  return headers
}

function resolveFrameUrl(framePath, baseUrl) {
  const raw = String(framePath || '').trim()
  if (!raw) return ''
  const base = normalizeBaseUrl(baseUrl)
  if (!base) return raw
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(raw)) {
    return raw.replace(/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i, base)
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw
  }
  if (raw.startsWith('/')) {
    return `${base}${raw}`
  }
  return `${base}/${raw}`
}

function normalizeEvent(raw, baseUrl) {
  const row = raw && typeof raw === 'object' ? raw : {}
  const baseTime = row.time || '00:00:00'
  const asr = Array.isArray(row.asr)
    ? row.asr.map((item) => {
        const tVal = item && item.t
        let sec = 0
        if (typeof tVal === 'number' && Number.isFinite(tVal)) {
          sec = Math.max(0, tVal)
        } else if (tVal !== undefined && tVal !== null) {
          sec = Math.max(0, timeToSec(String(tVal)) - timeToSec(baseTime))
        }
        return {
          t: sec,
          text: item && item.text ? String(item.text) : '',
        }
      })
    : []

  const strength = typeof row.memory_strength === 'number' ? row.memory_strength : 0.3
  const baseStrength = typeof row.base_strength === 'number' ? row.base_strength : strength

  return {
    event_id: Number(row.event_id || 0),
    time: row.recorded_at === undefined || row.recorded_at === null ? baseTime : localClock(row.recorded_at),
    recorded_at: row.recorded_at,
    last_reviewed_at: row.last_reviewed_at,
    review_count: row.review_count,
    stability_hours: row.stability_hours,
    app: row.app || '桌面',
    window_title: row.window_title || '',
    kind: row.kind || 'idle',
    category: row.category || 'doc',
    summary: row.summary || '',
    keywords: Array.isArray(row.keywords) ? row.keywords : [],
    salience_score: typeof row.salience_score === 'number' ? row.salience_score : 0.3,
    memory_strength: strength,
    base_strength: baseStrength,
    is_starred: Boolean(row.is_starred),
    duration: typeof row.duration === 'number' ? row.duration : 30,
    frame_path: resolveFrameUrl(row.frame_path || '', baseUrl),
    breakdown: row.breakdown && typeof row.breakdown === 'object'
      ? {
          visual: Number(row.breakdown.visual || 0),
          speech: Number(row.breakdown.speech || 0),
          semantic: Number(row.breakdown.semantic || 0),
        }
      : { visual: 0.3, speech: 0.3, semantic: 0.3 },
    asr,
  }
}

function request(cfg, path, options) {
  const opts = options || {}
  const base = normalizeBaseUrl(cfg && cfg.baseUrl)
  if (!base) {
    return Promise.reject(new Error('请先在“连接”页填写 PC 后端地址（Base URL）'))
  }
  const method = opts.method || 'GET'
  const hasBody = opts.data !== undefined
  const url = `${base}${path}`

  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method,
      data: opts.data,
      timeout: REQUEST_TIMEOUT_MS,
      header: buildHeaders(cfg, hasBody),
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data)
          return
        }
        const detail = res.data && typeof res.data.detail === 'string' ? res.data.detail : ''
        if (res.statusCode === 401 || res.statusCode === 403) {
          reject(new Error(detail || `鉴权失败 (HTTP ${res.statusCode})，请检查只读 Token 与 HOST 配置`))
          return
        }
        reject(new Error(detail || `后端返回异常 HTTP ${res.statusCode}`))
      },
      fail(err) {
        const msg = err && err.errMsg ? err.errMsg : ''
        if (msg.includes('timeout')) {
          reject(new Error('请求超时（6秒），请确认电脑端服务正在运行且在同一局域网'))
          return
        }
        if (msg.includes('url not in domain list')) {
          reject(new Error('域名未放行：请在开发者工具勾选“不校验合法域名”，真机请打开调试模式'))
          return
        }
        reject(new Error('无法连接电脑后端，请检查 Base URL 与网络连通性'))
      },
    })
  })
}

function sessions(cfg) {
  return request(cfg, '/api/sessions')
}

function timeline(cfg, sessionId) {
  return request(cfg, `/api/sessions/${enc(sessionId)}/timeline`).then((payload) => {
    const list = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.events) ? payload.events : [])
    return list.map((item) => normalizeEvent(item, cfg.baseUrl))
  })
}

function graph(cfg, sessionId) {
  return request(cfg, `/api/sessions/${enc(sessionId)}/graph`)
}

function recall(cfg, sessionId, query) {
  return request(cfg, `/api/sessions/${enc(sessionId)}/recall`, {
    method: 'POST',
    data: { query: String(query || '') },
  })
}

function consolidate(cfg, sessionId) {
  return request(cfg, `/api/sessions/${enc(sessionId)}/consolidate`, {
    method: 'GET',
  }).then((res) => {
    const stats = (res && res.compression_stats) || {}
    const rawFrames = Number(stats.raw_frames || 0)
    const memories = Number(stats.memories || 0)
    let redundancy = stats.redundancy_percent
    if (redundancy === undefined || redundancy === null) {
      if (typeof stats.ratio === 'number' && stats.ratio > 1) {
        redundancy = stats.ratio
      } else if (rawFrames > 0) {
        redundancy = Math.round(((rawFrames - memories) / rawFrames) * 1000) / 10
      } else {
        redundancy = 0
      }
    }
    return {
      storyline: Array.isArray(res && res.storyline) ? res.storyline : [],
      todos: Array.isArray(res && res.todos) ? res.todos : [],
      compression_stats: {
        raw_frames: rawFrames,
        memories,
        redundancy_percent: Number(redundancy),
        ratio: typeof stats.ratio === 'number' ? stats.ratio : Number(redundancy),
      },
    }
  })
}

function hint(cfg, sessionId, currentEventId) {
  return request(cfg, `/api/sessions/${enc(sessionId)}/proactive-hint?current_event_id=${enc(currentEventId)}`)
}

function hardwareStatus(cfg, sessionId) {
  const path = sessionId
    ? `/api/hardware/status?session_id=${enc(sessionId)}`
    : '/api/hardware/status'
  return request(cfg, path)
}

function hardwareSession(cfg) {
  return request(cfg, '/api/hardware/session')
}

function testConnection(cfg) {
  const started = Date.now()
  return sessions(cfg).then((sessionList) =>
    hardwareStatus(cfg, sessionList && sessionList[0] ? sessionList[0].session_id : '')
      .catch(() => null)
      .then((hw) => ({
        ok: true,
        latencyMs: Date.now() - started,
        sessions: Array.isArray(sessionList) ? sessionList : [],
        hardware: hw,
      })),
  )
}

module.exports = {
  resolveFrameUrl,
  normalizeEvent,
  sessions,
  timeline,
  graph,
  recall,
  consolidate,
  hint,
  hardwareStatus,
  hardwareSession,
  testConnection,
}
