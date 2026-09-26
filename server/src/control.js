const { spawn, execSync } = require("child_process");

class DeviceController {
  constructor() {
    this.adbProcess = null;
    this.screenWidth = 1080;
    this.screenHeight = 2400;
    this.reconnectTimer = null;
    this.deviceSerial = null;
    this.initAdb();
  }

  detectDevice() {
    if (process.env.ANDROID_SERIAL) {
      return process.env.ANDROID_SERIAL;
    }
    try {
      const out = execSync("adb devices", { encoding: "utf-8" });
      const lines = out.split("\n")
        .map(l => l.trim())
        .filter(l => l && !l.startsWith("List of") && l.includes("device"));

      if (lines.length === 0) {
        const wirelessIp = process.env.WIRELESS_ADB_IP || "192.168.1.3:5555";
        try {
          console.log(`[adb control] Attempting wireless adb connect to ${wirelessIp}...`);
          execSync(`adb connect ${wirelessIp}`, { timeout: 3000, encoding: "utf-8" });
          const retryOut = execSync("adb devices", { encoding: "utf-8" });
          const retryLines = retryOut.split("\n")
            .map(l => l.trim())
            .filter(l => l && !l.startsWith("List of") && l.includes("device"));
          if (retryLines.length > 0) {
            return retryLines[0].split(/\s+/)[0];
          }
        } catch (_) {}
        return null;
      }

      // Prefer physical USB cable connection if available
      const usb = lines.find(l => !l.includes(":5555"));
      if (usb) {
        return usb.split(/\s+/)[0];
      }
      return lines[0].split(/\s+/)[0];
    } catch (e) {
      console.warn("[adb control] Failed to query devices:", e.message);
      return null;
    }
  }

  initAdb() {
    clearTimeout(this.reconnectTimer);
    try {
      if (this.adbProcess) {
        try { this.adbProcess.kill(); } catch (_) {}
        this.adbProcess = null;
      }

      this.deviceSerial = this.detectDevice();
      const adbArgs = this.deviceSerial ? ["-s", this.deviceSerial, "shell"] : ["shell"];
      console.log(`[adb control] Connecting to device: ${this.deviceSerial || "default"} via adb ${adbArgs.join(" ")}`);

      this.adbProcess = spawn("adb", adbArgs);
      this.adbProcess.stdin.setEncoding("utf-8");

      this.adbProcess.stdin.on("error", (err) => {
        // Prevent unhandled EPIPE crash when device disconnects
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
        }
      });

      this.adbProcess.stderr.on("data", (data) => {
        const msg = data.toString().trim();
        if (msg) console.warn(`[adb stderr] ${msg}`);
      });

      this.adbProcess.on("exit", (code) => {
        this.adbProcess = null;
        // Exponential/delayed restart when device is temporarily disconnected
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this.initAdb(), 3000);
      });

      // Query screen resolution on startup
      if (this.adbProcess.stdin.writable) {
        this.adbProcess.stdin.write("wm size\n", () => {});
      }
    } catch (err) {
      console.error("[adb control] Failed to initialize adb shell:", err.message);
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.initAdb(), 3000);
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
    } else {
      console.warn("[adb control] adb stdin not writable, reconnecting...");
      if (!this.reconnectTimer) {
        this.initAdb();
      }
    }
  }

  tap(u, v) {
    const x = Math.max(0, Math.min(this.screenWidth, Math.round(u * this.screenWidth)));
    const y = Math.max(0, Math.min(this.screenHeight, Math.round(v * this.screenHeight)));
    this.send(`input tap ${x} ${y}`);
  }

  swipe(u1, v1, u2, v2, durationMs = 250) {
    const x1 = Math.max(0, Math.min(this.screenWidth, Math.round(u1 * this.screenWidth)));
    const y1 = Math.max(0, Math.min(this.screenHeight, Math.round(v1 * this.screenHeight)));
    const x2 = Math.max(0, Math.min(this.screenWidth, Math.round(u2 * this.screenWidth)));
    const y2 = Math.max(0, Math.min(this.screenHeight, Math.round(v2 * this.screenHeight)));
    const duration = Math.max(50, Math.min(2000, Math.round(durationMs)));
    this.send(`input swipe ${x1} ${y1} ${x2} ${y2} ${duration}`);
  }

  key(name) {
    const keyMap = {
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
    };
    const code = keyMap[name.toUpperCase()] || name;
    this.send(`input keyevent ${code}`);
  }

  text(str) {
    if (!str) return;
    const safeStr = str.replace(/ /g, "%s").replace(/([&|;<>()$`\\"'*?~=!])/g, "\\$1");
    this.send(`input text "${safeStr}"`);
  }

  notifications() {
    this.send("cmd statusbar expand-notifications");
  }

  collapseNotifications() {
    this.send("cmd statusbar collapse");
  }
}

module.exports = new DeviceController();
