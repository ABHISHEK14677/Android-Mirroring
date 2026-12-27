/** Session pairing registry: one active device + up to 8 concurrent viewers per deviceId. */
const MAX_VIEWERS_PER_SESSION = 8;
const MAX_BUFFER_BYTES = 512 * 1024; // 512 KB headroom supports high-FPS Wi-Fi bursts without premature drops

const sessions = new Map(); // deviceId -> { device: ws|null, viewers: Set<ws>, createdAt: number }

function getSession(deviceId) {
  if (!sessions.has(deviceId)) {
    sessions.set(deviceId, { device: null, viewers: new Set(), createdAt: Date.now() });
  }
  return sessions.get(deviceId);
}

function registerDevice(deviceId, ws) {
  const s = getSession(deviceId);
  if (s.device && s.device !== ws && s.device.readyState === 1) {
    try { s.device.close(4005, "replaced by new device connection"); } catch (_) {}
  }
  s.device = ws;
  return true;
}

function registerViewer(deviceId, ws) {
  const s = getSession(deviceId);
  // Clean up any stale/closed viewer sockets
  for (const v of s.viewers) {
    if (v.readyState !== 1 && v.readyState !== 0) {
      s.viewers.delete(v);
    }
  }
  // Allow multiple concurrent viewers (e.g. main tab + pop-up window)
  while (s.viewers.size >= MAX_VIEWERS_PER_SESSION) {
    const oldest = s.viewers.values().next().value;
    try { oldest.close(4003, "viewer pool full"); } catch (_) {}
    s.viewers.delete(oldest);
  }
  s.viewers.add(ws);
  return true;
}

function removeSocket(deviceId, ws) {
  const s = sessions.get(deviceId);
  if (!s) return;
  if (s.device === ws) s.device = null;
  s.viewers.delete(ws);
  if (!s.device && s.viewers.size === 0) sessions.delete(deviceId);
}

function forward(deviceId, data) {
  const s = sessions.get(deviceId);
  if (!s || s.viewers.size === 0) return 0;
  let sent = 0;
  for (const v of s.viewers) {
    if (v.readyState === 1 && v.bufferedAmount < MAX_BUFFER_BYTES) {
      try {
        v.send(data);
        sent++;
      } catch (_) {}
    }
  }
  return sent;
}

function forwardToDevice(deviceId, data) {
  const s = sessions.get(deviceId);
  if (!s || !s.device || s.device.readyState !== 1) return false;
  try {
    s.device.send(typeof data === "string" ? data : JSON.stringify(data));
    return true;
  } catch (_) {
    return false;
  }
}

function forwardToViewers(deviceId, data) {
  const s = sessions.get(deviceId);
  if (!s || s.viewers.size === 0) return 0;
  let sent = 0;
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  for (const v of s.viewers) {
    if (v.readyState === 1 && v.bufferedAmount < MAX_BUFFER_BYTES) {
      try {
        v.send(payload);
        sent++;
      } catch (_) {}
    }
  }
  return sent;
}

function getSessionStats() {
  const list = [];
  for (const [deviceId, s] of sessions.entries()) {
    list.push({
      deviceId,
      deviceConnected: Boolean(s.device && s.device.readyState === 1),
      viewerCount: s.viewers.size,
      createdAt: s.createdAt,
    });
  }
  return list;
}

function closeSession(deviceId, code = 1000, reason = "session closed") {
  const s = sessions.get(deviceId);
  if (!s) return false;
  if (s.device) {
    try { s.device.close(code, reason); } catch (_) {}
  }
  for (const v of s.viewers) {
    try { v.close(code, reason); } catch (_) {}
  }
  sessions.delete(deviceId);
  return true;
}

module.exports = {
  registerDevice,
  registerViewer,
  removeSocket,
  forward,
  forwardToDevice,
  forwardToViewers,
  getSession,
  getSessionStats,
  closeSession,
};
