const { loadConfig, saveConfig } = require('../config/showcase')
const { cloneGolden } = require('../data/demoSnapshot')
const {
  buildConsolidate,
  buildGraph,
  computeHint,
  runRecall: runLocalRecall,
  sharedKeywordsBetween,
} = require('./algorithms')
const api = require('./api')

const DEMO_SESSIONS = [
  {
    session_id: 'demo-session-001',
    events: 12,
    start_ms: null,
    end_ms: null,
  },
]

function getAppSafe() {
  try {
    return getApp()
  } catch (err) {
    return null
  }
}

function cacheState(sessionId, events) {
  const app = getAppSafe()
  if (!app || !app.globalData) return
  if (sessionId !== undefined) app.globalData.sessionId = sessionId || ''
  if (Array.isArray(events)) app.globalData.events = events
}

async function resolveLiveSessionId(cfg, explicitSessionId) {
  const candidate = explicitSessionId || cfg.sessionId
  if (candidate) return candidate

  try {
    const hw = await api.hardwareSession(cfg)
    if (hw && hw.session_id) {
      saveConfig({ sessionId: hw.session_id })
      return hw.session_id
    }
  } catch (err) {
    // 忽略硬件当前会话查询失败，回退到会话列表
  }

  const list = await api.sessions(cfg)
  if (Array.isArray(list) && list.length > 0) {
    const firstId = list[0].session_id
    saveConfig({ sessionId: firstId })
    return firstId
  }
  throw new Error('电脑端暂无可用录制会话')
}

async function loadSessions() {
  const cfg = loadConfig()
  if (cfg.mode !== 'live') {
    return { mode: 'demo', sessions: DEMO_SESSIONS }
  }
  const list = await api.sessions(cfg)
  return { mode: 'live', sessions: Array.isArray(list) ? list : [] }
}

async function loadTimeline(sessionId) {
  const cfg = loadConfig()
  if (cfg.mode !== 'live') {
    const events = cloneGolden()
    cacheState('demo-session-001', events)
    return { mode: 'demo', sessionId: 'demo-session-001', events }
  }
  const resolvedId = await resolveLiveSessionId(cfg, sessionId)
  const events = await api.timeline(cfg, resolvedId)
  cacheState(resolvedId, events)
  return { mode: 'live', sessionId: resolvedId, events }
}

async function loadGraph(sessionId, fallbackEvents) {
  const cfg = loadConfig()
  if (cfg.mode !== 'live') {
    const events = Array.isArray(fallbackEvents) && fallbackEvents.length ? fallbackEvents : cloneGolden()
    return buildGraph(events)
  }
  const resolvedId = await resolveLiveSessionId(cfg, sessionId)
  return api.graph(cfg, resolvedId)
}

async function runRecall(query, sessionId, fallbackEvents) {
  const cfg = loadConfig()
  if (cfg.mode !== 'live') {
    const events = Array.isArray(fallbackEvents) && fallbackEvents.length ? fallbackEvents : cloneGolden()
    return runLocalRecall(query, events)
  }
  const resolvedId = await resolveLiveSessionId(cfg, sessionId)
  return api.recall(cfg, resolvedId, query)
}

async function loadConsolidate(sessionId, fallbackEvents) {
  const cfg = loadConfig()
  if (cfg.mode !== 'live') {
    const events = Array.isArray(fallbackEvents) && fallbackEvents.length ? fallbackEvents : cloneGolden()
    return buildConsolidate(events)
  }
  const resolvedId = await resolveLiveSessionId(cfg, sessionId)
  return api.consolidate(cfg, resolvedId)
}

async function loadHint(currentId, sessionId, fallbackEvents) {
  const cfg = loadConfig()
  const events = Array.isArray(fallbackEvents) && fallbackEvents.length ? fallbackEvents : cloneGolden()
  if (cfg.mode !== 'live') {
    return computeHint(events, currentId)
  }
  const resolvedId = await resolveLiveSessionId(cfg, sessionId)
  const res = await api.hint(cfg, resolvedId, currentId)
  if (!res || !res.triggered) {
    return { triggered: false, message: '', related_event_id: null, similarity: 0, shared_keywords: [] }
  }
  let sharedKeywords = Array.isArray(res.shared_keywords) ? res.shared_keywords : []
  if (sharedKeywords.length === 0 && res.related_event_id != null) {
    const curEv = events.find((e) => e.event_id === currentId)
    const relEv = events.find((e) => e.event_id === res.related_event_id)
    if (curEv && relEv) {
      sharedKeywords = sharedKeywordsBetween(curEv, relEv).shared
    }
  }
  return {
    triggered: true,
    message: res.message || '',
    related_event_id: res.related_event_id ?? null,
    similarity: Number(res.similarity || 0),
    shared_keywords: sharedKeywords,
  }
}

async function loadHardwareStatus(sessionId, selectedEventId) {
  const cfg = loadConfig()
  if (cfg.mode !== 'live') {
    const events = cloneGolden()
    const targetId = selectedEventId || events[events.length - 1].event_id
    const cur = events.find((e) => e.event_id === targetId) || events[events.length - 1]
    const hintInfo = computeHint(events, cur.event_id)
    if (hintInfo.triggered) {
      const sim = Math.round(hintInfo.similarity * 100)
      return {
        m: 'DEJA_VU',
        s: Math.round(cur.salience_score * 100),
        n: events.length,
        sim,
        msg: `DEJA VU ${sim}%`,
        p: sim,
        decay_step: 0,
      }
    }
    return {
      m: 'REC',
      s: Math.round(cur.salience_score * 100),
      n: events.length,
      sim: 0,
      msg: 'CORTEX DEMO',
      p: Math.round(cur.memory_strength * 100),
      decay_step: 0,
    }
  }
  const resolvedId = sessionId || cfg.sessionId || ''
  return api.hardwareStatus(cfg, resolvedId)
}

module.exports = {
  loadSessions,
  loadTimeline,
  loadGraph,
  runRecall,
  loadConsolidate,
  loadHint,
  loadHardwareStatus,
}
