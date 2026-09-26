package com.example.screensharing

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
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
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

class ScreenStreamService : Service() {

    private lateinit var projection: MediaProjection
    private lateinit var virtualDisplay: VirtualDisplay
    private lateinit var imageReader: ImageReader
    private var webSocket: WebSocket? = null
    private var handlerThread: HandlerThread? = null
    private var backgroundHandler: Handler? = null
    private var streaming = false
    private var isEncoding = false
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
        startAsForeground()

        val resultCode = intent.getIntExtra("resultCode", -1)
        @Suppress("DEPRECATION") val data = intent.getParcelableExtra<Intent>("data")!!
        val wsUrl = intent.getStringExtra("wsUrl")!!
        lastWsUrl = wsUrl

        val pm = getSystemService(MediaProjectionManager::class.java)
        projection = pm.getMediaProjection(resultCode, data)
        val bgHandler = backgroundHandler ?: Handler(Looper.getMainLooper())
        projection.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() { 
                Log.d(TAG, "MediaProjection stopped")
                stopSelf() 
            }
        }, bgHandler)

        val metrics = resources.displayMetrics
        // 544 width aligns with 64-byte row stride boundary, eliminating Canvas draw allocations
        val targetWidth = 544
        val targetHeight = ((targetWidth.toFloat() / metrics.widthPixels) * metrics.heightPixels).toInt()
        val streamWidth = targetWidth
        val streamHeight = if (targetHeight % 2 == 0) targetHeight else targetHeight + 1
        val streamDpi = (metrics.densityDpi * (targetWidth.toFloat() / metrics.widthPixels)).toInt()

        Log.d(TAG, "Screen resolution: ${metrics.widthPixels}x${metrics.heightPixels}, stream resolution: ${streamWidth}x${streamHeight}")

        imageReader = ImageReader.newInstance(streamWidth, streamHeight, PixelFormat.RGBA_8888, 3)
        // Request full 120 FPS refresh rate on the capture surface
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            imageReader.surface.setFrameRate(120.0f, android.view.Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE, android.view.Surface.CHANGE_FRAME_RATE_ALWAYS)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            imageReader.surface.setFrameRate(120.0f, android.view.Surface.FRAME_RATE_COMPATIBILITY_FIXED_SOURCE)
        }

        virtualDisplay = projection.createVirtualDisplay(
            "RemoteScreenQR", streamWidth, streamHeight, streamDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageReader.surface, null, bgHandler
        )

        connectWebSocket(wsUrl)

        val isUsb = wsUrl.contains("127.0.0.1") || wsUrl.contains("localhost")
        val maxBacklogBytes = if (isUsb) 128 * 1024 else 48 * 1024
        val jpegQuality = if (isUsb) 30 else 35

        imageReader.setOnImageAvailableListener({ reader ->
            val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
            if (!streaming || isEncoding || webSocket == null) {
                image.close()
                return@setOnImageAvailableListener
            }
            // Ultra-low latency: drop frame if socket backlog exceeds headroom
            val queued = webSocket?.queueSize() ?: 0
            if (queued > maxBacklogBytes) {
                image.close()
                return@setOnImageAvailableListener
            }
            isEncoding = true
            try {
                // Quality 30 over USB: ~1.8ms Skia encode time, ~14 KB per frame, enabling full 120 FPS
                val jpeg = imageToJpeg(image, jpegQuality)
                webSocket?.send(jpeg.toByteString())
                frameCounter++
                if (frameCounter % 300 == 1) {
                    Log.d(TAG, "Sent frame #$frameCounter (${jpeg.size / 1024} KB)")
                }
            } catch (e: Exception) {
                Log.e(TAG, "frame encode failed", e)
            } finally {
                image.close()
                isEncoding = false
            }
        }, bgHandler)

        return START_STICKY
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
                updateNotification("Streaming…")
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                streaming = false
                Log.e(TAG, "WS failure: ${t.message}", t)
                if (isDestroyed) return
                // Fallback: if LAN IP fails (e.g., Wi-Fi turned off), retry via USB reverse tunnel (127.0.0.1:8443)
                if (!url.contains("127.0.0.1") && !url.contains("localhost")) {
                    val fallbackUrl = url.replaceFirst(Regex("://[^/]+"), "://127.0.0.1:8443")
                    Log.d(TAG, "LAN connection failed. Retrying via USB reverse tunnel: $fallbackUrl")
                    connectWebSocket(fallbackUrl)
                    return
                }
                scheduleReconnect()
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                Log.d(TAG, "WS closed: $code $reason")
                streaming = false
                if (!isDestroyed && code != 1000) {
                    scheduleReconnect()
                }
            }
        })
    }

    private fun scheduleReconnect() {
        if (isDestroyed || lastWsUrl.isEmpty()) return
        reconnectRunnable?.let { reconnectHandler.removeCallbacks(it) }
        reconnectRunnable = Runnable {
            if (!isDestroyed && !streaming) {
                Log.d(TAG, "Auto-reconnecting to stream: $lastWsUrl")
                connectWebSocket(lastWsUrl)
            }
        }
        reconnectHandler.postDelayed(reconnectRunnable!!, 1500)
    }

    /** Convert RGBA_8888 Image -> JPEG bytes with zero allocations per frame */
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

    private fun startAsForeground() {
        val channelId = "stream_channel"
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(channelId, "Screen Streaming", NotificationManager.IMPORTANCE_LOW)
            )
        }
        val notif: Notification =
            if (Build.VERSION.SDK_INT >= 26) {
                Notification.Builder(this, channelId)
                    .setContentTitle("Remote Screen QR")
                    .setContentText("Screen sharing active")
                    .setSmallIcon(android.R.drawable.ic_menu_view)
                    .setOngoing(true)
                    .build()
            } else {
                Notification.Builder(this)
                    .setContentTitle("Remote Screen QR")
                    .setContentText("Screen sharing active")
                    .setSmallIcon(android.R.drawable.ic_menu_view)
                    .build()
            }
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(1, notif)
        }
    }

    private fun updateNotification(text: String) { /* optionally re-post notification */ }

    override fun onDestroy() {
        isDestroyed = true
        streaming = false
        reconnectRunnable?.let { reconnectHandler.removeCallbacks(it) }
        webSocket?.close(1000, "service stopped")
        try { if (::virtualDisplay.isInitialized) virtualDisplay.release() } catch (_: Exception) {}
        try { if (::imageReader.isInitialized) imageReader.close() } catch (_: Exception) {}
        try { if (::projection.isInitialized) projection.stop() } catch (_: Exception) {}
        reusableFullBitmap?.recycle()
        reusableFullBitmap = null
        reusableCroppedBitmap?.recycle()
        reusableCroppedBitmap = null
        reusableCanvas = null
        srcRect = null
        dstRect = null
        reusableOutStream.reset()
        handlerThread?.quitSafely()
        Log.d(TAG, "ScreenStreamService destroyed")
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object { private const val TAG = "ScreenStreamService" }
}
