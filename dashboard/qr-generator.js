// Ultra-Clean High-Contrast Instant QR Generator for 100% Optical Scanning Reliability

let qrInstance = null;

function buildQr(targetContainer, data, fallbackDataUrl = null) {
  if (!targetContainer) return;
  targetContainer.innerHTML = "";

  if (window.QRCodeStyling) {
    try {
      qrInstance = new QRCodeStyling({
        width: 260,
        height: 260,
        data: data,
        qrOptions: { errorCorrectionLevel: "M" }, // Level M is optimal: high error tolerance with clean large modules
        dotsOptions: {
          color: "#000000", // Pure black for 100% camera sensor contrast
          type: "square"
        },
        cornersSquareOptions: {
          color: "#000000", // Standard high-contrast black finder pattern
          type: "square"
        },
        cornersDotOptions: {
          color: "#000000", // Standard high-contrast black center
          type: "square"
        },
        backgroundOptions: {
          color: "#ffffff" // Pure white background
        },
        imageOptions: {
          margin: 12, // Clean quiet zone around all 4 borders
          crossOrigin: "anonymous"
        }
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
  return `rsx://${host}?t=${token}&d=${deviceId}`;
}

window.QrGen = { buildQr, qrPayload };
