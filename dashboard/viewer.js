/**
 * Android Mirroring — Pairing Overlay & Live Mirroring Dashboard Engine
 * State Machine: IDLE -> PAIRING -> CONNECTING -> CONNECTED -> RECONNECTING -> DISCONNECTED
 * Recoverable/Terminal: EXPIRED, ERROR, CANCELLED
 */
(function () {
  "use strict";

  // ---------- DOM Elements ----------
  const el = (id) => document.getElementById(id);
  const qrOverlay = el("qrOverlay");
  const qrContainer = el("qrContainer");
  const pairingStatusBadge = el("pairingStatusBadge");
  const qrBadgeText = el("qrBadgeText");
  const ttlCountdown = el("ttlCountdown");
  const pairingWarning = el("pairingWarning");
  const wifiSection = el("wifiSection");
  const pairUriPreview = el("pairUriPreview");
  const btnCopyPairUrl = el("btnCopyPairUrl");
  const btnHostLan = el("btnHostLan");
  const btnHostUsb = el("btnHostUsb");
  const usbAutoCard = el("usbAutoCard");
  const usbDeviceTitle = el("usbDeviceTitle");
  const usbDeviceSubtitle = el("usbDeviceSubtitle");
  const usbDeviceSelect = el("usbDeviceSelect");
  const btnUsbRescan = el("btnUsbRescan");
  const btnUsbConnectNow = el("btnUsbConnectNow");
  const deviceIdInput = el("deviceIdInput");
  const btnRefreshQr = el("btnRefreshQr");
  const btnCancelPairing = el("btnCancelPairing");
  const btnHelpPairing = el("btnHelpPairing");
  const btnReturnToMirror = el("btnReturnToMirror");
  const deviceTag = el("deviceTag");
  const hostTag = el("hostTag");
  const portTag = el("portTag");
  const transportTag = el("transportTag");
  const serverTag = el("serverTag");
  const expiryTag = el("expiryTag");

  const separateScreenWrapper = el("separateScreenWrapper");
  const hudStatusBadge = el("hudStatusBadge");
  const hudStatusText = el("hudStatusText");
  const screenTitleLabel = el("screenTitleLabel");
  const fpsMetric = el("fpsMetric");
  const resMetric = el("resMetric");
  const latencyMetric = el("latencyMetric");
  const protocolBadge = el("protocolBadge");
  const btnPopoutWindow = el("btnPopoutWindow");
  const fitModeBtn = el("fitModeBtn");
  const fullscreenBtn = el("fullscreenBtn");
  const btnShortcuts = el("btnShortcuts");
  const toggleQrBtn = el("toggleQrBtn");
  const btnDisconnectScreen = el("btnDisconnectScreen");
  const displayWrapper = el("displayWrapper");
  const remoteVideo = el("remoteVideo");
  const screenCanvas = el("screenCanvas");
  const viewportOverlay = el("viewportOverlay");
  const viewportOverlayTitle = el("viewportOverlayTitle");
  const viewportOverlayDetail = el("viewportOverlayDetail");

  const navBackBtn = el("navBackBtn");
  const navHomeBtn = el("navHomeBtn");
  const navRecentsBtn = el("navRecentsBtn");
  const navPowerBtn = el("navPowerBtn");
  const navNotifBtn = el("navNotifBtn");
  const btnScreenshot = el("btnScreenshot");
  const qualitySelect = el("qualitySelect");
  const quickTypeInput = el("quickTypeInput");
  const quickSendBtn = el("quickSendBtn");

  const shortcutsModal = el("shortcutsModal");
  const closeShortcutsBtn = el("closeShortcutsBtn");
  const toastMessage = el("toastMessage");

  // ---------- Environment ----------
  const urlParams = new URLSearchParams(window.location.search);
  const relayHost = window.location.hostname || "localhost";
  const relayPort = window.location.port ? Number(window.location.port) : 8000;
  const isHttps = window.location.protocol === "https:";
  const relayHttp = `${isHttps ? "https:" : "http:"}//${relayHost}:${relayPort}`;
  const relayWs = `${isHttps ? "wss:" : "ws:"}//${relayHost}:${relayPort}`;

  let deviceId = sanitizeDeviceId(urlParams.get("d") || "device-01") || "device-01";
  let detectedLanIp = null;
  let serverPort = relayPort;
  let selectedTransport = "wifi"; // 'wifi' | 'usb'
  let appState = "IDLE";          // IDLE | PAIRING | CONNECTING | CONNECTED | RECONNECTING | DISCONNECTED | EXPIRED | ERROR | CANCELLED
  let activeSessionId = null;
  let activeToken = null;
  let activePayload = "";
  let sessionExpiresAt = 0;
  let isStreamActive = false;
  let activeMode = "canvas";
  let isCoverFit = false;
  let notifExpanded = false;
  let pairingInFlight = false;
  let manualDisconnect = false;

  // Timers & handles
  let ws = null;
  let peerConnection = null;
  let dataChannel = null;
  let ttlTimer = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let usbPollTimer = null;
  let toastTimer = null;
  let reconnectAttempts = 0;

  // Telemetry
  let frameCount = 0;
  let lastFpsTimestamp = performance.now();
  let contentWidth = 0;
  let contentHeight = 0;
  let lastRttMs = null;

  const ctx = screenCanvas.getContext("2d", { alpha: false, desynchronized: true });
  if (ctx) ctx.imageSmoothingEnabled = false;

  // ---------- Helpers ----------
  function sanitizeDeviceId(raw) {
    return String(raw || "").trim().replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
  }

  function showToast(text, duration = 2600) {
    if (!toastMessage) return;
    toastMessage.textContent = text;
    toastMessage.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastMessage.classList.remove("show"), duration);
  }

  function setWarning(text, isError = false) {
    if (!pairingWarning) return;
    if (!text) {
      pairingWarning.classList.remove("visible", "error");
      pairingWarning.textContent = "";
      return;
    }
    pairingWarning.textContent = text;
    pairingWarning.classList.add("visible");
    pairingWarning.classList.toggle("error", isError);
  }

  function setState(nextState, detailText = "") {
    appState = nextState;
    const badgeMap = {
      IDLE:         ["badge-info", "WAITING"],
      PAIRING:      ["badge-info", "PAIRING"],
      CONNECTING:   ["badge-warn", "CONNECTING"],
      CONNECTED:    ["badge-ok",   "CONNECTED"],
      RECONNECTING: ["badge-warn", "RECONNECTING"],
      DISCONNECTED: ["badge-err",  "DISCONNECTED"],
      EXPIRED:      ["badge-warn", "EXPIRED"],
      ERROR:        ["badge-err",  "ERROR"],
      CANCELLED:    ["badge-err",  "CANCELLED"],
    };
    const [cls, label] = badgeMap[nextState] || ["badge-info", nextState];
    pairingStatusBadge.className = `badge ${cls}`;
    qrBadgeText.textContent = label;

    if (nextState === "CONNECTED") {
      hudStatusBadge.className = "badge badge-ok";
      hudStatusText.textContent = "LIVE";
      viewportOverlay.classList.remove("visible");
    } else if (nextState === "RECONNECTING") {
      hudStatusBadge.className = "badge badge-warn";
      hudStatusText.textContent = "RECONNECTING";
      viewportOverlayTitle.textContent = "Reconnecting stream…";
      viewportOverlayDetail.textContent = detailText || "Attempting to restore the connection.";
      viewportOverlay.classList.add("visible");
    } else if (nextState === "ERROR" || nextState === "DISCONNECTED") {
      hudStatusBadge.className = "badge badge-err";
      hudStatusText.textContent = label;
      if (isStreamActive) {
        viewportOverlayTitle.textContent = label;
        viewportOverlayDetail.textContent = detailText || "Connection lost.";
        viewportOverlay.classList.add("visible");
      }
    }
  }

  function updateFooter() {
    deviceTag.textContent = deviceId || "—";
    screenTitleLabel.textContent = deviceId || "—";
    hostTag.textContent = selectedTransport === "usb" ? "127.0.0.1" : (detectedLanIp || relayHost || "—");
    portTag.textContent = String(serverPort);
    transportTag.textContent = selectedTransport === "usb" ? "USB (ADB)" : "Wi-Fi (LAN)";
    if (sessionExpiresAt > 0) {
      const d = new Date(sessionExpiresAt);
      expiryTag.textContent = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } else {
      expiryTag.textContent = "—";
    }
  }

  function resetTelemetry() {
    fpsMetric.textContent = "— FPS";
    resMetric.textContent = "—";
    latencyMetric.textContent = "— ms";
    contentWidth = 0;
    contentHeight = 0;
    lastRttMs = null;
    frameCount = 0;
    lastFpsTimestamp = performance.now();
  }

  // ---------- Server Info ----------
  async function loadServerInfo() {
    try {
      const res = await fetch(`${relayHttp}/api/info?_=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();
      if (info.lanIp) detectedLanIp = info.lanIp;
      if (info.port) serverPort = info.port;
      serverTag.textContent = "Online";
      serverTag.style.color = "var(--success)";
      updateFooter();
      return info;
    } catch {
      serverTag.textContent = "Offline";
      serverTag.style.color = "var(--danger)";
      updateFooter();
      return null;
    }
  }

  // ---------- Pairing Lifecycle ----------
  function startTtlCountdown() {
    clearInterval(ttlTimer);
    ttlTimer = setInterval(() => {
      if (appState === "CONNECTED" || appState === "CANCELLED") {
        ttlCountdown.textContent = appState === "CONNECTED" ? "Active" : "—";
        return;
      }
      const left = Math.max(0, Math.ceil((sessionExpiresAt - Date.now()) / 1000));
      ttlCountdown.textContent = `${left}s`;
      if (left === 0 && appState !== "EXPIRED") {
        clearInterval(ttlTimer);
        qrContainer.classList.add("expired");
        setState("EXPIRED");
        setWarning("Pairing QR code expired. Refresh to generate a new secure token.");
      }
    }, 1000);
  }

  async function createOrRefreshPairingSession({ forceNew = false } = {}) {
    if (pairingInFlight) return;
    const cleanedId = sanitizeDeviceId(deviceIdInput.value);
    if (!cleanedId) {
      setWarning("Enter a valid Device ID (1–64 letters, numbers, ., _, or -).", true);
      return;
    }
    deviceId = cleanedId;
    deviceIdInput.value = deviceId;

    pairingInFlight = true;
    btnRefreshQr.disabled = true;
    setWarning("");
    qrContainer.classList.remove("expired");
    setState("PAIRING");

    try {
      let data;
      const endpoint = (!forceNew && activeSessionId)
        ? `${relayHttp}/api/pairing/session/${encodeURIComponent(activeSessionId)}/refresh`
        : `${relayHttp}/api/pairing/session`;
      const body = JSON.stringify({
        deviceId,
        transport: selectedTransport,
        host: selectedTransport === "usb" ? "127.0.0.1" : (detectedLanIp || undefined),
      });

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      data = await res.json();

      activeSessionId = data.sessionId;
      activeToken = data.token;
      activePayload = data.payload || "";
      sessionExpiresAt = data.expiresAt || (Date.now() + (data.ttl || 120) * 1000);

      if (data.host && !data.host.startsWith("127.0.0.1")) {
        detectedLanIp = data.host.split(":")[0];
      }
      if (data.port) serverPort = data.port;

      pairUriPreview.textContent = activePayload || "—";
      pairUriPreview.title = activePayload;

      if (selectedTransport === "wifi") {
        if (window.QrGen && typeof window.QrGen.buildQr === "function") {
          window.QrGen.buildQr(qrContainer, activePayload, data.qrDataUrl);
        } else if (data.qrDataUrl) {
          qrContainer.innerHTML = `<img src="${data.qrDataUrl}" alt="Pairing QR code" />`;
        }
      }

      ttlCountdown.textContent = `${data.remainingSeconds ?? data.ttl ?? 120}s`;
      updateFooter();
      startTtlCountdown();

      if (!isStreamActive) {
        manualDisconnect = false;
        connectRelaySocket(activeToken);
      }
    } catch (err) {
      setState("ERROR");
      setWarning(err.message || "Failed to create pairing session.", true);
      qrContainer.innerHTML = `<span style="color:#b91c1c; font-size:0.82rem; text-align:center; padding:12px;">Unable to generate QR.<br/>Check server status.</span>`;
    } finally {
      pairingInFlight = false;
      btnRefreshQr.disabled = false;
    }
  }

  async function cancelPairingSession() {
    clearInterval(ttlTimer);
    clearInterval(usbPollTimer);
    const sid = activeSessionId;
    activeSessionId = null;
    activeToken = null;
    activePayload = "";
    sessionExpiresAt = 0;
    pairUriPreview.textContent = "—";
    qrContainer.classList.add("expired");
    if (ws && !isStreamActive) {
      try { ws.close(1000, "cancelled"); } catch (_) {}
      ws = null;
    }
    if (sid) {
      await fetch(`${relayHttp}/api/pairing/session/${encodeURIComponent(sid)}`, { method: "DELETE" }).catch(() => {});
    }
    setState("CANCELLED");
    setWarning("Pairing session cancelled. Click Refresh (R) to start a new session.");
    updateFooter();
  }

  // ---------- Transport Switching & USB ----------
  function switchTransport(transport) {
    if (selectedTransport === transport) return;
    selectedTransport = transport;
    setWarning("");

    const isWifi = transport === "wifi";
    btnHostLan.classList.toggle("active", isWifi);
    btnHostLan.setAttribute("aria-selected", String(isWifi));
    btnHostUsb.classList.toggle("active", !isWifi);
    btnHostUsb.setAttribute("aria-selected", String(!isWifi));

    wifiSection.style.display = isWifi ? "flex" : "none";
    usbAutoCard.classList.toggle("visible", !isWifi);

    // Clear stale QR/token visuals when switching transports
    activePayload = "";
    pairUriPreview.textContent = "—";
    updateFooter();

    if (isWifi) {
      clearInterval(usbPollTimer);
      createOrRefreshPairingSession({ forceNew: true });
    } else {
      scanUsbDevices();
      clearInterval(usbPollTimer);
      usbPollTimer = setInterval(scanUsbDevices, 4000);
    }
  }

  async function scanUsbDevices() {
    try {
      const res = await fetch(`${relayHttp}/api/devices?_=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const devices = Array.isArray(data.devices) ? data.devices : [];

      if (devices.length === 0) {
        usbDeviceTitle.textContent = "No ADB devices detected";
        usbDeviceSubtitle.textContent = "Enable USB Debugging on your Android device and plug in a USB cable.";
        usbDeviceSelect.style.display = "none";
        btnUsbConnectNow.disabled = true;
        return;
      }

      const authorized = devices.filter(d => d.authorized);
      usbDeviceSelect.innerHTML = "";
      for (const d of devices) {
        const opt = document.createElement("option");
        opt.value = d.serial;
        opt.textContent = `${d.model} (${d.serial}) — ${d.state.toUpperCase()}`;
        opt.disabled = !d.authorized;
        usbDeviceSelect.appendChild(opt);
      }
      usbDeviceSelect.style.display = "block";
      btnUsbConnectNow.disabled = authorized.length === 0;

      if (authorized.length === 0) {
        const unauth = devices.find(d => d.state === "unauthorized");
        if (unauth) {
          usbDeviceTitle.textContent = `Unauthorized: ${unauth.serial}`;
          usbDeviceSubtitle.textContent = "Unlock your phone and tap \"Allow USB debugging\", then click Rescan.";
        } else {
          usbDeviceTitle.textContent = "Device offline";
          usbDeviceSubtitle.textContent = "Unplug and reconnect the USB cable, then click Rescan.";
        }
      } else {
        usbDeviceTitle.textContent = `${authorized.length} authorized device${authorized.length > 1 ? "s" : ""} ready`;
        usbDeviceSubtitle.textContent = "Select your device and click Connect to establish an ADB reverse tunnel.";
        usbDeviceSelect.value = authorized[0].serial;
      }
    } catch {
      usbDeviceTitle.textContent = "Unable to query ADB devices";
      usbDeviceSubtitle.textContent = "Verify the relay server is running and ADB is installed.";
      btnUsbConnectNow.disabled = true;
    }
  }

  async function connectSelectedUsbDevice() {
    const serial = usbDeviceSelect.value;
    if (!serial) {
      setWarning("Select an authorized USB device first.", true);
      return;
    }
    const cleanedId = sanitizeDeviceId(deviceIdInput.value) || deviceId;
    deviceId = cleanedId;
    setWarning("");
    btnUsbConnectNow.disabled = true;
    setState("CONNECTING");

    try {
      const url = `${relayHttp}/api/usb/connect?d=${encodeURIComponent(deviceId)}&serial=${encodeURIComponent(serial)}&_=${Date.now()}`;
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "USB connection failed");
      }
      activeSessionId = data.sessionId || null;
      activeToken = data.token;
      activePayload = data.payload || "";
      sessionExpiresAt = data.expiresAt || (Date.now() + (data.ttl || 120) * 1000);
      updateFooter();
      startTtlCountdown();
      manualDisconnect = false;
      connectRelaySocket(activeToken);
      showToast(`USB tunnel established for ${data.model || serial}`);
    } catch (err) {
      setState("ERROR");
      setWarning(err.message || "USB connection failed.", true);
    } finally {
      btnUsbConnectNow.disabled = false;
    }
  }

  // ---------- WebSocket & Telemetry ----------
  function connectRelaySocket(token) {
    if (!token) return;
    if (ws) {
      const prev = ws;
      ws = null;
      try { prev.close(); } catch (_) {}
    }
    clearInterval(pingTimer);

    const socket = new WebSocket(`${relayWs}/ws?role=viewer&d=${encodeURIComponent(deviceId)}&t=${encodeURIComponent(token)}`);
    ws = socket;
    ws.binaryType = "blob";

    socket.onopen = () => {
      reconnectAttempts = 0;
      initWebRtc();
      // Start real RTT ping loop
      pingTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
        }
      }, 2000);
    };

    socket.onmessage = (ev) => {
      if (typeof ev.data !== "string") {
        pendingBlob = ev.data;
        if (!isRendering) renderFrame();
        return;
      }
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "pong" && typeof msg.t === "number") {
          lastRttMs = Math.max(0, Math.round(performance.now() - msg.t));
          latencyMetric.textContent = `${lastRttMs} ms`;
        } else if (msg.type === "offer" || msg.type === "answer" || msg.type === "candidate") {
          handleWebRtcSignaling(msg);
        } else if (msg.type === "device-connected") {
          setState("CONNECTED");
          enterMirrorMode("canvas");
          showToast(`Connected to ${msg.deviceId}`);
        } else if (msg.type === "device-disconnected") {
          exitMirrorMode("Device disconnected");
        }
      } catch (_) {}
    };

    socket.onclose = (ev) => {
      if (ws !== socket) return;
      clearInterval(pingTimer);
      if (manualDisconnect) return;

      if (ev.code === 4001) {
        activeToken = null;
        if (isStreamActive) {
          exitMirrorMode("Session token expired or revoked");
        } else {
          setState("EXPIRED");
          setWarning("Session token expired or revoked. Click Refresh (R) to pair again.");
        }
        return;
      }

      if (isStreamActive) {
        setState("RECONNECTING", "Attempting to reconnect stream…");
      }
      const delay = Math.min(10000, 1500 * Math.pow(1.5, reconnectAttempts++));
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (!manualDisconnect && activeToken) {
          connectRelaySocket(activeToken);
        }
      }, delay);
    };
  }

  function enterMirrorMode(mode = "canvas") {
    clearInterval(usbPollTimer);
    isStreamActive = true;
    activeMode = mode;
    qrOverlay.classList.add("hidden");
    separateScreenWrapper.classList.add("visible");
    btnReturnToMirror.style.display = "inline-flex";

    if (mode === "webrtc") {
      remoteVideo.style.display = "block";
      screenCanvas.style.display = "none";
      protocolBadge.textContent = "WEBRTC (HW)";
    } else {
      remoteVideo.style.display = "none";
      screenCanvas.style.display = "block";
      protocolBadge.textContent = "FAST WS";
    }
    setState("CONNECTED");
  }

  function exitMirrorMode(reason = "") {
    isStreamActive = false;
    btnReturnToMirror.style.display = "none";
    separateScreenWrapper.classList.remove("visible");
    qrOverlay.classList.remove("hidden");
    resetTelemetry();
    setState("DISCONNECTED", reason);
    if (reason) showToast(reason, 3200);
  }

  // ---------- Frame Renderer ----------
  let isRendering = false;
  let pendingBlob = null;

  async function renderFrame() {
    if (!pendingBlob) return;
    isRendering = true;
    const blob = pendingBlob;
    pendingBlob = null;
    try {
      if (window.createImageBitmap) {
        const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
        if (screenCanvas.width !== bmp.width || screenCanvas.height !== bmp.height) {
          screenCanvas.width = bmp.width;
          screenCanvas.height = bmp.height;
          contentWidth = bmp.width;
          contentHeight = bmp.height;
          resMetric.textContent = `${contentWidth}×${contentHeight}`;
        }
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
      }
      if (!isStreamActive || activeMode !== "canvas") {
        enterMirrorMode("canvas");
      }
      frameCount++;
      const now = performance.now();
      const elapsed = now - lastFpsTimestamp;
      if (elapsed >= 500) {
        fpsMetric.textContent = `${Math.round((frameCount * 1000) / elapsed)} FPS`;
        frameCount = 0;
        lastFpsTimestamp = now;
      }
    } catch {
      // ignore corrupted frame
    } finally {
      isRendering = false;
      if (pendingBlob) queueMicrotask(renderFrame);
    }
  }

  // ---------- WebRTC Signaling ----------
  function initWebRtc() {
    if (peerConnection) {
      try { peerConnection.close(); } catch (_) {}
    }
    peerConnection = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    });
    peerConnection.ontrack = (event) => {
      remoteVideo.srcObject = event.streams?.[0] || new MediaStream([event.track]);
      remoteVideo.onloadedmetadata = () => {
        contentWidth = remoteVideo.videoWidth;
        contentHeight = remoteVideo.videoHeight;
        resMetric.textContent = `${contentWidth}×${contentHeight}`;
      };
      enterMirrorMode("webrtc");
    };
    peerConnection.ondatachannel = (event) => { dataChannel = event.channel; };
    peerConnection.onicecandidate = (event) => {
      if (event.candidate && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "candidate", candidate: event.candidate }));
      }
    };
  }

  async function handleWebRtcSignaling(msg) {
    if (!peerConnection) initWebRtc();
    if (msg.type === "offer") {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(msg.offer));
      const answer = await peerConnection.createAnswer();
      await peerConnection.setLocalDescription(answer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "answer", answer }));
      }
    } else if (msg.type === "answer") {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(msg.answer));
    } else if (msg.type === "candidate" && msg.candidate) {
      await peerConnection.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
    }
  }

  // ---------- Input & Coordinate Scaling ----------
  function sendCommand(cmd) {
    if (dataChannel && dataChannel.readyState === "open") {
      dataChannel.send(JSON.stringify(cmd));
      return true;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmd));
      return true;
    }
    showToast("Not connected to device", 1800);
    return false;
  }

  function getNormalizedCoords(e) {
    const target = activeMode === "webrtc" ? remoteVideo : screenCanvas;
    const rect = target.getBoundingClientRect();
    const cw = contentWidth || target.width || 1;
    const ch = contentHeight || target.height || 1;
    const elemRatio = rect.width / rect.height;
    const streamRatio = cw / ch;
    let displayW = rect.width;
    let displayH = rect.height;
    let offsetX = 0;
    let offsetY = 0;
    if (!isCoverFit) {
      if (elemRatio > streamRatio) {
        displayH = rect.height;
        displayW = rect.height * streamRatio;
        offsetX = (rect.width - displayW) / 2;
      } else {
        displayW = rect.width;
        displayH = rect.width / streamRatio;
        offsetY = (rect.height - displayH) / 2;
      }
    }
    const x = e.clientX - rect.left - offsetX;
    const y = e.clientY - rect.top - offsetY;
    return {
      u: Math.max(0, Math.min(1, x / displayW)),
      v: Math.max(0, Math.min(1, y / displayH)),
    };
  }

  function showTouchRipple(clientX, clientY) {
    const ripple = document.createElement("div");
    ripple.className = "touch-ripple";
    ripple.style.left = `${clientX}px`;
    ripple.style.top = `${clientY}px`;
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 360);
  }

  let pointerStart = null;
  displayWrapper.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    try { displayWrapper.setPointerCapture(e.pointerId); } catch (_) {}
    const { u, v } = getNormalizedCoords(e);
    pointerStart = { id: e.pointerId, u, v, time: performance.now(), x: e.clientX, y: e.clientY };
    showTouchRipple(e.clientX, e.clientY);
  });

  displayWrapper.addEventListener("pointerup", (e) => {
    if (!pointerStart || pointerStart.id !== e.pointerId) return;
    try { displayWrapper.releasePointerCapture(e.pointerId); } catch (_) {}
    const { u, v } = getNormalizedCoords(e);
    const duration = performance.now() - pointerStart.time;
    const dx = Math.abs(e.clientX - pointerStart.x);
    const dy = Math.abs(e.clientY - pointerStart.y);
    if (dx < 14 && dy < 14 && duration < 400) {
      sendCommand({ type: "tap", x: pointerStart.u, y: pointerStart.v });
    } else {
      sendCommand({
        type: "swipe",
        x1: pointerStart.u,
        y1: pointerStart.v,
        x2: u,
        y2: v,
        duration: Math.max(100, Math.min(800, Math.round(duration))),
      });
    }
    pointerStart = null;
  });

  displayWrapper.addEventListener("pointercancel", () => { pointerStart = null; });

  displayWrapper.addEventListener("wheel", (e) => {
    e.preventDefault();
    const { u, v } = getNormalizedCoords(e);
    const v2 = e.deltaY > 0 ? Math.max(0.08, v - 0.25) : Math.min(0.92, v + 0.25);
    sendCommand({ type: "swipe", x1: u, y1: v, x2: u, y2: v2, duration: 160 });
  }, { passive: false });

  // ---------- Controls ----------
  function toggleQrOverlay() {
    const opening = qrOverlay.classList.contains("hidden");
    qrOverlay.classList.toggle("hidden", !opening);
    btnReturnToMirror.style.display = (opening && isStreamActive) ? "inline-flex" : "none";
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => showToast("Fullscreen unavailable"));
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }

  function captureScreenshot() {
    try {
      const snap = document.createElement("canvas");
      if (activeMode === "webrtc" && remoteVideo.videoWidth > 0) {
        snap.width = remoteVideo.videoWidth;
        snap.height = remoteVideo.videoHeight;
        snap.getContext("2d").drawImage(remoteVideo, 0, 0);
      } else {
        snap.width = screenCanvas.width;
        snap.height = screenCanvas.height;
        snap.getContext("2d").drawImage(screenCanvas, 0, 0);
      }
      const link = document.createElement("a");
      link.download = `${deviceId}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
      link.href = snap.toDataURL("image/png");
      link.click();
      showToast("Screenshot saved (PNG)");
    } catch {
      showToast("Screenshot failed", 2000);
    }
  }

  function sendQuickText() {
    const text = quickTypeInput.value;
    if (!text.trim()) return;
    if (sendCommand({ type: "text", text })) {
      quickTypeInput.value = "";
      showToast("Text sent to device", 1200);
    }
  }

  // Event bindings
  btnHostLan.addEventListener("click", () => switchTransport("wifi"));
  btnHostUsb.addEventListener("click", () => switchTransport("usb"));
  btnUsbRescan.addEventListener("click", scanUsbDevices);
  btnUsbConnectNow.addEventListener("click", connectSelectedUsbDevice);
  btnRefreshQr.addEventListener("click", () => createOrRefreshPairingSession({ forceNew: false }));
  btnCancelPairing.addEventListener("click", cancelPairingSession);
  btnReturnToMirror.addEventListener("click", () => qrOverlay.classList.add("hidden"));
  btnCopyPairUrl.addEventListener("click", async () => {
    if (!activePayload) return showToast("No pairing link available");
    try {
      await navigator.clipboard.writeText(activePayload);
      showToast("Pairing link copied");
    } catch {
      showToast("Clipboard permission denied", 2200);
    }
  });
  deviceIdInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      createOrRefreshPairingSession({ forceNew: true });
    }
  });

  btnPopoutWindow.addEventListener("click", () => {
    window.open(`popup.html?d=${encodeURIComponent(deviceId)}`, "AndroidMirroringPopup", "width=460,height=900,resizable=yes");
  });
  fitModeBtn.addEventListener("click", () => {
    isCoverFit = !isCoverFit;
    screenCanvas.classList.toggle("fit-cover", isCoverFit);
    remoteVideo.classList.toggle("fit-cover", isCoverFit);
    fitModeBtn.textContent = isCoverFit ? "Fill" : "Fit";
  });
  fullscreenBtn.addEventListener("click", toggleFullscreen);
  toggleQrBtn.addEventListener("click", toggleQrOverlay);
  btnDisconnectScreen.addEventListener("click", () => {
    if (isStreamActive && !confirm(`Disconnect from ${deviceId}?`)) return;
    manualDisconnect = true;
    clearInterval(pingTimer);
    clearTimeout(reconnectTimer);
    if (ws) { try { ws.close(1000, "operator disconnect"); } catch (_) {} ws = null; }
    if (peerConnection) { try { peerConnection.close(); } catch (_) {} peerConnection = null; }
    exitMirrorMode("Disconnected");
    createOrRefreshPairingSession({ forceNew: true });
  });

  navBackBtn.addEventListener("click", () => sendCommand({ type: "key", key: "BACK" }));
  navHomeBtn.addEventListener("click", () => sendCommand({ type: "key", key: "HOME" }));
  navRecentsBtn.addEventListener("click", () => sendCommand({ type: "key", key: "RECENTS" }));
  navPowerBtn.addEventListener("click", () => sendCommand({ type: "key", key: "POWER" }));
  navNotifBtn.addEventListener("click", () => {
    notifExpanded = !notifExpanded;
    sendCommand({ type: notifExpanded ? "notifications" : "collapse-notifications" });
    navNotifBtn.textContent = notifExpanded ? "▴ Close" : "▾ Shade";
  });
  btnScreenshot.addEventListener("click", captureScreenshot);
  qualitySelect.addEventListener("change", () => {
    const q = Number(qualitySelect.value);
    if (Number.isFinite(q) && q >= 20 && q <= 95 && sendCommand({ type: "config", quality: q })) {
      showToast(`Quality preset set to ${q}%`);
    }
  });
  quickSendBtn.addEventListener("click", sendQuickText);
  quickTypeInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendQuickText();
    }
  });

  // Shortcuts help modal
  const toggleShortcuts = () => shortcutsModal.classList.toggle("visible");
  btnShortcuts.addEventListener("click", toggleShortcuts);
  btnHelpPairing.addEventListener("click", toggleShortcuts);
  closeShortcutsBtn.addEventListener("click", () => shortcutsModal.classList.remove("visible"));
  shortcutsModal.addEventListener("click", (e) => {
    if (e.target === shortcutsModal) shortcutsModal.classList.remove("visible");
  });

  // Context-aware keyboard shortcuts (ignore while typing, guard held keys)
  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    const tag = e.target.tagName;
    const isEditable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target.isContentEditable;
    if (e.key === "Escape" && shortcutsModal.classList.contains("visible")) {
      shortcutsModal.classList.remove("visible");
      return;
    }
    if (isEditable) return;

    if (e.key === "?") {
      toggleShortcuts();
    } else if (e.key === "f" || e.key === "F") {
      toggleFullscreen();
    } else if (e.key === "q" || e.key === "Q") {
      toggleQrOverlay();
    } else if (e.key === "s" || e.key === "S") {
      if (isStreamActive) captureScreenshot();
    } else if (e.key === "r" || e.key === "R") {
      if (!qrOverlay.classList.contains("hidden")) {
        createOrRefreshPairingSession({ forceNew: false });
      }
    } else if (e.key === "Escape") {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if (isStreamActive) {
        e.preventDefault();
        sendCommand({ type: "key", key: "BACK" });
      }
    } else if (e.key === "Home" && isStreamActive) {
      e.preventDefault();
      sendCommand({ type: "key", key: "HOME" });
    }
  });

  // ---------- Bootstrap ----------
  async function bootstrap() {
    deviceIdInput.value = deviceId;
    resetTelemetry();
    updateFooter();
    await loadServerInfo();
    await createOrRefreshPairingSession({ forceNew: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
