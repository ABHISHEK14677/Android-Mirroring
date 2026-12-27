package com.example.screensharing

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var statusText: TextView
    private lateinit var relayUrlInput: EditText
    private lateinit var tokenInput: EditText

    private val projectionManager by lazy {
        getSystemService(MediaProjectionManager::class.java)
    }

    private val captureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == RESULT_OK && result.data != null) {
            val wsUrl = relayUrlInput.text.toString().trim()
            if (!wsUrl.startsWith("ws://") && !wsUrl.startsWith("wss://")) {
                Toast.makeText(this, "Scan a valid pairing QR or enter a ws:// / wss:// URL first", Toast.LENGTH_LONG).show()
                statusText.text = "Invalid relay URL."
                return@registerForActivityResult
            }
            val svc = Intent(this, ScreenStreamService::class.java).apply {
                putExtra("resultCode", result.resultCode)
                putExtra("data", result.data)
                putExtra("wsUrl", wsUrl)
            }
            ContextCompat.startForegroundService(this, svc)
            statusText.text = "Streaming…"
            moveTaskToBack(true)
        } else {
            statusText.text = "Screen capture permission cancelled."
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        statusText = findViewById(R.id.statusText)
        relayUrlInput = findViewById(R.id.relayUrlInput)
        tokenInput = findViewById(R.id.tokenInput)
        val scanQrBtn = findViewById<Button>(R.id.scanQrBtn)
        val startBtn = findViewById<Button>(R.id.startBtn)
        val stopBtn = findViewById<Button>(R.id.stopBtn)
        val enableTouchBtn = findViewById<Button>(R.id.enableTouchBtn)

        enableTouchBtn.setOnClickListener {
            try {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                Toast.makeText(
                    this,
                    "Enable \"Android Mirroring\" under Accessibility for cable-free touch",
                    Toast.LENGTH_LONG
                ).show()
            } catch (e: Exception) {
                Toast.makeText(this, "Open Settings → Accessibility manually", Toast.LENGTH_LONG).show()
            }
        }

        scanQrBtn.setOnClickListener {
            startActivity(Intent(this, QrScannerActivity::class.java))
        }

        startBtn.setOnClickListener {
            val wsUrl = relayUrlInput.text.toString().trim()
            if (!wsUrl.startsWith("ws://") && !wsUrl.startsWith("wss://")) {
                Toast.makeText(this, "Scan a pairing QR or enter a valid relay URL first", Toast.LENGTH_LONG).show()
                return@setOnClickListener
            }
            requestNotificationPermissionIfNeeded()
            captureLauncher.launch(getCaptureIntent())
        }

        stopBtn.setOnClickListener {
            stopService(Intent(this, ScreenStreamService::class.java))
            statusText.text = "Stopped."
        }

        val createdByBtn = findViewById<TextView>(R.id.createdByBtn)
        createdByBtn.setOnClickListener {
            val linkedInIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://www.linkedin.com/in/abhishek14677/")
            )
            startActivity(linkedInIntent)
        }

        val incomingUrl = intent.getStringExtra(QrScannerActivity.EXTRA_URL) ?: intent.getStringExtra("url")
        incomingUrl?.let { applyPayload(it) }
    }

    override fun onResume() {
        super.onResume()
        val enableTouchBtn = findViewById<Button>(R.id.enableTouchBtn)
        if (RemoteControlAccessibilityService.isEnabled) {
            enableTouchBtn.text = "Wireless Touch: Enabled"
            enableTouchBtn.setBackgroundResource(R.drawable.bg_btn_success)
            enableTouchBtn.setTextColor(0xFF04150C.toInt())
        } else {
            enableTouchBtn.text = "Enable Wireless Touch (Accessibility)"
            enableTouchBtn.setBackgroundResource(R.drawable.bg_input)
            enableTouchBtn.setTextColor(0xFFF4F7FC.toInt())
        }
        if (ScreenStreamService.isRunning) {
            statusText.text = "Streaming…"
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        val incomingUrl = intent?.getStringExtra(QrScannerActivity.EXTRA_URL) ?: intent?.getStringExtra("url")
        incomingUrl?.let { applyPayload(it) }
    }

    private fun getCaptureIntent(): Intent {
        return if (Build.VERSION.SDK_INT >= 34) {
            val config = MediaProjectionConfig.createConfigForUserChoice()
            projectionManager.createScreenCaptureIntent(config)
        } else {
            projectionManager.createScreenCaptureIntent()
        }
    }

    private fun applyPayload(url: String) {
        try {
            val normalized = when {
                url.startsWith("rsx://") -> url.replaceFirst("rsx://", "http://")
                url.startsWith("ws://") -> url.replaceFirst("ws://", "http://")
                url.startsWith("wss://") -> url.replaceFirst("wss://", "https://")
                else -> url
            }
            val uri = Uri.parse(normalized)
            val authority = uri.authority
            if (authority.isNullOrBlank()) {
                Toast.makeText(this, "Invalid pairing QR payload", Toast.LENGTH_LONG).show()
                statusText.text = "Invalid QR payload."
                return
            }
            val scheme = if (url.startsWith("wss://") || url.startsWith("https://")) "wss" else "ws"
            val wsUrl = "$scheme://$authority/ws"
            val token = uri.getQueryParameter("t") ?: ""
            val deviceId = uri.getQueryParameter("d") ?: "device-01"

            if (token.isBlank()) {
                Toast.makeText(this, "QR code is missing a pairing token", Toast.LENGTH_LONG).show()
                statusText.text = "Missing token."
                return
            }

            relayUrlInput.setText("$wsUrl?role=device&d=${Uri.encode(deviceId)}&t=${Uri.encode(token)}")
            tokenInput.setText(token)
            statusText.text = "Connecting…"

            requestNotificationPermissionIfNeeded()
            captureLauncher.launch(getCaptureIntent())
        } catch (e: Exception) {
            Toast.makeText(this, "Failed to parse pairing URL", Toast.LENGTH_LONG).show()
            statusText.text = "Invalid QR payload."
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33 &&
            ActivityCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }
}
