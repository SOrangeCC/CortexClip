const { loadConfig } = require('./config/showcase')

App({
  globalData: {
    selectedEventId: 10,
    forgetPos: 0,
    sessionId: '',
    events: [],
  },

  onLaunch() {
    const cfg = loadConfig()
    this.globalData.sessionId = cfg.sessionId || ''
  },
})
