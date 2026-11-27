// @mozaik-ai/cloud-sdk is Node-only (crypto/os/path). With no MOZAIK_API_KEY it returns this same disabled client (no telemetry).
export const createCloudClient = () => ({
  enabled: false, sessionId: "", sessionUrl: "",
  send() {}, join() {}, flush: async () => {}, end: async () => {},
  stats: () => ({ queued: 0, sent: 0, dropped: 0, seq: 0 }),
})
