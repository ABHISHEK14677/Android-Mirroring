const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const jwt = require("jsonwebtoken");

function resolveJwtSecret() {
  const envSecret = process.env.JWT_SECRET;
  if (envSecret && envSecret.trim() !== "" && envSecret !== "change_me_generate_with_openssl_rand_hex_32") {
    return envSecret.trim();
  }

  // Zero-config: auto-persist a generated secret in the user's home directory
  try {
    const configDir = path.join(os.homedir(), ".android-mirroring");
    const secretFile = path.join(configDir, "jwt.secret");
    if (fs.existsSync(secretFile)) {
      const saved = fs.readFileSync(secretFile, "utf-8").trim();
      if (saved.length >= 32) return saved;
    }
    fs.mkdirSync(configDir, { recursive: true });
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString("hex");
  }
}

const SECRET = resolveJwtSecret();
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
