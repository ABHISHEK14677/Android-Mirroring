// Ultra-Clean High-Contrast Instant QR Generator for 100% Optical Scanning Reliability

let qrInstance = null;

function buildQr(targetContainer, data, fallbackDataUrl = null) {
  if (!targetContainer) return;
  targetContainer.innerHTML = "";
  qrInstance = null;

  if (window.QRCodeStyling) {
    try {
      qrInstance = new QRCodeStyling({
        width: 260,
        height: 260,
        data: data,
        qrOptions: { errorCorrectionLevel: "M" },
        dotsOptions: {
          color: "#000000",
          type: "square",
        },
        cornersSquareOptions: {
          color: "#000000",
          type: "square",
        },
        cornersDotOptions: {
          color: "#000000",
          type: "square",
        },
        backgroundOptions: {
          color: "#ffffff",
        },
        imageOptions: {
          margin: 12,
          crossOrigin: "anonymous",
        },
      });
      qrInstance.append(targetContainer);
      return;
    } catch (e) {
      console.warn("QRCodeStyling failed, falling back to data URL", e);
    }
  }

  // Fallback: use pre-rendered Data URL from server
  if (fallbackDataUrl) {
    const img = document.createElement("img");
    img.src = fallbackDataUrl;
    img.alt = "Pairing QR Code";
    img.style.width = "260px";
    img.style.height = "260px";
    img.style.display = "block";
    targetContainer.appendChild(img);
  }
}

function qrPayload(host, token, deviceId) {
  return `rsx://${host}?t=${encodeURIComponent(token)}&d=${encodeURIComponent(deviceId)}`;
}

window.QrGen = { buildQr, qrPayload };
