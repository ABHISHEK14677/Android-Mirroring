/**
 * Pairing session lifecycle manager with explicit state machine and JTI revocation.
 * States: PAIRING -> CONNECTING -> CONNECTED -> DISCONNECTED
 * Recoverable/terminal: EXPIRED, CANCELLED, ERROR
 */
const crypto = require("crypto");

const pairingSessions = new Map(); // sessionId -> session object
const revokedJtis = new Map();     // jti -> expiresAtMs

const MAX_SESSIONS = 200;

function cleanupExpired() {
  const now = Date.now();
  for (const [jti, exp] of revokedJtis.entries()) {
    if (exp <= now) revokedJtis.delete(jti);
  }
  for (const [id, s] of pairingSessions.entries()) {
    if (s.state === "PAIRING" && s.expiresAt <= now) {
      s.state = "EXPIRED";
    }
    // Remove stale terminal sessions older than 10 minutes
    if (
      (s.state === "EXPIRED" || s.state === "CANCELLED" || s.state === "DISCONNECTED") &&
      now - s.updatedAt > 10 * 60 * 1000
    ) {
      pairingSessions.delete(id);
    }
  }
}

function revokeJti(jti, expiresAtMs) {
  if (!jti) return;
  revokedJtis.set(jti, expiresAtMs || Date.now() + 10 * 60 * 1000);
}

function isTokenRevoked(jti) {
  if (!jti) return false;
  const exp = revokedJtis.get(jti);
  if (!exp) return false;
  if (exp <= Date.now()) {
    revokedJtis.delete(jti);
    return false;
  }
  return true;
}

function createSession({ deviceId, transport = "wifi", host, port, token, jti, ttlSeconds }) {
  cleanupExpired();
  // Cap map size cleanly
  if (pairingSessions.size >= MAX_SESSIONS) {
    const oldestKey = pairingSessions.keys().next().value;
    if (oldestKey) pairingSessions.delete(oldestKey);
  }
  const now = Date.now();
  const id = crypto.randomUUID();
  const session = {
    sessionId: id,
    deviceId,
    transport: transport === "usb" ? "usb" : "wifi",
    host,
    port,
    token,
    jti,
    ttl: ttlSeconds,
    state: "PAIRING",
    createdAt: now,
    updatedAt: now,
    expiresAt: now + ttlSeconds * 1000,
    error: null,
  };
  pairingSessions.set(id, session);
  return session;
}

function getSession(sessionId) {
  const s = pairingSessions.get(sessionId);
  if (!s) return null;
  if (s.state === "PAIRING" && s.expiresAt <= Date.now()) {
    s.state = "EXPIRED";
    s.updatedAt = Date.now();
  }
  return s;
}

function refreshSession(sessionId, { token, jti, ttlSeconds, host, transport }) {
  const s = getSession(sessionId);
  if (!s) return null;
  // Invalidate previous token JTI securely
  revokeJti(s.jti, s.expiresAt);
  const now = Date.now();
  s.token = token;
  s.jti = jti;
  s.ttl = ttlSeconds;
  if (host) s.host = host;
  if (transport === "usb" || transport === "wifi") s.transport = transport;
  s.state = "PAIRING";
  s.error = null;
  s.updatedAt = now;
  s.expiresAt = now + ttlSeconds * 1000;
  return s;
}

function cancelSession(sessionId) {
  const s = getSession(sessionId);
  if (!s) return null;
  revokeJti(s.jti, s.expiresAt);
  s.state = "CANCELLED";
  s.updatedAt = Date.now();
  return s;
}

function markDeviceStateByDeviceId(deviceId, nextState) {
  const now = Date.now();
  for (const s of pairingSessions.values()) {
    if (s.deviceId === deviceId && s.state !== "CANCELLED" && s.state !== "EXPIRED") {
      s.state = nextState;
      s.updatedAt = now;
    }
  }
}

function serializeSession(s, { includeToken = false, payload = null, qrDataUrl = null } = {}) {
  const remainingSeconds = Math.max(0, Math.ceil((s.expiresAt - Date.now()) / 1000));
  const out = {
    sessionId: s.sessionId,
    deviceId: s.deviceId,
    transport: s.transport,
    host: s.host,
    port: s.port,
    ttl: s.ttl,
    remainingSeconds,
    state: s.state,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    expiresAt: s.expiresAt,
    error: s.error,
  };
  if (includeToken) out.token = s.token;
  if (payload) out.payload = payload;
  if (qrDataUrl) out.qrDataUrl = qrDataUrl;
  return out;
}

function resetAll() {
  pairingSessions.clear();
  revokedJtis.clear();
}

module.exports = {
  createSession,
  getSession,
  refreshSession,
  cancelSession,
  revokeJti,
  isTokenRevoked,
  markDeviceStateByDeviceId,
  serializeSession,
  cleanupExpired,
  resetAll,
};
