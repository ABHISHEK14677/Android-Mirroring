const crypto = require("crypto");
const jwt = require("jsonwebtoken");

let SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.trim() === "" || SECRET === "change_me_generate_with_openssl_rand_hex_32") {
  SECRET = crypto.randomBytes(32).toString("hex");
  console.warn("[auth] JWT_SECRET not set or using placeholder; generated ephemeral session secret. Set JWT_SECRET in .env for persistent sessions.");
}

const DEVICE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

function isValidDeviceId(deviceId) {
  return typeof deviceId === "string" && DEVICE_ID_RE.test(deviceId);
}

function sanitizeTtl(ttlSeconds) {
  const n = Number(ttlSeconds);
  if (!Number.isFinite(n) || n <= 0) return 120;
  return Math.max(30, Math.min(3600, Math.round(n)));
}

function mintPairingToken(deviceId, ttlSeconds = 120) {
  if (!isValidDeviceId(deviceId)) {
    throw new Error("Invalid deviceId");
  }
  const ttl = sanitizeTtl(ttlSeconds);
  return jwt.sign(
    { d: deviceId, jti: crypto.randomUUID() },
    SECRET,
    { expiresIn: ttl, algorithm: "HS256" }
  );
}

function verifyToken(token) {
  if (typeof token !== "string" || token.length < 16 || token.length > 2048) {
    return null;
  }
  try {
    return jwt.verify(token, SECRET, { algorithms: ["HS256"] });
  } catch {
    return null;
  }
}

module.exports = { mintPairingToken, verifyToken, isValidDeviceId, sanitizeTtl };
