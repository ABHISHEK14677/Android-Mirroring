/** Session pairing registry: one device + one viewer per deviceId. */
const sessions = new Map(); // deviceId -> { device: ws|null, viewers: Set }

function getSession(deviceId) {
  if (!sessions.has(deviceId)) {
    sessions.set(deviceId, { device: null, viewers: new Set() });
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
  if (s.viewers.size >= 8) {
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
    // Zero-lag high-throughput delivery (256 KB allows smooth 120 FPS bursts without socket backlog)
    if (v.readyState === 1 && v.bufferedAmount < 256 * 1024) {
      v.send(data);
      sent++;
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
    if (v.readyState === 1 && v.bufferedAmount < 256 * 1024) {
      v.send(payload);
      sent++;
    }
  }
  return sent;
}

module.exports = {
  registerDevice,
  registerViewer,
  removeSocket,
  forward,
  forwardToDevice,
  forwardToViewers,
  getSession
};

