/**
 * Android Mirroring — Ultra-Low Latency Display & WebRTC Engine
 * Executive Theme (Inter / JetBrains Mono) with Separate Pop-Up Screen (Perfect Square Corners)
 */

(function () {
  "use strict";

  // ---------- DOM Elements ----------
  const displayWrapper = document.getElementById("displayWrapper");
  const remoteVideo = document.getElementById("remoteVideo");
  const screenCanvas = document.getElementById("screenCanvas");
  const qrOverlay = document.getElementById("qrOverlay");
  const qrContainer = document.getElementById("qrContainer");
  const pulseDot = document.getElementById("pulseDot");
  const qrBadgeText = document.getElementById("qrBadgeText");
  const deviceTag = document.getElementById("deviceTag");
  const ttlCountdown = document.getElementById("ttlCountdown");

  const separateScreenWrapper = document.getElementById("separateScreenWrapper");
  const screenTitleLabel = document.getElementById("screenTitleLabel");
  const hudStatusDot = document.getElementById("hudStatusDot");
  const hudStatusText = document.getElementById("hudStatusText");
  const fpsMetric = document.getElementById("fpsMetric");
  const resMetric = document.getElementById("resMetric");
  const latencyMetric = document.getElementById("latencyMetric");
  const protocolBadge = document.getElementById("protocolBadge");

  const btnPopoutWindow = document.getElementById("btnPopoutWindow");
  const toggleQrBtn = document.getElementById("toggleQrBtn");
  const fitModeBtn = document.getElementById("fitModeBtn");
  const fullscreenBtn = document.getElementById("fullscreenBtn");
  const btnDisconnectScreen = document.getElementById("btnDisconnectScreen");
  const toastMessage = document.getElementById("toastMessage");

  const navBackBtn = document.getElementById("navBackBtn");
  const navHomeBtn = document.getElementById("navHomeBtn");
  const navRecentsBtn = document.getElementById("navRecentsBtn");
  const navPowerBtn = document.getElementById("navPowerBtn");
  const navNotifBtn = document.getElementById("navNotifBtn");
  const btnScreenshot = document.getElementById("btnScreenshot");
  const qualitySelect = document.getElementById("qualitySelect");

  const deviceIdInput = document.getElementById("deviceIdInput");
  const btnRefreshQr = document.getElementById("btnRefreshQr");
  const btnCopyPairUrl = document.getElementById("btnCopyPairUrl");
  const hostTag = document.getElementById("hostTag");

  const quickTypeInput = document.getElementById("quickTypeInput");
  const quickSendBtn = document.getElementById("quickSendBtn");

  const btnHostLan = document.getElementById("btnHostLan");
  const btnHostUsb = document.getElementById("btnHostUsb");
  const usbAutoCard = document.getElementById("usbAutoCard");
  const usbDeviceTitle = document.getElementById("usbDeviceTitle");
  const usbDeviceSubtitle = document.getElementById("usbDeviceSubtitle");
  const btnUsbConnectNow = document.getElementById("btnUsbConnectNow");
  const qrHelpTitle = document.getElementById("qrHelpTitle");
  const qrHelpSubtitle = document.getElementById("qrHelpSubtitle");

  // ---------- Environment & Parameters ----------
  const urlParams = new URLSearchParams(window.location.search);
  let deviceId = (urlParams.get("d") || "device-01").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64) || "device-01";
  if (deviceTag) deviceTag.textContent = deviceId;
  if (deviceIdInput) deviceIdInput.value = deviceId;
  if (screenTitleLabel) screenTitleLabel.textContent = deviceId;

  const relayHost = window.location.hostname || "localhost";
  const relayPort = window.location.port ? Number(window.location.port) : 8443;
  const isHttps = window.location.protocol === "https:";
  const relayHttp = `${isHttps ? "https:" : "http:"}//${relayHost}:${relayPort}`;
  const relayWs = `${isHttps ? "wss:" : "ws:"}//${relayHost}:${relayPort}`;

  let detectedLanHost = (relayHost && relayHost !== "localhost" && relayHost !== "127.0.0.1") ? relayHost : null;
  let selectedHost = detectedLanHost || "";
  let lastPairingPayload = "";
  let notifExpanded = false;

  // ---------- Canvas Setup (desynchronized: front-buffer low-latency) ----------
  const ctx = screenCanvas.getContext("2d", {
    alpha: false,
    desynchronized: true, // Bypass compositor queues for immediate display
  });
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
  }

  // ---------- State Variables ----------
  let ws = null;
  let peerConnection = null;
  let dataChannel = null;
  let isStreamActive = false;
  let activeMode = "canvas"; // 'canvas' or 'webrtc'
  let pairingTtlTimer = null;
  let ttlSecondsLeft = 120;
  let isCoverFit = false;

  // Telemetry & Metrics
  let frameCount = 0;
  let lastFpsTimestamp = performance.now();
  let estimatedFps = 0;
  let contentWidth = 1080;
  let contentHeight = 2400;

  // ---------- Toast Notification ----------
  let toastTimer = null;
  function showToast(text, duration = 3000) {
    if (!toastMessage) return;
    toastMessage.textContent = text;
    toastMessage.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastMessage.classList.remove("show");
    }, duration);
  }

  // Toggle QR Overlay manual override
  function toggleQrOverlay() {
    if (qrOverlay.classList.contains("hidden")) {
      qrOverlay.classList.remove("hidden");
    } else {
      qrOverlay.classList.add("hidden");
    }
  }
  toggleQrBtn?.addEventListener("click", toggleQrOverlay);

  // Fullscreen toggle
  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.exitFullscreen().catch(() => {});
    }
  }
  fullscreenBtn?.addEventListener("click", toggleFullscreen);

  // Fit mode toggle (Contain vs Cover)
  fitModeBtn?.addEventListener("click", () => {
    isCoverFit = !isCoverFit;
    screenCanvas.classList.toggle("fit-cover", isCoverFit);
    remoteVideo.classList.toggle("fit-cover", isCoverFit);
    fitModeBtn.textContent = isCoverFit ? "⤢ Fill" : "⤢ Fit";
    showToast(isCoverFit ? "Display Mode: Fill Screen (Cover)" : "Display Mode: Fit Screen (Contain)", 1800);
  });

  // Pop-out Window
  btnPopoutWindow?.addEventListener("click", () => {
    const popupUrl = `popup.html?d=${encodeURIComponent(deviceId)}`;
    window.open(popupUrl, "RemoteScreenPopup", "width=460,height=920,resizable=yes,scrollbars=no");
  });

  // Disconnect button on titlebar
  btnDisconnectScreen?.addEventListener("click", () => {
    if (ws) {
      try { ws.close(); } catch (_) {}
    }
    if (peerConnection) {
      try { peerConnection.close(); } catch (_) {}
    }
    markStreamInactive("Stream disconnected by operator");
    initInstantPairing(selectedHost);
  });

  // ---------- USB Auto-Connect Engine (No QR Scan Required) ----------
  let usbPollTimer = null;
  let isUsbConnecting = false;
  let manualLanSelected = false;

  async function triggerUsbAutoConnect() {
    if (isUsbConnecting || isStreamActive) return;
    isUsbConnecting = true;
    try {
      pulseDot.style.background = "var(--warning)";
      pulseDot.style.boxShadow = "0 0 8px var(--warning)";
      qrBadgeText.textContent = "USB Auto-Connecting…";
      if (usbDeviceSubtitle) usbDeviceSubtitle.textContent = "Negotiating USB debugging stream…";
      showToast("Connecting over USB cable via ADB…", 2000);

      const res = await fetch(`${relayHttp}/api/usb/connect?d=${encodeURIComponent(deviceId)}&_=${Date.now()}`);
      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || "Failed to trigger USB stream");
      }

      showToast(`USB Connected: ${data.model || data.serial}. Launching stream…`, 2500);
      qrBadgeText.textContent = "USB Stream Starting…";
      pulseDot.style.background = "var(--success)";
      pulseDot.style.boxShadow = "0 0 8px var(--success)";

      if (usbDeviceSubtitle) usbDeviceSubtitle.textContent = "Direct USB stream active! No scanning required.";
      if (qrContainer) qrContainer.style.display = "none";
      if (qrHelpTitle) qrHelpTitle.textContent = "USB Debugging Connected";
      if (qrHelpSubtitle) qrHelpSubtitle.textContent = "Zero-latency direct USB pipeline active";

      // Connect viewer socket to receive stream immediately
      connectRelaySocket(data.token);
    } catch (err) {
      console.warn("USB Auto-Connect error:", err);
      showToast(err.message || "USB connection failed", 3000);
      if (usbDeviceSubtitle) usbDeviceSubtitle.textContent = "USB connect failed: " + (err.message || "Check cable");
      pulseDot.style.background = "var(--danger)";
      pulseDot.style.boxShadow = "0 0 8px var(--danger)";
      qrBadgeText.textContent = "USB Link Error";
    } finally {
      isUsbConnecting = false;
    }
  }

  async function checkUsbStatus() {
    if (isStreamActive || isUsbConnecting || manualLanSelected) return;
    try {
      const res = await fetch(`${relayHttp}/api/usb/status?_=${Date.now()}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.connected && data.device) {
        if (usbAutoCard) {
          usbAutoCard.style.display = "block";
          if (usbDeviceTitle) usbDeviceTitle.textContent = `⚡ USB Device: ${data.device.model || data.device.serial}`;
          if (usbDeviceSubtitle) usbDeviceSubtitle.textContent = "USB Debugging Ready — Connecting automatically without scanning…";
        }
        btnHostUsb?.classList.add("active");
        btnHostLan?.classList.remove("active");
        selectedHost = "127.0.0.1";
        // Auto-connect directly without user having to scan QR!
        triggerUsbAutoConnect();
      } else {
        if (usbAutoCard) usbAutoCard.style.display = "none";
      }
    } catch (_) {}
  }

  // Host Selection
  btnHostLan?.addEventListener("click", () => {
    manualLanSelected = true;
    selectedHost = detectedLanHost || "";
    btnHostLan.classList.add("active");
    btnHostUsb?.classList.remove("active");
    if (usbAutoCard) usbAutoCard.style.display = "none";
    if (qrContainer) qrContainer.style.display = "flex";
    if (qrHelpTitle) qrHelpTitle.textContent = "Scan with Android Mirroring App";
    if (qrHelpSubtitle) qrHelpSubtitle.textContent = "Direct stream connects automatically into separate pop-up screen";
    initInstantPairing(selectedHost);
  });

  // Refresh QR / Device ID controls
  function applyDeviceIdAndRefresh() {
    const raw = (deviceIdInput?.value || "").trim().replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
    if (!raw) {
      showToast("Enter a valid Device ID (letters, numbers, ., _, -)", 2200);
      return;
    }
    deviceId = raw;
    if (deviceIdInput) deviceIdInput.value = deviceId;
    if (deviceTag) deviceTag.textContent = deviceId;
    if (screenTitleLabel) screenTitleLabel.textContent = deviceId;
    initInstantPairing(selectedHost);
    showToast(`Pairing QR refreshed for ${deviceId}`, 1600);
  }
  btnRefreshQr?.addEventListener("click", applyDeviceIdAndRefresh);
  deviceIdInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyDeviceIdAndRefresh();
    }
  });

  btnCopyPairUrl?.addEventListener("click", async () => {
    if (!lastPairingPayload) {
      showToast("No pairing link ready yet", 1800);
      return;
    }
    try {
      await navigator.clipboard.writeText(lastPairingPayload);
      showToast("Pairing link copied to clipboard", 1800);
    } catch {
      showToast("Copy failed — select from QR instead", 2200);
    }
  });

  btnHostUsb?.addEventListener("click", () => {
    manualLanSelected = false;
    selectedHost = "127.0.0.1";
    btnHostUsb.classList.add("active");
    btnHostLan?.classList.remove("active");
    triggerUsbAutoConnect();
  });

  btnUsbConnectNow?.addEventListener("click", () => {
    manualLanSelected = false;
    triggerUsbAutoConnect();
  });

  // ---------- Instant QR Pairing Flow (Wi-Fi Fallback) ----------
  async function initInstantPairing(targetHost = selectedHost) {
    try {
      pulseDot.style.background = "var(--warning)";
      pulseDot.style.boxShadow = "0 0 8px var(--warning)";
      qrBadgeText.textContent = "Minting Session…";

      const hostParam = targetHost ? `&h=${encodeURIComponent(targetHost)}` : "";
      const res = await fetch(`${relayHttp}/pair?d=${encodeURIComponent(deviceId)}${hostParam}&_=${Date.now()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      lastPairingPayload = data.payload || "";
      if (data.host) {
        if (!detectedLanHost && !data.host.startsWith("127.0.0.1")) {
          detectedLanHost = data.host.split(":")[0];
        }
        if (hostTag) hostTag.textContent = data.host;
      }

      ttlSecondsLeft = Number(data.ttl || 120);
      ttlCountdown.textContent = `${ttlSecondsLeft}s`;

      // Render styled pairing QR directly into the center container
      if (window.QrGen && typeof window.QrGen.buildQr === "function") {
        window.QrGen.buildQr(qrContainer, data.payload, data.qrDataUrl);
      } else if (data.qrDataUrl) {
        qrContainer.innerHTML = `<img src="${data.qrDataUrl}" alt="Pairing QR" style="width:260px; height:260px; display:block;" />`;
      }

      pulseDot.style.background = "var(--success)";
      pulseDot.style.boxShadow = "0 0 8px var(--success)";
      qrBadgeText.textContent = targetHost === "127.0.0.1" ? "USB Link Ready" : "Direct Link Ready";

      // Countdown & Automatic Refresh before expiration (only when waiting for connection)
      clearInterval(pairingTtlTimer);
      pairingTtlTimer = setInterval(() => {
        if (isStreamActive) {
          ttlCountdown.textContent = "Active";
          return;
        }
        ttlSecondsLeft--;
        ttlCountdown.textContent = `${ttlSecondsLeft}s`;
        if (ttlSecondsLeft <= 5) {
          clearInterval(pairingTtlTimer);
          if (!isStreamActive) {
            initInstantPairing(selectedHost); // Refresh token automatically if never connected
          }
        }
      }, 1000);

      // Pre-connect WebSocket signaling / viewer receiver immediately
      connectRelaySocket(data.token);

      // Check USB status immediately for instant auto-connect
      checkUsbStatus();
      clearInterval(usbPollTimer);
      usbPollTimer = setInterval(checkUsbStatus, 3000);
    } catch (err) {
      console.warn("Pairing fetch failed:", err);
      qrBadgeText.textContent = "Retrying Link…";
      pulseDot.style.background = "var(--danger)";
      pulseDot.style.boxShadow = "0 0 8px var(--danger)";
      setTimeout(() => {
        if (!isStreamActive) initInstantPairing(selectedHost);
      }, 3000);
    }
  }

  // ---------- Stream Active Transition (Separate Screen with Perfect Square Corners) ----------
  function markStreamActive(mode = "canvas") {
    clearInterval(usbPollTimer);
    isUsbConnecting = false;
    if (!isStreamActive) {
      isStreamActive = true;
      // Instantly hide the QR overlay and present the separate pop-up screen
      qrOverlay.classList.add("hidden");
      separateScreenWrapper.classList.add("visible");
      showToast("Connected: Separate pop-up screen active", 2200);
    }

    activeMode = mode;
    if (mode === "webrtc") {
      remoteVideo.style.display = "block";
      screenCanvas.style.display = "none";
      protocolBadge.textContent = "WEBRTC (HW)";
      protocolBadge.className = "badge badge-ok";
    } else {
      remoteVideo.style.display = "none";
      screenCanvas.style.display = "block";
      protocolBadge.textContent = "FAST WS";
      protocolBadge.className = "badge badge-ok";
    }

    hudStatusDot.style.background = "var(--success)";
    hudStatusDot.style.boxShadow = "0 0 8px var(--success)";
    hudStatusText.textContent = "LIVE";
  }

  function markStreamInactive(reason = "") {
    isStreamActive = false;
    isUsbConnecting = false;
    hudStatusDot.style.background = "var(--danger)";
    hudStatusDot.style.boxShadow = "none";
    hudStatusText.textContent = "OFFLINE";
    fpsMetric.textContent = "0 FPS";

    // Re-display QR pairing view
    qrOverlay.classList.remove("hidden");
    separateScreenWrapper.classList.remove("visible");
    if (reason) showToast(reason, 3500);

    // Resume checking USB status for auto-connect
    if (!manualLanSelected) {
      clearInterval(usbPollTimer);
      usbPollTimer = setInterval(checkUsbStatus, 3500);
      checkUsbStatus();
    }
  }

  // ---------- High-Performance Zero-Copy Canvas Frame Rendering ----------
  let isRendering = false;
  let pendingBlob = null;

  async function renderFrame() {
    if (!pendingBlob) return;
    isRendering = true;
    const blob = pendingBlob;
    pendingBlob = null;

    const frameStart = performance.now();
    try {
      if (window.createImageBitmap) {
        const bmp = await createImageBitmap(blob, {
          premultiplyAlpha: "none",
          colorSpaceConversion: "none",
        });

        if (screenCanvas.width !== bmp.width || screenCanvas.height !== bmp.height) {
          screenCanvas.width = bmp.width;
          screenCanvas.height = bmp.height;
          contentWidth = bmp.width;
          contentHeight = bmp.height;
          resMetric.textContent = `${contentWidth}×${contentHeight}`;
        }

        ctx.drawImage(bmp, 0, 0);
        bmp.close();
      } else {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            if (screenCanvas.width !== img.naturalWidth || screenCanvas.height !== img.naturalHeight) {
              screenCanvas.width = img.naturalWidth;
              screenCanvas.height = img.naturalHeight;
              contentWidth = img.naturalWidth;
              contentHeight = img.naturalHeight;
              resMetric.textContent = `${contentWidth}×${contentHeight}`;
            }
            ctx.drawImage(img, 0, 0);
            URL.revokeObjectURL(img.src);
            resolve();
          };
          img.src = URL.createObjectURL(blob);
        });
      }

      markStreamActive("canvas");

      // FPS and Latency Calculation (500ms moving window for responsive telemetry)
      frameCount++;
      const now = performance.now();
      const elapsed = now - lastFpsTimestamp;
      if (elapsed >= 500) {
        estimatedFps = Math.round((frameCount * 1000) / elapsed);
        fpsMetric.textContent = `${estimatedFps} FPS`;
        frameCount = 0;
        lastFpsTimestamp = now;
      }
      latencyMetric.textContent = `${Math.round(now - frameStart)} ms`;
    } catch (err) {
      console.warn("Frame render error:", err);
    } finally {
      isRendering = false;
      if (pendingBlob) {
        // Zero-latency microtask dispatch: unlocks up to 120 FPS directly to the front buffer
        queueMicrotask(renderFrame);
      }
    }
  }

  // ---------- WebRTC Engine with Aggressive Optimization ----------
  function initWebRtc() {
    if (peerConnection) {
      try { peerConnection.close(); } catch (_) {}
    }

    const rtcConfig = {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
      sdpSemantics: "unified-plan",
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
    };

    peerConnection = new RTCPeerConnection(rtcConfig);

    peerConnection.ontrack = (event) => {
      console.log("[WebRTC] Received remote stream track:", event.track.kind);
      if (event.streams && event.streams[0]) {
        remoteVideo.srcObject = event.streams[0];
      } else {
        const inboundStream = new MediaStream([event.track]);
        remoteVideo.srcObject = inboundStream;
      }

      const receiver = event.receiver;
      if (receiver) {
        if ("playoutDelayHint" in receiver) receiver.playoutDelayHint = 0;
        if ("jitterBufferTarget" in receiver) receiver.jitterBufferTarget = 0;
      }

      if (event.track) {
        event.track.contentHint = "motion";
      }

      remoteVideo.onloadedmetadata = () => {
        contentWidth = remoteVideo.videoWidth || 1080;
        contentHeight = remoteVideo.videoHeight || 2400;
        resMetric.textContent = `${contentWidth}×${contentHeight}`;
        markStreamActive("webrtc");
      };

      markStreamActive("webrtc");
    };

    peerConnection.ondatachannel = (event) => {
      dataChannel = event.channel;
    };

    peerConnection.onicecandidate = (event) => {
      if (event.candidate && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "candidate",
          candidate: event.candidate,
        }));
      }
    };

    peerConnection.onconnectionstatechange = () => {
      if (peerConnection.connectionState === "connected") {
        markStreamActive("webrtc");
      } else if (peerConnection.connectionState === "disconnected" || peerConnection.connectionState === "failed") {
        if (activeMode === "webrtc") {
          markStreamInactive("WebRTC stream disconnected");
        }
      }
    };
  }

  function optimizeSdpForSpeed(sdp) {
    let modified = sdp;
    if (!modified.includes("b=AS:")) {
      modified = modified.replace(/m=video ([^\r\n]+)\r\n/, "m=video $1\r\nb=AS:12000\r\nb=TIAS:12000000\r\n");
    }
    modified = modified.replace(/a=fmtp:(\d+) ([^\r\n]+)/g, (match, pt, params) => {
      return `a=fmtp:${pt} ${params};x-google-min-bitrate=4000;x-google-max-bitrate=16000;x-google-start-bitrate=8000`;
    });
    return modified;
  }

  async function handleWebRtcSignaling(msg) {
    if (!peerConnection) initWebRtc();

    if (msg.type === "offer") {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(msg.offer));
      const answer = await peerConnection.createAnswer();
      const optimizedSdp = optimizeSdpForSpeed(answer.sdp);
      const optimizedAnswer = new RTCSessionDescription({ type: answer.type, sdp: optimizedSdp });
      await peerConnection.setLocalDescription(optimizedAnswer);

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "answer", answer: optimizedAnswer }));
      }
    } else if (msg.type === "answer") {
      await peerConnection.setRemoteDescription(new RTCSessionDescription(msg.answer));
    } else if (msg.type === "candidate" && msg.candidate) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(msg.candidate));
      } catch (e) {
        console.warn("Error adding ICE candidate:", e);
      }
    }
  }

  // ---------- Relay WebSocket Handshake & Life-cycle ----------
  let currentToken = null;
  let reconnectTimer = null;

  function connectRelaySocket(token) {
    if (token) currentToken = token;
    if (ws) {
      const oldWs = ws;
      ws = null;
      try { oldWs.close(); } catch (_) {}
    }

    const wsUrl = `${relayWs}/ws?role=viewer&d=${encodeURIComponent(deviceId)}&t=${encodeURIComponent(currentToken)}`;
    const socket = new WebSocket(wsUrl);
    ws = socket;
    ws.binaryType = "blob";

    ws.onopen = () => {
      console.log("[WS] Viewer connected to relay");
      hudStatusText.textContent = "LISTENING";
      initWebRtc();
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") {
        pendingBlob = ev.data;
        if (!isRendering) {
          renderFrame();
        }
        return;
      }

      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "offer" || msg.type === "answer" || msg.type === "candidate") {
          handleWebRtcSignaling(msg);
        } else if (msg.type === "device-connected") {
          showToast(`Device ${msg.deviceId} connected! Stream launching…`, 2500);
        } else if (msg.type === "device-disconnected") {
          markStreamInactive(`Device ${msg.deviceId} disconnected`);
        }
      } catch (_) {}
    };

    ws.onclose = (ev) => {
      if (ws !== socket && ws !== null) return; // superseded
      console.log("[WS] Viewer disconnected, code:", ev.code);
      clearTimeout(reconnectTimer);
      if (ev.code === 4001) {
        // Token expired or invalid -> mint a fresh pairing token automatically
        currentToken = null;
        if (!isStreamActive) {
          showToast("Pairing token expired — refreshing QR…", 2000);
        }
        reconnectTimer = setTimeout(() => initInstantPairing(selectedHost), 1000);
        return;
      }
      if (isStreamActive) {
        showToast("Reconnecting stream…", 1500);
      }
      reconnectTimer = setTimeout(() => {
        if (currentToken) {
          connectRelaySocket(currentToken);
        } else if (!isStreamActive) {
          initInstantPairing(selectedHost);
        }
      }, 1500);
    };

    ws.onerror = (err) => {
      console.warn("[WS] Error:", err);
    };
  }

  // ---------- Direct Interactive Remote Access ----------
  function sendCommand(cmdObj) {
    if (dataChannel && dataChannel.readyState === "open") {
      dataChannel.send(JSON.stringify(cmdObj));
      return;
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(cmdObj));
    }
  }

  function getNormalizedCoords(e) {
    const target = activeMode === "webrtc" ? remoteVideo : screenCanvas;
    const rect = target.getBoundingClientRect();
    const elemRatio = rect.width / rect.height;
    const streamRatio = contentWidth / contentHeight;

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

    const clickX = e.clientX - rect.left - offsetX;
    const clickY = e.clientY - rect.top - offsetY;

    const u = Math.max(0, Math.min(1, clickX / displayW));
    const v = Math.max(0, Math.min(1, clickY / displayH));
    const inside = clickX >= 0 && clickX <= displayW && clickY >= 0 && clickY <= displayH;

    return { u, v, inside };
  }

  function showTouchRipple(clientX, clientY) {
    const ripple = document.createElement("div");
    ripple.className = "touch-ripple";
    ripple.style.left = `${clientX}px`;
    ripple.style.top = `${clientY}px`;
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 400);
  }

  let touchStart = null;

  displayWrapper.addEventListener("mousedown", (e) => {
    const coords = getNormalizedCoords(e);
    touchStart = {
      u: coords.u,
      v: coords.v,
      time: performance.now(),
      clientX: e.clientX,
      clientY: e.clientY,
    };
    showTouchRipple(e.clientX, e.clientY);
  });

  displayWrapper.addEventListener("mouseup", (e) => {
    if (!touchStart) return;
    const coords = getNormalizedCoords(e);
    const duration = performance.now() - touchStart.time;
    const dx = Math.abs(e.clientX - touchStart.clientX);
    const dy = Math.abs(e.clientY - touchStart.clientY);

    if (dx < 14 && dy < 14 && duration < 400) {
      sendCommand({ type: "tap", x: touchStart.u, y: touchStart.v });
    } else {
      sendCommand({
        type: "swipe",
        x1: touchStart.u,
        y1: touchStart.v,
        x2: coords.u,
        y2: coords.v,
        duration: Math.max(100, Math.min(800, Math.round(duration))),
      });
    }
    touchStart = null;
  });

  displayWrapper.addEventListener("wheel", (e) => {
    e.preventDefault();
    const coords = getNormalizedCoords(e);
    const v2 = e.deltaY > 0 ? Math.max(0.1, coords.v - 0.25) : Math.min(0.9, coords.v + 0.25);
    sendCommand({
      type: "swipe",
      x1: coords.u,
      y1: coords.v,
      x2: coords.u,
      y2: v2,
      duration: 160,
    });
  }, { passive: false });

  // Navigation Buttons
  navBackBtn?.addEventListener("click", () => sendCommand({ type: "key", key: "BACK" }));
  navHomeBtn?.addEventListener("click", () => sendCommand({ type: "key", key: "HOME" }));
  navRecentsBtn?.addEventListener("click", () => sendCommand({ type: "key", key: "RECENTS" }));
  navPowerBtn?.addEventListener("click", () => sendCommand({ type: "key", key: "POWER" }));
  navNotifBtn?.addEventListener("click", () => {
    notifExpanded = !notifExpanded;
    sendCommand({ type: notifExpanded ? "notifications" : "collapse-notifications" });
    navNotifBtn.textContent = notifExpanded ? "▴ Close" : "▾ Shade";
  });

  // Stream Quality selector
  qualitySelect?.addEventListener("change", () => {
    const q = Number(qualitySelect.value);
    if (Number.isFinite(q) && q >= 20 && q <= 95) {
      sendCommand({ type: "config", quality: q });
      showToast(`Stream quality set to ${q}%`, 1500);
    }
  });

  // Screenshot capture
  function captureScreenshot() {
    try {
      const snapCanvas = document.createElement("canvas");
      if (activeMode === "webrtc" && remoteVideo.videoWidth > 0) {
        snapCanvas.width = remoteVideo.videoWidth;
        snapCanvas.height = remoteVideo.videoHeight;
        snapCanvas.getContext("2d").drawImage(remoteVideo, 0, 0);
      } else {
        snapCanvas.width = screenCanvas.width;
        snapCanvas.height = screenCanvas.height;
        snapCanvas.getContext("2d").drawImage(screenCanvas, 0, 0);
      }
      const link = document.createElement("a");
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      link.download = `${deviceId}-${ts}.png`;
      link.href = snapCanvas.toDataURL("image/png");
      link.click();
      showToast("Screenshot saved", 1600);
    } catch (err) {
      showToast("Screenshot failed", 1800);
    }
  }
  btnScreenshot?.addEventListener("click", captureScreenshot);

  // Quick Typing
  function sendQuickText() {
    if (!quickTypeInput) return;
    const text = quickTypeInput.value;
    if (!text) return;
    sendCommand({ type: "text", text });
    quickTypeInput.value = "";
    showToast("Sent text to device", 1200);
  }
  quickSendBtn?.addEventListener("click", sendQuickText);
  quickTypeInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendQuickText();
    }
  });

  // Physical Keyboard Shortcuts
  window.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") return;

    if (e.key === "Escape") {
      e.preventDefault();
      sendCommand({ type: "key", key: "BACK" });
    } else if (e.key === "Home") {
      e.preventDefault();
      sendCommand({ type: "key", key: "HOME" });
    } else if (e.key === "q" || e.key === "Q") {
      toggleQrOverlay();
    } else if (e.key === "f" || e.key === "F") {
      toggleFullscreen();
    } else if (e.key === "s" || e.key === "S") {
      if (isStreamActive) captureScreenshot();
    } else if (e.key === "r" || e.key === "R") {
      if (!isStreamActive) initInstantPairing(selectedHost);
    }
  });

  // ---------- Initialize Immediately on Page Load ----------
  async function bootstrap() {
    try {
      const infoRes = await fetch(`${relayHttp}/api/info?_=${Date.now()}`);
      if (infoRes.ok) {
        const info = await infoRes.json();
        if (info.lanIp && info.lanIp !== "127.0.0.1") {
          detectedLanHost = info.lanIp;
          if (!selectedHost) selectedHost = detectedLanHost;
        }
        if (hostTag && info.wsHost) hostTag.textContent = info.wsHost;
      }
    } catch (_) {}
    initInstantPairing(selectedHost);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    bootstrap();
  }
})();
