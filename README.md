# Android Mirroring

**Android Mirroring** is a low-latency, QR-paired Android screen sharing and remote monitoring solution. It enables an operator to initiate a live view session from a web browser dashboard and securely pair an Android device by scanning a dynamic QR code.

> ⚠️ **Authorized use only**: This software is intended for administering devices you own or have explicit authorization to support. Android `MediaProjection` always enforces on-device consent.

---

## Architecture & How It Works

```
┌────────────────────────────────┐                 ┌─────────────────────────────┐
│       Operator Dashboard       │                 │     Android Device (App)    │
│  (HTML5 / Canvas / JavaScript) │                 │  (Kotlin / MediaProjection) │
└───────────────┬────────────────┘                 └──────────────┬──────────────┘
                │                                                 │
  1. Requests /pair?d=device-01                                   │
  2. Renders styled pairing QR                                    │
                │                                  3. Scans QR code (ZXing)
                │                                  4. Requests screen capture permission
                │                                                 │
                ▼                                                 ▼
        ┌────────────────────────────────────────────────────────────────┐
        │                      Relay Server (Node.js)                    │
        │                     WebSocket & Pairing Hub                    │
        └────────────────┬───────────────────────────────┬───────────────┘
                         │                               │
         5. Connects as  │                               │ 5. Connects as
            role=viewer  │                               │    role=device
                         │       6. Binary JPEG Frames   │
                         │◀──────────────────────────────│
                         │      (Low-latency Stream)     │
                         ▼                               │
              Renders to HTML5 Canvas                    ▼
```

### Protocol & Lifecycle Flow

1. **Pairing Initiation:** The operator opens the dashboard and specifies a Device ID (e.g., `device-01`). The dashboard requests `GET /pair?d=device-01` from the relay server.
2. **Token Minting:** The server signs a short-lived JSON Web Token (JWT) containing `{ d: deviceId, jti: uuid }` valid for 120 seconds.
3. **QR Generation:** The dashboard formats the pairing URL as `rsx://<host>?t=<token>&d=<deviceId>` and renders a styled QR code.
4. **Scanning & Consent:** The Android device scans the QR code using its integrated camera scanner, extracts the relay host, token, and device ID, and prompts the user for Android `MediaProjection` consent.
5. **WebSocket Handshake:** 
   - Android connects to `ws://<host>:8443/ws?role=device&d=<deviceId>&t=<token>`.
   - Dashboard connects to `ws://<host>:8443/ws?role=viewer&d=<deviceId>&t=<token>`.
   - The relay validates that the JWT is cryptographically signed, unexpired, and strictly belongs to `d=<deviceId>`.
6. **Live Screen Streaming:** Android captures screen buffers via `VirtualDisplay`, compresses them to JPEG on a dedicated background thread, and sends binary frames. The relay routes the binary frames directly to the paired viewer session.
7. **Session Teardown:** When either peer disconnects or the JWT lifetime expires, the relay cleanly releases the session slots.

---

## Repository Structure

```
remote-screen-qr/
├── server/                 # Node.js WebSocket relay server
│   ├── src/
│   │   ├── index.js        # HTTP server, pairing API, WebSocket lifecycle
│   │   ├── auth.js         # JWT signing and verification
│   │   └── pairing.js      # Session registry, connection routing & backpressure
│   ├── .env                # Runtime environment configuration
│   └── package.json        # Dependencies (ws, jsonwebtoken, qrcode, dotenv)
│
├── dashboard/              # Operator live viewer and QR generator web UI
│   ├── index.html          # Dashboard interface and layout
│   ├── qr-generator.js     # QR code styling and canvas rendering
│   └── viewer.js           # Live canvas frame renderer & WebSocket client
│
├── android-app/            # Native Android streaming application
│   └── app/
│       ├── build.gradle    # Android build config, SDK 34, dependencies
│       └── src/main/
│           ├── AndroidManifest.xml
│           ├── java/com/example/screensharing/
│           │   ├── MainActivity.kt         # Entry point, permissions, QR result handler
│           │   ├── QrScannerActivity.kt    # Camera QR code scanner (ZXing)
│           │   └── ScreenStreamService.kt  # MediaProjection capture & WS streaming
│           └── res/                        # Layouts, themes, and string resources
└── README.md
```

---

## Key Upgrades

- **Automatic LAN IP Detection:** No more hardcoded IP addresses — the relay detects your primary IPv4 LAN interface automatically and exposes it via `/api/info`.
- **Hardened Relay Security:** Ephemeral CSPRNG fallback when `JWT_SECRET` is unset, strict `deviceId` & ADB serial validation, shell-injection-safe `execFileSync` / ADB keyevent allowlisting, path-traversal-safe static file serving, and security headers.
- **USB Auto-Connect & Wi-Fi QR Pairing:** Plug in over USB debugging for instant reverse-tunnel streaming without scanning, or scan the high-contrast QR over Wi-Fi.
- **Upgraded Operator Dashboard:** Editable Device ID, Refresh QR & Copy Link buttons, live JPEG Quality selector (`30%`–`90%`), Notification Shade toggle, PNG Screenshot capture, standalone pop-out window with accurate aspect-ratio touch mapping, and automatic token refresh on expiry (`4001`).
- **Modernized Android App:** Replaced deprecated `startActivityForResult` with `ActivityResultContracts`, added a **Stop** action directly in the foreground notification, runtime quality updates, exponential backoff reconnects, and safe resource cleanup.

---

## API Endpoints

| Endpoint | Description |
| :--- | :--- |
| `GET /health` | Lightweight health check (`status`, `uptimeSeconds`, `activeSessions`) |
| `GET /api/info` | Detected LAN IP, port, token TTL, `wsHost`, and active session summary |
| `GET /api/sessions` | Active session summary without exposing tokens |
| `GET /pair?d=<deviceId>&h=<host>` | Mints a short-lived HS256 JWT and returns QR data URL + payload |
| `GET /api/usb/status` | Checks attached ADB devices for USB auto-connect |
| `GET /api/usb/connect?d=<deviceId>` | Sets up `adb reverse` and launches the Android app directly |

### Keyboard Shortcuts (Dashboard)

| Key | Action |
| :--- | :--- |
| `Esc` | Android Back |
| `Home` | Android Home |
| `F` | Toggle Fullscreen |
| `Q` | Toggle QR Overlay |
| `S` | Save Screenshot (PNG) |
| `R` | Refresh Pairing QR (when offline) |

---

## Cross-Platform Terminal CLI & Downloadable Packages

**Zero configuration required** — no `.env` file creation or editing needed. On first run, **Android Mirroring** automatically:
- Installs missing server dependencies if `node_modules` is absent.
- Generates and persists a secure JWT secret in `~/.android-mirroring/jwt.secret`.
- Detects your primary local network (LAN/Wi-Fi) IPv4 address.
- Binds to `0.0.0.0:8000` (and automatically tries the next free port if `8000` is busy).
- Opens the dashboard automatically in your browser (pass `--no-open` to disable).

Run **Android Mirroring** directly from your terminal on **Windows**, **Linux**, or **macOS**:

### Install CLI Globally

- **Linux / macOS:**
  ```bash
  ./scripts/install.sh
  ```
- **Windows (PowerShell):**
  ```powershell
  .\scripts\install.ps1
  ```
- **Via npm / npx:**
  ```bash
  npm install -g .
  android-mirroring
  ```

### CLI Options

By default the server binds to **`0.0.0.0:8000`** so other devices on your Wi-Fi / LAN (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`) can reach it.

```bash
android-mirroring --host 0.0.0.0 --port 8000
android-mirroring -H 127.0.0.1 -p 9000   # localhost-only override
HOST=0.0.0.0 PORT=8080 android-mirroring # environment variable override
```

On startup, the terminal prints both URLs:
```
Android Mirroring relay server started
  Binding:      0.0.0.0:8000
  Local URL:    http://127.0.0.1:8000
  Network URL:  http://<LOCAL_LAN_IP>:8000
```

### Downloadable Release Bundles (Windows, Linux, macOS)

Tagging a release (e.g. `git tag v1.1.0 && git push origin v1.1.0`) triggers [release.yml](.github/workflows/release.yml) to build and attach:
- `android-mirroring-win-x64.zip` (includes `android-mirroring.cmd`)
- `android-mirroring-linux-x64.tar.gz` (includes `android-mirroring`)
- `android-mirroring-macos-arm64.tar.gz` (includes `android-mirroring`)
- `android-mirroring-1.1.0.tgz` (npm tarball)

---

## Prerequisites

Before starting, ensure your system has:
- **Node.js** $\ge 18.0$ (for server relay)
- **Python 3** (or any static HTTP file server for dashboard)
- **Android Studio** (Giraffe+ / Hedgehog) or Android SDK with platform tools $\ge 34$
- **Network:** An Android device and your computer connected to the **same local Wi-Fi / LAN network** (or a publicly reachable domain with reverse proxy).

---

## Step-by-Step Execution Guide

### Step 1: Find Your Computer's LAN IP Address

Because the physical Android phone will connect to your relay over the network, `localhost` will not work from the phone. You need your computer's local IP address.

- **Linux / macOS:**
  ```bash
  ip route get 1.1.1.1 | awk '{print $7}'
  # or
  ifconfig | grep "inet "
  ```
- **Windows (PowerShell):**
  ```powershell
  Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias "Wi-Fi*","Ethernet*" | Select-Object IPAddress
  ```
*Example IP:* `192.168.1.50`

---

### Step 2: Configure and Start the Relay Server

1. Navigate to the `server/` directory:
   ```bash
   cd server
   ```

2. Configure `server/.env` (a template is available in `.env.example` at root):
   ```bash
   cp ../.env.example .env
   ```

3. Edit `.env` and set your computer's actual LAN IP:
   ```env
   JWT_SECRET=generate_with_openssl_rand_hex_32
   PORT=8443
   TOKEN_TTL_SECONDS=120
   PUBLIC_WS_URL=ws://192.168.1.50:8443/ws
   ```
   *(Replace `192.168.1.50` with the LAN IP found in Step 1).*

4. Install dependencies and launch the server:
   ```bash
   npm install
   npm start
   ```

   You should see:
   ```
   Relay listening on :8443
   Pairing endpoint:   http://localhost:8443/pair?d=device-01
   ```

5. Verify the server is responding:
   ```bash
   curl "http://localhost:8443/pair?d=device-01"
   ```
   The endpoint will return a JSON payload with `deviceId`, `token`, and `qrDataUrl`.

---

### Step 3: Launch the Operator Dashboard

1. In a new terminal window, navigate to the `dashboard/` folder:
   ```bash
   cd dashboard
   ```

2. Start a static file server:
   ```bash
   python3 -m http.server 8080
   ```

3. Open your browser:
   - On the same machine: [http://localhost:8080](http://localhost:8080)
   - From another computer on the LAN: `http://192.168.1.50:8080`

4. In the dashboard:
   - Enter your desired Device ID (default is `device-01`).
   - Click **"Generate Pairing QR"**. The styled QR code will appear.
   - Click **"Connect Viewer"** to place the dashboard in listening mode.

---

### Step 4: Build and Install the Android App

1. Open `android-app/` in **Android Studio**.
2. Connect your Android phone via USB (with **USB Debugging** enabled) or set up wireless debugging.
3. Click **Run $\blacktriangleright$** in Android Studio to build and install the application on your device.
   *(Or build via CLI: `./gradlew assembleDebug` and install with `adb install -r app/build/outputs/apk/debug/app-debug.apk`).*

---

### Step 5: Pair and Stream the Screen

1. Open **Android Mirroring** on your Android device.
2. Tap **"Scan QR"** and point the camera at the QR code displayed on the Operator Dashboard.
3. The WebSocket URL and pairing token will automatically populate.
4. Tap **"Start Streaming"**.
5. Grant the on-screen **MediaProjection** system consent prompt (*"Start recording or casting with Android Mirroring?"*).
6. The dashboard canvas will immediately start rendering the live screen of your Android device!
7. To finish the session, tap **"Stop"** in the mobile app or click **"Disconnect"** in the dashboard.

---

## Security & Production Hardening

- **JWT Device Isolation:** Each token is cryptographically signed and bound to a specific `deviceId`. Connections are rejected if the query parameter does not match the token subject claim.
- **Enforced Single Viewer / Single Device:** The relay registry strictly permits at most one device and one viewer per active session ID.
- **Relay Backpressure Protection:** If a viewer network lags, frames are safely dropped rather than buffering indefinitely in Node.js memory.
- **TLS Termination for Production (`wss://`):**
  For deployment across public networks, terminate TLS at a reverse proxy (such as Caddy or Nginx) in front of port `8443`:
  ```nginx
  server {
      server_name relay.yourdomain.com;
      listen 443 ssl http2;

      location / {
          proxy_pass http://127.0.0.1:8443;
          proxy_http_version 1.1;
          proxy_set_header Upgrade $http_upgrade;
          proxy_set_header Connection "upgrade";
          proxy_set_header Host $host;
      }
  }
  ```
  Set `PUBLIC_WS_URL=wss://relay.yourdomain.com/ws` in `server/.env`.

---

## Troubleshooting

| Issue | Cause | Solution |
| :--- | :--- | :--- |
| **Android fails to connect after scanning QR** | `PUBLIC_WS_URL` in `.env` is set to `localhost` | Replace `localhost` in `server/.env` with your computer's LAN IP (e.g., `192.168.1.50`), restart the server, and regenerate the QR. |
| **Connection refused from Android** | Firewall blocking port `8443` | Ensure incoming TCP connections on port `8443` are allowed through your OS firewall (`sudo ufw allow 8443/tcp`). |
| **QR Code expired** | Token TTL exceeded (120s) | Click **"Generate Pairing QR"** on the dashboard to mint a fresh token and scan again. |
| **Device slot already taken (4002)** | Stale connection on same `deviceId` | Restart the relay server or enter a different Device ID (e.g., `device-02`) in the dashboard. |
| **Screen capture permission denied** | User cancelled on-screen prompt | Tap **"Start Streaming"** again and select **"Start now"** on the Android system permission dialog. |
