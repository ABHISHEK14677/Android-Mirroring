const test = require("node:test");
const assert = require("node:assert/strict");
const auth = require("../src/auth");
const sessions = require("../src/sessions");
const pairing = require("../src/pairing");
const control = require("../src/control");

test.after(() => {
  control.destroy();
});

test("deviceId validation accepts safe IDs and rejects invalid ones", () => {
  assert.equal(auth.isValidDeviceId("device-01"), true);
  assert.equal(auth.isValidDeviceId("pixel_9.pro"), true);
  assert.equal(auth.isValidDeviceId(""), false);
  assert.equal(auth.isValidDeviceId("../evil"), false);
  assert.equal(auth.isValidDeviceId("bad id; rm -rf /"), false);
  assert.equal(auth.isValidDeviceId("a".repeat(65)), false);
});

test("sanitizeTtl clamps values within 30..3600 seconds", () => {
  assert.equal(auth.sanitizeTtl(120), 120);
  assert.equal(auth.sanitizeTtl(5), 30);
  assert.equal(auth.sanitizeTtl(9999), 3600);
  assert.equal(auth.sanitizeTtl("invalid"), 120);
});

test("pairing token mint/verify binds to deviceId and rejects tampering", () => {
  const token = auth.mintPairingToken("phone-01", 60);
  const decoded = auth.verifyToken(token);
  assert.ok(decoded);
  assert.equal(decoded.d, "phone-01");
  assert.ok(decoded.jti);
  assert.equal(auth.verifyToken(token + "tamper"), null);
  assert.equal(auth.verifyToken(""), null);
});

test("pairing session lifecycle: create, refresh revokes old token, cancel revokes active token", () => {
  sessions.resetAll();
  const tok1 = auth.mintPairingToken("device-test", 120);
  const d1 = auth.verifyToken(tok1);
  const s = sessions.createSession({
    deviceId: "device-test",
    transport: "wifi",
    host: "192.168.1.5:8000",
    port: 8000,
    token: tok1,
    jti: d1.jti,
    ttlSeconds: 120,
  });
  assert.equal(s.state, "PAIRING");
  assert.equal(sessions.isTokenRevoked(d1.jti), false);

  const tok2 = auth.mintPairingToken("device-test", 120);
  const d2 = auth.verifyToken(tok2);
  const refreshed = sessions.refreshSession(s.sessionId, {
    token: tok2,
    jti: d2.jti,
    ttlSeconds: 120,
  });
  assert.equal(refreshed.state, "PAIRING");
  assert.equal(sessions.isTokenRevoked(d1.jti), true);
  assert.equal(sessions.isTokenRevoked(d2.jti), false);

  sessions.markDeviceStateByDeviceId("device-test", "CONNECTED");
  assert.equal(sessions.getSession(s.sessionId).state, "CONNECTED");

  sessions.cancelSession(s.sessionId);
  assert.equal(sessions.getSession(s.sessionId).state, "CANCELLED");
  assert.equal(sessions.isTokenRevoked(d2.jti), true);
});

test("expired pairing session transitions to EXPIRED", () => {
  sessions.resetAll();
  const tok = auth.mintPairingToken("exp-dev", 30);
  const d = auth.verifyToken(tok);
  const s = sessions.createSession({
    deviceId: "exp-dev",
    transport: "wifi",
    host: "127.0.0.1:8000",
    port: 8000,
    token: tok,
    jti: d.jti,
    ttlSeconds: 30,
  });
  s.expiresAt = Date.now() - 1000;
  const loaded = sessions.getSession(s.sessionId);
  assert.equal(loaded.state, "EXPIRED");
  assert.equal(sessions.serializeSession(loaded).remainingSeconds, 0);
});

test("session registry enforces viewer isolation and cleans up sockets", () => {
  const mkWs = () => ({ readyState: 1, bufferedAmount: 0, sent: [], send(m) { this.sent.push(m); }, close() { this.readyState = 3; } });
  const devA = mkWs();
  const viewerA = mkWs();
  const viewerB = mkWs();
  pairing.registerDevice("dev-a", devA);
  pairing.registerViewer("dev-a", viewerA);
  pairing.registerViewer("dev-b", viewerB);

  const count = pairing.forward("dev-a", Buffer.from("frame"));
  assert.equal(count, 1);
  assert.equal(viewerA.sent.length, 1);
  assert.equal(viewerB.sent.length, 0);

  pairing.removeSocket("dev-a", devA);
  pairing.removeSocket("dev-a", viewerA);
  pairing.removeSocket("dev-b", viewerB);
});

test("ADB controller blocks injected keyevents and sanitizes text/coords", () => {
  const sent = [];
  const origSend = control.send.bind(control);
  control.send = (cmd) => sent.push(cmd);
  try {
    control.key("BACK");
    control.key("HOME");
    control.key("4; rm -rf /");
    control.key("999");
    control.tap(Number.NaN, 0.5);
    control.tap(0.5, 0.5);
    control.text("hello world; test\nline2");

    assert.deepEqual(sent.slice(0, 2), ["input keyevent 4", "input keyevent 3"]);
    assert.ok(!sent.some(c => c.includes("rm -rf")));
    assert.ok(!sent.some(c => c.includes("NaN")));
    assert.ok(sent.some(c => c.startsWith("input tap ")));
    assert.ok(sent.some(c => c.startsWith('input text "hello%sworld\\;%stestline2"')));
  } finally {
    control.send = origSend;
  }
});

test("Fit/Fill coordinate mapping handles letterboxing cleanly", () => {
  function mapCoords(clickX, clickY, rectW, rectH, cw, ch, isCoverFit) {
    const elemRatio = rectW / rectH;
    const streamRatio = cw / ch;
    let displayW = rectW, displayH = rectH, offsetX = 0, offsetY = 0;
    if (!isCoverFit) {
      if (elemRatio > streamRatio) {
        displayH = rectH;
        displayW = rectH * streamRatio;
        offsetX = (rectW - displayW) / 2;
      } else {
        displayW = rectW;
        displayH = rectW / streamRatio;
        offsetY = (rectH - displayH) / 2;
      }
    }
    return {
      u: Math.max(0, Math.min(1, (clickX - offsetX) / displayW)),
      v: Math.max(0, Math.min(1, (clickY - offsetY) / displayH)),
    };
  }
  const centerFit = mapCoords(500, 300, 1000, 600, 500, 1000, false);
  assert.equal(centerFit.u, 0.5);
  assert.equal(centerFit.v, 0.5);
  const leftLetterbox = mapCoords(0, 300, 1000, 600, 500, 1000, false);
  assert.equal(leftLetterbox.u, 0);
  const fillCenter = mapCoords(500, 300, 1000, 600, 500, 1000, true);
  assert.equal(fillCenter.u, 0.5);
  assert.equal(fillCenter.v, 0.5);
});
