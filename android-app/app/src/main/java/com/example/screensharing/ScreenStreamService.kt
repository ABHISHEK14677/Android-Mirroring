package com.example.screensharing

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

class ScreenStreamService : Service() {

    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var webSocket: WebSocket? = null
    private var handlerThread: HandlerThread? = null
    private var backgroundHandler: Handler? = null

    @Volatile private var streaming = false
    @Volatile private var isEncoding = false
    @Volatile private var jpegQuality = 50
    private var attemptedUsbFallback = false
    private var reconnectAttempts = 0

    private var reusableFullBitmap: Bitmap? = null
    private var reusableCroppedBitmap: Bitmap? = null
    private var reusableCanvas: Canvas? = null
    private var srcRect: Rect? = null
    private var dstRect: Rect? = null
    private val reusableOutStream = ByteArrayOutputStream(128 * 1024)
    private var frameCounter = 0
    private var lastWsUrl: String = ""
    private var isDestroyed = false
    private val reconnectHandler = Handler(Looper.getMainLooper())
    private var reconnectRunnable: Runnable? = null

    private val okHttp = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(0, TimeUnit.SECONDS)
        .build()

    override fun onCreate() {
        super.onCreate()
        handlerThread = HandlerThread("ScreenCaptureThread", android.os.Process.THREAD_PRIORITY_URGENT_DISPLAY).apply { start() }
        backgroundHandler = Handler(handlerThread!!.looper)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent == null) return START_NOT_STICKY
        if (intent.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        val resultCode = intent.getIntExtra("resultCode", -1)
        val data: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra("data", Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra("data")
        }
        val wsUrl = intent.getStringExtra("wsUrl")

        if (data == null || wsUrl.isNullOrBlank() || (!wsUrl.startsWith("ws://") && !wsUrl.startsWith("wss://"))) {
            Log.e(TAG, "Invalid service start intent: missing projection data or wsUrl")
            stopSelf()
            return START_NOT_STICKY
        }

        // Android 14–16: MUST call startForeground(MEDIA_PROJECTION) immediately before any projection API
        startAsForeground("Connecting…")

        // Release any previous capture session before starting a new one
        releaseCapture()

        isRunning = true
        lastWsUrl = wsUrl
        attemptedUsbFallback = false
        reconnectAttempts = 0

        val pm = getSystemService(MediaProjectionManager::class.java)
        val proj = try {
            pm.getMediaProjection(resultCode, data)
        } catch (e: SecurityException) {
            Log.e(TAG, "MediaProjection denied or foreground service type mismatch", e)
            stopSelf()
            return START_NOT_STICKY
        }
        if (proj == null) {
            Log.e(TAG, "getMediaProjection returned null")
            stopSelf()
            return START_NOT_STICKY
        }
        projection = proj
        val bgHandler = backgroundHandler ?: Handler(Looper.getMainLooper())
        proj.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                Log.d(TAG, "MediaProjection stopped")
                stopSelf()
            }
        }, bgHandler)

        val metrics = resources.displayMetrics
        // 544 width aligns with 64-byte row stride boundary, minimizing row padding copies
        val targetWidth = 544
        val targetHeight = ((targetWidth.toFloat() / metrics.widthPixels) * metrics.heightPixels).toInt()
        val streamWidth = targetWidth
        val streamHeight = if (targetHeight % 2 == 0) targetHeight else targetHeight + 1
        val streamDpi = (metrics.densityDpi * (targetWidth.toFloat() / metrics.widthPixels)).toInt()

        Log.d(TAG, "Screen resolution: ${metrics.widthPixels}x${metrics.heightPixels}, stream resolution: ${streamWidth}x${streamHeight}")

        val reader = ImageReader.newInstance(streamWidth, streamHeight, PixelFormat.RGBA_8888, 4)
        imageReader = reader
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            reader.surface.setFrameRate(
                120.0f,
                android.view.Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE,
                android.view.Surface.CHANGE_FRAME_RATE_ALWAYS
            )
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            reader.surface.setFrameRate(120.0f, android.view.Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE)
        }

        virtualDisplay = proj.createVirtualDisplay(
            "RemoteScreenQR", streamWidth, streamHeight, streamDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface, null, bgHandler
        )

        val isUsb = wsUrl.contains("127.0.0.1") || wsUrl.contains("localhost")
        // Generous queue headroom avoids frame drops during Wi-Fi TCP bursts while keeping low latency
        val maxBacklogBytes = if (isUsb) 384 * 1024 else 256 * 1024
        jpegQuality = if (isUsb) 50 else 30

        connectWebSocket(wsUrl)

        reader.setOnImageAvailableListener({ r ->
            val image = r.acquireLatestImage() ?: return@setOnImageAvailableListener
            val ws = webSocket
            if (!streaming || isEncoding || ws == null) {
                image.close()
                return@setOnImageAvailableListener
            }
            if (ws.queueSize() > maxBacklogBytes) {
                image.close()
                return@setOnImageAvailableListener
            }
            isEncoding = true
            try {
                val jpeg = imageToJpeg(image, jpegQuality)
                ws.send(jpeg.toByteString())
                frameCounter++
                if (frameCounter % 300 == 1) {
                    Log.d(TAG, "Sent frame #$frameCounter (${jpeg.size / 1024} KB, q=$jpegQuality)")
                }
            } catch (e: Exception) {
                Log.e(TAG, "frame encode failed", e)
            } finally {
                image.close()
                isEncoding = false
            }
        }, bgHandler)

        return START_NOT_STICKY
    }

    private fun connectWebSocket(url: String) {
        if (isDestroyed) return
        lastWsUrl = url
        Log.d(TAG, "Connecting to WebSocket: $url")
        val req = Request.Builder().url(url).build()
        webSocket = okHttp.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                Log.d(TAG, "WebSocket connected! Streaming started.")
                streaming = true
                reconnectAttempts = 0
                updateNotification("Screen sharing active")
                // Report wireless control capability so the relay avoids duplicate ADB input
                val caps = JSONObject()
                    .put("type", "capabilities")
                    .put("accessibility", RemoteControlAccessibilityService.isEnabled)
                webSocket.send(caps.toString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val json = JSONObject(text)
                    when (json.optString("type")) {
                        "config" -> if (json.has("quality")) {
                            val q = json.optInt("quality", jpegQuality)
                            jpegQuality = q.coerceIn(20, 95)
                            Log.d(TAG, "Updated JPEG quality to $jpegQuality")
                        }
                        "tap" -> RemoteControlAccessibilityService.instance?.performTap(
                            json.optDouble("x", -1.0),
                            json.optDouble("y", -1.0)
                        )
                        "swipe" -> RemoteControlAccessibilityService.instance?.performSwipe(
                            json.optDouble("x1", -1.0),
                            json.optDouble("y1", -1.0),
                            json.optDouble("x2", -1.0),
                            json.optDouble("y2", -1.0),
                            json.optLong("duration", 250L)
                        )
                        "key" -> RemoteControlAccessibilityService.instance?.performKey(
                            json.optString("key", "")
                        )
                        "notifications" -> RemoteControlAccessibilityService.instance?.performKey("NOTIFICATIONS")
                        "collapse-notifications" -> RemoteControlAccessibilityService.instance?.performKey("COLLAPSE_NOTIFICATIONS")
                        "text" -> RemoteControlAccessibilityService.instance?.performTextInput(
                            json.optString("text", "")
                        )
                    }
                } catch (_: Exception) {}
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                streaming = false
                Log.e(TAG, "WS failure: ${t.message}", t)
                if (isDestroyed) return
                // One-time fallback: if LAN IP fails, try USB reverse tunnel preserving the port
                if (!attemptedUsbFallback && !url.contains("127.0.0.1") && !url.contains("localhost")) {
                    attemptedUsbFallback = true
                    val portMatch = Regex("://[^:/]+:(\\d+)").find(url)
                    val fallbackPort = portMatch?.groupValues?.get(1) ?: "8000"
                    val fallbackUrl = url.replaceFirst(Regex("://[^/]+"), "://127.0.0.1:$fallbackPort")
                    Log.d(TAG, "LAN connection failed. Retrying once via USB reverse tunnel: $fallbackUrl")
                    connectWebSocket(fallbackUrl)
                    return
                }
                scheduleReconnect()
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                Log.d(TAG, "WS closed: $code $reason")
                streaming = false
                // Do not retry on normal close (1000) or invalid/expired token (4001)
                if (!isDestroyed && code != 1000 && code != 4001) {
                    scheduleReconnect()
                }
            }
        })
    }

    private fun scheduleReconnect() {
        if (isDestroyed || lastWsUrl.isEmpty()) return
        reconnectRunnable?.let { reconnectHandler.removeCallbacks(it) }
        val delayMs = (1500L shl reconnectAttempts.coerceAtMost(3)).coerceAtMost(15000L)
        reconnectAttempts++
        updateNotification("Reconnecting in ${delayMs / 1000}s…")
        reconnectRunnable = Runnable {
            if (!isDestroyed && !streaming) {
                Log.d(TAG, "Auto-reconnecting to stream (attempt $reconnectAttempts): $lastWsUrl")
                connectWebSocket(lastWsUrl)
            }
        }
        reconnectHandler.postDelayed(reconnectRunnable!!, delayMs)
    }

    /** Convert RGBA_8888 Image -> JPEG bytes with reusable buffers */
    private fun imageToJpeg(image: Image, quality: Int): ByteArray {
        val plane = image.planes[0]
        val buffer = plane.buffer
        val pixelStride = plane.pixelStride
        val rowStride = plane.rowStride
        val width = image.width
        val height = image.height

        val rowPadding = rowStride - pixelStride * width
        val bitmapWidth = width + rowPadding / pixelStride

        var fullBitmap = reusableFullBitmap
        if (fullBitmap == null || fullBitmap.width != bitmapWidth || fullBitmap.height != height) {
            fullBitmap?.recycle()
            fullBitmap = Bitmap.createBitmap(bitmapWidth, height, Bitmap.Config.ARGB_8888)
            reusableFullBitmap = fullBitmap
        }

        buffer.rewind()
        fullBitmap.copyPixelsFromBuffer(buffer)

        val targetBitmap: Bitmap
        if (rowPadding == 0) {
            targetBitmap = fullBitmap
        } else {
            var cropped = reusableCroppedBitmap
            if (cropped == null || cropped.width != width || cropped.height != height) {
                cropped?.recycle()
                cropped = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                reusableCroppedBitmap = cropped
                reusableCanvas = Canvas(cropped)
                srcRect = Rect(0, 0, width, height)
                dstRect = Rect(0, 0, width, height)
            }
            reusableCanvas!!.drawBitmap(fullBitmap, srcRect!!, dstRect!!, null)
            targetBitmap = cropped
        }

        reusableOutStream.reset()
        targetBitmap.compress(Bitmap.CompressFormat.JPEG, quality, reusableOutStream)
        return reusableOutStream.toByteArray()
    }

    private fun buildNotification(text: String): Notification {
        val stopIntent = Intent(this, ScreenStreamService::class.java).apply { action = ACTION_STOP }
        val stopPendingIntent = PendingIntent.getService(
            this, 0, stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return builder
            .setContentTitle("Android Mirroring")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPendingIntent)
            .build()
    }

    private fun startAsForeground(statusText: String) {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, "Screen Streaming", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val notif = buildNotification(statusText)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun updateNotification(text: String) {
        try {
            val nm = getSystemService(NotificationManager::class.java)
            nm?.notify(NOTIF_ID, buildNotification(text))
        } catch (_: Exception) {}
    }

    private fun releaseCapture() {
        streaming = false
        try { webSocket?.close(1000, "restarting") } catch (_: Exception) {}
        webSocket = null
        try { virtualDisplay?.release() } catch (_: Exception) {}
        virtualDisplay = null
        try { imageReader?.close() } catch (_: Exception) {}
        imageReader = null
        try { projection?.stop() } catch (_: Exception) {}
        projection = null
    }

    override fun onDestroy() {
        isDestroyed = true
        isRunning = false
        reconnectRunnable?.let { reconnectHandler.removeCallbacks(it) }
        releaseCapture()
        reusableFullBitmap?.recycle()
        reusableFullBitmap = null
        reusableCroppedBitmap?.recycle()
        reusableCroppedBitmap = null
        reusableCanvas = null
        srcRect = null
        dstRect = null
        reusableOutStream.reset()
        handlerThread?.quitSafely()
        okHttp.dispatcher.executorService.shutdown()
        okHttp.connectionPool.evictAll()
        Log.d(TAG, "ScreenStreamService destroyed")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "ScreenStreamService"
        private const val CHANNEL_ID = "stream_channel"
        private const val NOTIF_ID = 1
        const val ACTION_STOP = "com.example.screensharing.ACTION_STOP"

        @Volatile
        var isRunning: Boolean = false
            private set
    }
}
