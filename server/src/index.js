require("dotenv").config();
const crypto = require("crypto");
const http = require("http");
const os = require("os");
const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");
const { WebSocketServer } = require("ws");
const QRCode = require("qrcode");
const { mintPairingToken, verifyToken, isValidDeviceId, sanitizeTtl } = require("./auth");
const pairing = require("./pairing");
const controller = require("./control");

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--host" || arg === "-H") && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg.startsWith("--host=")) {
      opts.host = arg.slice("--host=".length);
    } else if ((arg === "--port" || arg === "-p") && argv[i + 1]) {
      opts.port = argv[++i];
    } else if (arg.startsWith("--port=")) {
      opts.port = arg.slice("--port=".length);
    } else if (arg === "--no-open") {
      opts.noOpen = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--version" || arg === "-v") {
      opts.version = true;
    }
  }
  return opts;
}

const cliArgs = parseCliArgs(process.argv.slice(2));
if (cliArgs.help) {
  console.log(`Android Mirroring CLI

Usage:
  android-mirroring [options]

Options:
  -H, --host <addr>   Host interface to bind (default: 0.0.0.0, env: HOST)
  -p, --port <num>    Port to listen on (default: 8000, env: PORT)
  --no-open           Do not automatically open the dashboard in a browser
  -h, --help          Show this help message
  -v, --version       Show version number
`);
  process.exit(0);
}
if (cliArgs.version) {
  const pkg = require("../package.json");
  console.log(pkg.version || "1.0.0");
  process.exit(0);
}

const HOST = cliArgs.host || process.env.HOST || "0.0.0.0";
const rawPort = Number(cliArgs.port || process.env.PORT || 8000);
let PORT = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 8000;
const AUTO_OPEN = !cliArgs.noOpen && process.env.NO_OPEN !== "1";
const TTL = sanitizeTtl(process.env.TOKEN_TTL_SECONDS || 120);
const STARTED_AT = Date.now();
const SERIAL_RE = /^[a-zA-Z0-9._:\-]+$/;

function getLocalLanIp() {
  const envUrl = process.env.PUBLIC_WS_URL;
  if (envUrl && !envUrl.includes("YOUR_COMPUTER_LAN_IP") && !envUrl.includes("localhost") && !envUrl.includes("127.0.0.1")) {
    try {
      const parsed = new URL(envUrl);
      if (parsed.hostname) return parsed.hostname;
    } catch (_) {}
  }

  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === "IPv4" && !addr.internal) {
        const lower = name.toLowerCase();
        const priority = (lower.includes("wi-fi") || lower.includes("wifi") || lower.includes("wlan")) ? 0
          : (lower.includes("ethernet") || lower.includes("eth") || lower.includes("en")) ? 1
          : 2;
        candidates.push({ ip: addr.address, priority });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.length > 0 ? candidates[0].ip : "127.0.0.1";
}

function getAdbDevices() {
  try {
    const out = execFileSync("adb", ["devices", "-l"], { encoding: "utf-8", timeout: 2500 });
    const lines = out.split("\n")
      .map(l => l.trim())
      .filter(l => l && !l.startsWith("List of") && /\bdevice\b/.test(l) && !/\boffline\b|\bunauthorized\b/.test(l));
    return lines.map(line => {
      const parts = line.split(/\s+/);
      const serial = parts[0];
      const isUsb = !serial.includes(":5555");
      const modelMatch = line.match(/model:(\S+)/);
      return {
        serial,
        isUsb,
        model: modelMatch ? modelMatch[1] : "Android",
        raw: line,
      };
    });
  } catch (_) {
    return [];
  }
}

function triggerUsbStream(deviceId) {
  if (!isValidDeviceId(deviceId)) {
    throw new Error("Invalid deviceId format");
  }
  const devices = getAdbDevices();
  const usb = devices.find(d => d.isUsb) || devices[0];
  if (!usb || !SERIAL_RE.test(usb.serial)) {
    throw new Error("No ADB device found. Ensure USB debugging is enabled on your phone and the USB cable is plugged in.");
  }
  const serial = usb.serial;

  try {
    execFileSync("adb", ["-s", serial, "reverse", `tcp:${PORT}`, `tcp:${PORT}`], { timeout: 3000 });
  } catch (e) {
    console.warn("[USB reverse warning]", e.message);
  }

  const token = mintPairingToken(deviceId, TTL);
  const payload = `rsx://127.0.0.1:${PORT}?t=${token}&d=${encodeURIComponent(deviceId)}`;

  execFileSync(
    "adb",
    [
      "-s", serial,
      "shell", "am", "start",
      "-n", "com.example.screensharing/.MainActivity",
      "-f", "0x10000000",
      "--es", "qr_url", payload,
    ],
    { timeout: 4000 }
  );

  return { serial, model: usb.model, token, payload, deviceId };
}

function isPrivateOrLocalHost(hostname) {
  if (!hostname) return false;
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = h.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return /^[a-zA-Z0-9._:\-]+$/.test(h);
}

function resolveWsHost(queryHost, reqHost) {
  if (queryHost && queryHost !== "localhost" && queryHost !== "127.0.0.1" && isPrivateOrLocalHost(queryHost.split(":")[0])) {
    return queryHost.includes(":") ? queryHost : `${queryHost}:${PORT}`;
  }
  if (reqHost && !reqHost.startsWith("localhost") && !reqHost.startsWith("127.0.0.1") && isPrivateOrLocalHost(reqHost.split(":")[0])) {
    return reqHost;
  }
  return `${getLocalLanIp()}:${PORT}`;
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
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
  ".webp": "image/webp",
};

const DASHBOARD_DIR = path.resolve(__dirname, "../../dashboard");

const server = http.createServer(async (req, res) => {
  // Allow CORS from localhost and local network IP addresses (192.168.x.x, 10.x.x.x, 172.16-31.x.x)
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).hostname;
      if (isPrivateOrLocalHost(originHost)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      } else {
        res.setHeader("Access-Control-Allow-Origin", "*");
      }
    } catch {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  let parsed;
  try {
    parsed = new URL(req.url || "/", "http://x");
  } catch {
    return sendJson(res, 400, { error: "Invalid request URL" });
  }
  const pathname = parsed.pathname;

  // GET /health -> lightweight health check
  if (pathname === "/health") {
    return sendJson(res, 200, {
      status: "ok",
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      activeSessions: pairing.getSessionStats().length,
    });
  }

  // GET /api/info -> server network info for dashboard auto-config
  if (pathname === "/api/info") {
    const lanIp = getLocalLanIp();
    return sendJson(res, 200, {
      host: HOST,
      lanIp,
      port: PORT,
      ttl: TTL,
      localUrl: `http://127.0.0.1:${PORT}`,
      networkUrl: `http://${lanIp}:${PORT}`,
      wsHost: `${lanIp}:${PORT}`,
      publicWsUrl: process.env.PUBLIC_WS_URL || `ws://${lanIp}:${PORT}/ws`,
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      sessions: pairing.getSessionStats(),
    });
  }

  // GET /api/sessions -> active session summary (no tokens leaked)
  if (pathname === "/api/sessions") {
    return sendJson(res, 200, { sessions: pairing.getSessionStats() });
  }

  // GET /api/usb/status -> { connected, device, devices }
  if (pathname === "/api/usb/status") {
    try {
      const devices = getAdbDevices();
      const usb = devices.find(d => d.isUsb) || (devices.length > 0 ? devices[0] : null);
      return sendJson(res, 200, {
        connected: Boolean(usb),
        device: usb || null,
        devices,
      });
    } catch (err) {
      return sendJson(res, 500, { connected: false, error: err.message });
    }
  }

  // GET or POST /api/usb/connect?d=device-01 -> Auto-connect via USB without scanning
  if (pathname === "/api/usb/connect") {
    try {
      const rawId = parsed.searchParams.get("d");
      const deviceId = rawId || `device-${crypto.randomBytes(3).toString("hex")}`;
      if (!isValidDeviceId(deviceId)) {
        return sendJson(res, 400, { success: false, error: "Invalid deviceId" });
      }
      const result = triggerUsbStream(deviceId);
      return sendJson(res, 200, { success: true, ...result });
    } catch (err) {
      console.warn("[USB Auto-Connect error]", err.message);
      return sendJson(res, 400, { success: false, error: err.message });
    }
  }

  // GET /pair?d=device-01&h=<host> -> { deviceId, token, payload, qrDataUrl, ttl, host }
  if (pathname === "/pair") {
    try {
      const rawId = parsed.searchParams.get("d");
      const deviceId = rawId || `device-${crypto.randomBytes(3).toString("hex")}`;
      if (!isValidDeviceId(deviceId)) {
        return sendJson(res, 400, { error: "Invalid deviceId. Use 1-64 alphanumeric, ., _, or - characters." });
      }
      const token = mintPairingToken(deviceId, TTL);
      const wsHost = resolveWsHost(parsed.searchParams.get("h"), req.headers.host);
      const payload = `rsx://${wsHost}?t=${token}&d=${encodeURIComponent(deviceId)}`;
      const qrDataUrl = await QRCode.toDataURL(payload, {
        errorCorrectionLevel: "M",
        width: 560,
        margin: 2,
        color: { dark: "#000000", light: "#ffffff" },
      });
      return sendJson(res, 200, { deviceId, token, payload, qrDataUrl, ttl: TTL, host: wsHost });
    } catch (err) {
      console.error("Pairing endpoint error:", err);
      return sendJson(res, 500, { error: "Failed to generate pairing token" });
    }
  }

  // Static file serving from dashboard directory
  if (req.method === "GET" || req.method === "HEAD") {
    try {
      const reqPath = (pathname === "/" || pathname === "") ? "index.html" : pathname.replace(/^\/+/, "");
      const filePath = path.resolve(DASHBOARD_DIR, reqPath);
      const rel = path.relative(DASHBOARD_DIR, filePath);
      if (!rel.startsWith("..") && !path.isAbsolute(rel) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": contentType });
        if (req.method === "HEAD") {
          return res.end();
        }
        fs.createReadStream(filePath).pipe(res);
        return;
      }
    } catch (_) {
      // fall through to 404
    }
  }

  res.writeHead(404);
  res.end();
});

const wss = new WebSocketServer({ server, maxPayload: 4 * 1024 * 1024 });
// Prevent ws from re-throwing server EADDRINUSE before server.on("error") handles port fallback
wss.on("error", (err) => {
  if (err && err.code !== "EADDRINUSE") {
    console.warn("[ws server error]", err.message);
  }
});

// WebSocket keep-alive heartbeat: prune dead sockets after ~30 seconds of silence
const heartbeatInterval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.readyState !== 1) return;
    if (ws.isAlive === false) {
      ws.missedPings = (ws.missedPings || 0) + 1;
      if (ws.missedPings >= 3) {
        console.log("[ws] terminating dead socket (30s inactivity)");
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

  let url;
  try {
    url = new URL(req.url || "/", "http://x");
  } catch {
    ws.close(4000, "invalid url");
    return;
  }

  const role = url.searchParams.get("role");
  const deviceId = url.searchParams.get("d");
  const token = url.searchParams.get("t");

  const decoded = token ? verifyToken(token) : null;
  if (!isValidDeviceId(deviceId) || !token || !decoded || decoded.d !== deviceId) {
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
        try {
          const msg = JSON.parse(data.toString());
          pairing.forwardToViewers(deviceId, msg);
        } catch (_) {}
      }
    } else if (role === "viewer" && !isBinary) {
      try {
        const msg = JSON.parse(data.toString());
        if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

        if (msg.type === "offer" || msg.type === "answer" || msg.type === "candidate" || msg.type.startsWith("webrtc") || msg.type === "config") {
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "tap") {
          controller.tap(Number(msg.x), Number(msg.y));
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "swipe") {
          controller.swipe(Number(msg.x1), Number(msg.y1), Number(msg.x2), Number(msg.y2), Number(msg.duration || 250));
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
        } else if (msg.type === "collapse-notifications") {
          controller.collapseNotifications();
          pairing.forwardToDevice(deviceId, msg);
        } else if (msg.type === "ping") {
          try {
            ws.send(JSON.stringify({ type: "pong", t: msg.t || Date.now() }));
          } catch (_) {}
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

function shutdown(signal) {
  console.log(`\n[server] Received ${signal}, shutting down gracefully...`);
  clearInterval(heartbeatInterval);
  controller.destroy();
  wss.clients.forEach((ws) => {
    try { ws.close(1001, "server shutting down"); } catch (_) {}
  });
  wss.close(() => {
    server.close(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const { spawn } = require("child_process");

function openBrowser(url) {
  try {
    let cmd;
    let args;
    if (process.platform === "win32") {
      cmd = "cmd";
      args = ["/c", "start", "", url];
    } else if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else {
      cmd = "xdg-open";
      args = [url];
    }
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch (_) {}
}

const detectedLanIp = getLocalLanIp();
let portAttempts = 0;
const MAX_PORT_ATTEMPTS = 10;

function startListening(port) {
  PORT = port;
  server.listen(PORT, HOST, () => {
    const localUrl = `http://127.0.0.1:${PORT}`;
    const networkUrl = `http://${detectedLanIp}:${PORT}`;
    console.log("Android Mirroring relay server started (zero-config mode)");
    console.log(`  Binding:      ${HOST}:${PORT}`);
    console.log(`  Local URL:    ${localUrl}`);
    console.log(`  Network URL:  ${networkUrl}`);
    console.log(`  Pairing API:  ${networkUrl}/pair?d=device-01`);
    console.log(`  Health API:   ${localUrl}/health`);
    if (AUTO_OPEN) {
      openBrowser(localUrl);
    }
  });
}

server.on("error", (err) => {
  if (err.code === "EADDRINUSE" && portAttempts < MAX_PORT_ATTEMPTS) {
    portAttempts++;
    const nextPort = PORT + 1;
    console.warn(`[server] Port ${PORT} is already in use; automatically switching to ${nextPort}...`);
    startListening(nextPort);
  } else {
    console.error("[server] Failed to start:", err.message);
    process.exit(1);
  }
});

startListening(PORT);
