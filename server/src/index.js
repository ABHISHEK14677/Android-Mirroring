require("dotenv").config();
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const fs = require("fs");
const { WebSocketServer } = require("ws");
const QRCode = require("qrcode");
const { mintPairingToken, verifyToken } = require("./auth");
const pairing = require("./pairing");

const PORT = Number(process.env.PORT || 8443);
const TTL = Number(process.env.TOKEN_TTL_SECONDS || 120);
const PUBLIC_WS_URL = process.env.PUBLIC_WS_URL || `wss://localhost:${PORT}/ws`;

const { execSync } = require("child_process");
const controller = require("./control");

function getAdbDevices() {
  try {
    const out = execSync("adb devices -l", { encoding: "utf-8", timeout: 2500 });
    const lines = out.split("\n")
      .map(l => l.trim())
      .filter(l => l && !l.startsWith("List of") && l.includes("device"));
    return lines.map(line => {
      const parts = line.split(/\s+/);
      const serial = parts[0];
      const isUsb = !serial.includes(":5555");
      const modelMatch = line.match(/model:(\S+)/);
      return {
        serial,
        isUsb,
        model: modelMatch ? modelMatch[1] : "Android",
        raw: line
      };
    });
  } catch (_) {
    return [];
  }
}

function triggerUsbStream(deviceId) {
  const devices = getAdbDevices();
  const usb = devices.find(d => d.isUsb) || devices[0];
  if (!usb) {
    throw new Error("No ADB device found. Ensure USB debugging is enabled on your phone and the USB cable is plugged in.");
  }
  const serial = usb.serial;
  // Reverse tunnel port 8443
  try {
    execSync(`adb -s ${serial} reverse tcp:${PORT} tcp:${PORT}`, { timeout: 3000 });
  } catch (e) {
    console.warn("[USB reverse warning]", e.message);
  }

  const token = mintPairingToken(deviceId, TTL);
  const payload = `rsx://127.0.0.1:${PORT}?t=${token}&d=${deviceId}`;

  // Launch app with USB payload directly to trigger streaming prompt
  execSync(
    `adb -s ${serial} shell am start -n com.example.screensharing/.MainActivity -f 0x10000000 --es "qr_url" "${payload}"`,
    { timeout: 4000 }
  );

  // Note: We do NOT auto-click the dialog, so the user can choose whether to share
  // "Entire screen" or "Share one app" directly on their device screen!

  return { serial, model: usb.model, token, payload, deviceId };
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp"
};

const DASHBOARD_DIR = path.resolve(__dirname, "../../dashboard");

const server = http.createServer(async (req, res) => {
  // CORS for dashboard
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  // GET /api/usb/status -> { connected, device, devices }
  if (req.url?.startsWith("/api/usb/status")) {
    try {
      const devices = getAdbDevices();
      const usb = devices.find(d => d.isUsb) || (devices.length > 0 ? devices[0] : null);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({
        connected: !!usb,
        device: usb || null,
        devices
      }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ connected: false, error: err.message }));
    }
  }

  // GET or POST /api/usb/connect?d=device-01 -> Auto-connect via USB without scanning
  if (req.url?.startsWith("/api/usb/connect")) {
    try {
      const url = new URL(req.url, "http://x");
      const deviceId = url.searchParams.get("d") || `device-${crypto.randomBytes(3).toString("hex")}`;
      const result = triggerUsbStream(deviceId);
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ success: true, ...result }));
    } catch (err) {
      console.warn("[USB Auto-Connect error]", err.message);
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ success: false, error: err.message }));
    }
  }

  // GET /pair?d=device-01&h=192.168.1.12  -> { url, qrDataUrl }
  if (req.url?.startsWith("/pair")) {
    try {
      const url = new URL(req.url, "http://x");
      const deviceId = url.searchParams.get("d") || `device-${crypto.randomBytes(3).toString("hex")}`;
      const token = mintPairingToken(deviceId, TTL);
      const queryHost = url.searchParams.get("h");
      let wsHost;
      if (queryHost && queryHost !== "localhost") {
        wsHost = queryHost.includes(":") ? queryHost : `${queryHost}:${PORT}`;
      } else if (req.headers.host && !req.headers.host.startsWith("localhost") && !req.headers.host.startsWith("127.0.0.1")) {
        wsHost = req.headers.host;
      } else {
        wsHost = "192.168.1.12:8443";
      }
      const payload = `rsx://${wsHost}?t=${token}&d=${deviceId}`;
      const qrDataUrl = await QRCode.toDataURL(payload, {
        errorCorrectionLevel: "M", width: 560, margin: 2,
        color: { dark: "#000000", light: "#ffffff" },
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ deviceId, token, payload, qrDataUrl, ttl: TTL, host: wsHost }));
    } catch (err) {
      console.error("Pairing endpoint error:", err);
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "Failed to generate pairing token" }));
    }
  }

  // Static file serving from dashboard directory
  if (req.method === "GET" || req.method === "HEAD") {
    try {
      const parsed = new URL(req.url, "http://x");
      let reqPath = parsed.pathname;
      if (reqPath === "/" || reqPath === "") reqPath = "/index.html";
      const filePath = path.join(DASHBOARD_DIR, reqPath);
      // prevent directory traversal outside DASHBOARD_DIR
      if (filePath.startsWith(DASHBOARD_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": contentType });
        if (req.method === "HEAD") {
          return res.end();
        }
        fs.createReadStream(filePath).pipe(res);
        return;
      }
    } catch (e) {
      // ignore, fall through to 404
    }
  }

  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server });

// WebSocket keep-alive heartbeat: only prune connections after 30 seconds of total silence
const heartbeatInterval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.readyState !== 1) return;
    if (ws.isAlive === false) {
      ws.missedPings = (ws.missedPings || 0) + 1;
      if (ws.missedPings >= 3) {
        console.log("[ws] terminating truly dead socket (30s inactivity)");
        return ws.terminate();
      }
    } else {
      ws.missedPings = 0;
    }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) {}
  });
}, 10000);

wss.on("close", () => clearInterval(heartbeatInterval));

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.missedPings = 0;
  ws.on("pong", () => {
    ws.isAlive = true;
    ws.missedPings = 0;
  });

  const url = new URL(req.url, "http://x");
  const role = url.searchParams.get("role");
  const deviceId = url.searchParams.get("d");
  const token = url.searchParams.get("t");

  const decoded = token ? verifyToken(token) : null;
  if (!deviceId || !token || !decoded || decoded.d !== deviceId) {
    ws.close(4001, "invalid or expired token");
    return;
  }

  if (role === "device") {
    if (!pairing.registerDevice(deviceId, ws)) {
      ws.close(4002, "device slot already taken");
      return;
    }
    console.log(`[+] device connected: ${deviceId}`);
    pairing.forwardToViewers(deviceId, { type: "device-connected", deviceId, timestamp: Date.now() });
  } else if (role === "viewer") {
    if (!pairing.registerViewer(deviceId, ws)) {
      ws.close(4003, "viewer limit reached");
      return;
    }
    console.log(`[+] viewer connected: ${deviceId}`);
    const s = pairing.getSession(deviceId);
    if (s && s.device && s.device.readyState === 1) {
      ws.send(JSON.stringify({ type: "device-connected", deviceId, timestamp: Date.now() }));
    }
  } else {
    ws.close(4000, "unknown role");
    return;
  }

  let frameCount = 0;
  ws.on("message", (data, isBinary) => {
    ws.isAlive = true;
    ws.missedPings = 0;
    if (role === "device") {
      if (isBinary) {
        const delivered = pairing.forward(deviceId, data);
        frameCount++;
        if (frameCount % 300 === 1) {
          console.log(`[relay] ${deviceId}: forwarded frame #${frameCount} (delivered to ${delivered} viewer(s))`);
        }
      } else {
        // Forward WebRTC signaling (offer/answer/candidate) or metadata to viewers
        try {
          const msg = JSON.parse(data.toString());
          pairing.forwardToViewers(deviceId, msg);
        } catch (_) {}
      }
    } else if (role === "viewer" && !isBinary) {
      try {
        const msg = JSON.parse(data.toString());
        // Handle WebRTC signaling or viewer-to-device control
        if (msg.type === "offer" || msg.type === "answer" || msg.type === "candidate" || msg.type?.startsWith("webrtc")) {
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "tap") {
          controller.tap(msg.x, msg.y);
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "swipe") {
          controller.swipe(msg.x1, msg.y1, msg.x2, msg.y2, msg.duration || 250);
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "key") {
          controller.key(msg.key);
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "text") {
          controller.text(msg.text);
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "notifications") {
          controller.notifications();
          pairing.forwardToDevice(deviceId, msg);
        }
      } catch (err) {
        console.error("Failed to parse viewer control msg:", err.message);
      }
    }
  });

  ws.on("close", () => {
    pairing.removeSocket(deviceId, ws);
    console.log(`[-] ${role} disconnected: ${deviceId}`);
    if (role === "device") {
      pairing.forwardToViewers(deviceId, { type: "device-disconnected", deviceId, timestamp: Date.now() });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Relay listening on :${PORT}`);
  console.log(`Pairing endpoint:   http://localhost:${PORT}/pair?d=device-01`);
  console.log(`Dashboard served:   http://localhost:${PORT}/`);
});

