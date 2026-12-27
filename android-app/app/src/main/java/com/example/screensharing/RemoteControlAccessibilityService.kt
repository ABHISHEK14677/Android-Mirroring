package com.example.screensharing

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Enables cable-free wireless remote touch, swipe, navigation, shade, and text input
 * over the existing WebSocket stream without requiring ADB or a USB cable.
 */
class RemoteControlAccessibilityService : AccessibilityService() {

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        Log.d(TAG, "RemoteControlAccessibilityService connected")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Events not required; service is used purely for gesture/action dispatch.
    }

    override fun onInterrupt() {
        Log.d(TAG, "RemoteControlAccessibilityService interrupted")
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        Log.d(TAG, "RemoteControlAccessibilityService destroyed")
        super.onDestroy()
    }

    fun performTap(u: Double, v: Double): Boolean {
        val metrics = resources.displayMetrics
        val x = (u.coerceIn(0.0, 1.0) * metrics.widthPixels).toFloat()
        val y = (v.coerceIn(0.0, 1.0) * metrics.heightPixels).toFloat()
        val path = Path().apply { moveTo(x, y) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 50))
            .build()
        return dispatchGesture(gesture, null, null)
    }

    fun performSwipe(u1: Double, v1: Double, u2: Double, v2: Double, durationMs: Long): Boolean {
        val metrics = resources.displayMetrics
        val x1 = (u1.coerceIn(0.0, 1.0) * metrics.widthPixels).toFloat()
        val y1 = (v1.coerceIn(0.0, 1.0) * metrics.heightPixels).toFloat()
        val x2 = (u2.coerceIn(0.0, 1.0) * metrics.widthPixels).toFloat()
        val y2 = (v2.coerceIn(0.0, 1.0) * metrics.heightPixels).toFloat()
        val dur = durationMs.coerceIn(50L, 2000L)
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, dur))
            .build()
        return dispatchGesture(gesture, null, null)
    }

    fun performKey(keyName: String): Boolean {
        return when (keyName.trim().uppercase()) {
            "BACK", "ESCAPE" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "HOME" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "RECENTS" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            "POWER" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
            } else {
                false
            }
            "NOTIFICATIONS" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            "COLLAPSE_NOTIFICATIONS" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                performGlobalAction(GLOBAL_ACTION_DISMISS_NOTIFICATION_SHADE)
            } else {
                false
            }
            else -> false
        }
    }

    fun performTextInput(text: String): Boolean {
        if (text.isEmpty()) return false
        val root = rootInActiveWindow ?: return false
        val target = findFocusedEditable(root) ?: return false
        val current = target.text?.toString() ?: ""
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, current + text)
        }
        return target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    private fun findFocusedEditable(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable && node.isFocused) return node
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val found = findFocusedEditable(child)
            if (found != null) return found
        }
        return null
    }

    companion object {
        private const val TAG = "RemoteControlA11y"

        @Volatile
        var instance: RemoteControlAccessibilityService? = null
            private set

        val isEnabled: Boolean
            get() = instance != null
    }
}
