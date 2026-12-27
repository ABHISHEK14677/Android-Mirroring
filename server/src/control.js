const { spawn, execFileSync } = require("child_process");

const KEY_MAP = Object.freeze({
  BACK: 4,
  HOME: 3,
  RECENTS: 187,
  POWER: 26,
  WAKEUP: 224,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  ENTER: 66,
  DEL: 67,
  TAB: 61,
  ESCAPE: 111,
});

const SERIAL_RE = /^[a-zA-Z0-9._:\-]+$/;
const MAX_TEXT_LENGTH = 500;

class DeviceController {
  constructor() {
    this.adbProcess = null;
    this.screenWidth = 1080;
    this.screenHeight = 2400;
    this.reconnectTimer = null;
    this.deviceSerial = null;
    this.isShuttingDown = false;
    this.initAdb();
  }

  detectDevice() {
    if (process.env.ANDROID_SERIAL && SERIAL_RE.test(process.env.ANDROID_SERIAL)) {
      return process.env.ANDROID_SERIAL;
    }
    try {
      const out = execFileSync("adb", ["devices"], { encoding: "utf-8", timeout: 2500 });
      const lines = out.split("\n")
        .map(l => l.trim())
        .filter(l => l && !l.startsWith("List of") && /\bdevice$/.test(l));

      if (lines.length === 0) {
        const wirelessIp = process.env.WIRELESS_ADB_IP;
        if (wirelessIp && SERIAL_RE.test(wirelessIp)) {
          try {
            console.log(`[adb control] Attempting wireless adb connect to ${wirelessIp}...`);
            execFileSync("adb", ["connect", wirelessIp], { timeout: 3000, encoding: "utf-8" });
            const retryOut = execFileSync("adb", ["devices"], { encoding: "utf-8", timeout: 2500 });
            const retryLines = retryOut.split("\n")
              .map(l => l.trim())
              .filter(l => l && !l.startsWith("List of") && /\bdevice$/.test(l));
            if (retryLines.length > 0) {
              const serial = retryLines[0].split(/\s+/)[0];
              return SERIAL_RE.test(serial) ? serial : null;
            }
          } catch (_) {}
        }
        return null;
      }

      // Prefer physical USB cable connection if available
      const usb = lines.find(l => !l.includes(":5555"));
      const selected = (usb || lines[0]).split(/\s+/)[0];
      return SERIAL_RE.test(selected) ? selected : null;
    } catch (e) {
      if (e.code !== "ENOENT") {
        console.warn("[adb control] Failed to query devices:", e.message);
      }
      return null;
    }
  }

  initAdb() {
    clearTimeout(this.reconnectTimer);
    if (this.isShuttingDown) return;
    try {
      if (this.adbProcess) {
        try { this.adbProcess.kill(); } catch (_) {}
        this.adbProcess = null;
      }

      this.deviceSerial = this.detectDevice();
      if (!this.deviceSerial) {
        // Don't spam spawn errors if no ADB device is attached; retry quietly
        this.reconnectTimer = setTimeout(() => this.initAdb(), 8000);
        return;
      }

      const adbArgs = ["-s", this.deviceSerial, "shell"];
      console.log(`[adb control] Connecting to device: ${this.deviceSerial} via adb ${adbArgs.join(" ")}`);

      this.adbProcess = spawn("adb", adbArgs);
      this.adbProcess.stdin.setEncoding("utf-8");

      this.adbProcess.stdin.on("error", (err) => {
        console.warn("[adb stdin warning]", err.message);
      });

      this.adbProcess.on("error", (err) => {
        console.warn("[adb process error]", err.message);
      });

      let buffer = "";
      this.adbProcess.stdout.on("data", (data) => {
        buffer += data.toString();
        const match = buffer.match(/(?:Physical|Override)\s*size:\s*(\d+)x(\d+)/i);
        if (match) {
          this.screenWidth = parseInt(match[1], 10);
          this.screenHeight = parseInt(match[2], 10);
          console.log(`[adb control] Detected device resolution: ${this.screenWidth}x${this.screenHeight}`);
          buffer = "";
        } else if (buffer.length > 4096) {
          buffer = buffer.slice(-512);
        }
      });

      this.adbProcess.stderr.on("data", (data) => {
        const msg = data.toString().trim();
        if (msg) console.warn(`[adb stderr] ${msg}`);
      });

      this.adbProcess.on("exit", () => {
        this.adbProcess = null;
        if (!this.isShuttingDown) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => this.initAdb(), 4000);
        }
      });

      if (this.adbProcess.stdin.writable) {
        this.adbProcess.stdin.write("wm size\n", () => {});
      }
    } catch (err) {
      console.error("[adb control] Failed to initialize adb shell:", err.message);
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.initAdb(), 5000);
    }
  }

  send(command) {
    if (this.adbProcess && this.adbProcess.stdin && this.adbProcess.stdin.writable) {
      try {
        this.adbProcess.stdin.write(`${command}\n`, (err) => {
          if (err) console.warn("[adb write callback error]", err.message);
        });
      } catch (err) {
        console.warn("[adb write catch]", err.message);
      }
    }
  }

  tap(u, v) {
    if (!Number.isFinite(u) || !Number.isFinite(v)) return;
    const x = Math.max(0, Math.min(this.screenWidth, Math.round(u * this.screenWidth)));
    const y = Math.max(0, Math.min(this.screenHeight, Math.round(v * this.screenHeight)));
    this.send(`input tap ${x} ${y}`);
  }

  swipe(u1, v1, u2, v2, durationMs = 250) {
    if (!Number.isFinite(u1) || !Number.isFinite(v1) || !Number.isFinite(u2) || !Number.isFinite(v2)) return;
    const x1 = Math.max(0, Math.min(this.screenWidth, Math.round(u1 * this.screenWidth)));
    const y1 = Math.max(0, Math.min(this.screenHeight, Math.round(v1 * this.screenHeight)));
    const x2 = Math.max(0, Math.min(this.screenWidth, Math.round(u2 * this.screenWidth)));
    const y2 = Math.max(0, Math.min(this.screenHeight, Math.round(v2 * this.screenHeight)));
    const dur = Number.isFinite(durationMs) ? durationMs : 250;
    const duration = Math.max(50, Math.min(2000, Math.round(dur)));
    this.send(`input swipe ${x1} ${y1} ${x2} ${y2} ${duration}`);
  }

  key(name) {
    if (name === undefined || name === null) return;
    const normalized = String(name).trim().toUpperCase();
    let code = KEY_MAP[normalized];
    if (code === undefined) {
      if (/^\d{1,3}$/.test(normalized)) {
        const parsed = Number(normalized);
        if (parsed >= 0 && parsed <= 400) {
          code = parsed;
        }
      }
    }
    if (code === undefined) {
      console.warn(`[adb control] Rejected invalid keyevent: ${normalized}`);
      return;
    }
    this.send(`input keyevent ${code}`);
  }

  text(str) {
    if (typeof str !== "string" || str.length === 0) return;
    const cleaned = str.replace(/[\r\n\0]/g, "").slice(0, MAX_TEXT_LENGTH);
    if (!cleaned) return;
    const safeStr = cleaned
      .replace(/\\/g, "\\\\")
      .replace(/ /g, "%s")
      .replace(/([&|;<>()$`"'*?~=!{}[\]#])/g, "\\$1");
    this.send(`input text "${safeStr}"`);
  }

  notifications() {
    this.send("cmd statusbar expand-notifications");
  }

  collapseNotifications() {
    this.send("cmd statusbar collapse");
  }

  refreshResolution() {
    this.send("wm size");
  }

  destroy() {
    this.isShuttingDown = true;
    clearTimeout(this.reconnectTimer);
    if (this.adbProcess) {
      try { this.adbProcess.kill(); } catch (_) {}
      this.adbProcess = null;
    }
  }
}

module.exports = new DeviceController();
