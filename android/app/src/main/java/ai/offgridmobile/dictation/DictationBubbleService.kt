package ai.offgridmobile.dictation

import ai.offgridmobile.R
import android.accessibilityservice.AccessibilityService
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.Region
import android.os.Build
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.provider.Settings
import android.os.Vibrator
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.res.ResourcesCompat
import kotlin.math.abs

/**
 * Off Grid AI dictation as a bubble over your own keyboard, in any app (Android). When you are in a
 * text box, a small mic sits beside the keyboard: tap it, speak, tap again (or hold it while you
 * speak) and the words are written into that box by the app's own transcription. It never shows on
 * a password box, reads only the box you are in, and keeps nothing.
 */
class DictationBubbleService : AccessibilityService(), DictationTarget {

    private enum class State { IDLE, LISTENING, WRITING }

    private val main = Handler(Looper.getMainLooper())
    private val recording by lazy { DictationRecorder(this, this) }
    private var state = State.IDLE
    private var wm: WindowManager? = null
    private var root: LinearLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var mic: ImageView? = null
    private var ring: View? = null
    private var label: TextView? = null
    private var shown = false
    /** The box the words go into: the one you were in when you started speaking. */
    private var field: AccessibilityNodeInfo? = null
    /** Where you dragged the bubble to, from the top of the screen; null keeps it above the keyboard. */
    private var pinnedY: Int? = null
    private var level = 0f
    private var palette = DictationPalette.LIGHT

    override fun onServiceConnected() {
        super.onServiceConnected()
        wm = getSystemService(WINDOW_SERVICE) as WindowManager
        pinnedY = getSharedPreferences(PREFS, MODE_PRIVATE).getInt(KEY_Y, -1).takeIf { it >= 0 }
        build()
    }

    override fun onDestroy() {
        recording.discard()
        root?.let { if (shown) wm?.removeView(it) }
        shown = false
        super.onDestroy()
    }

    override fun onInterrupt() = Unit

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (state != State.IDLE) return
        val focused = findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        val usable = focused != null && focused.isEditable && !focused.isPassword && focused.packageName != packageName
        // The dictation keyboard has its own mic: the bubble steps aside while it is the keyboard.
        val ownKeyboard = Settings.Secure.getString(contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD)
            .orEmpty().startsWith("$packageName/")
        if (usable && !ownKeyboard) show() else hide()
    }

    // ── The bubble ────────────────────────────────────────────────────────────────────────────────

    @SuppressLint("ClickableViewAccessibility")
    private fun build() {
        palette = DictationPalette.of(this)
        val c = palette
        val size = dp(56)
        ring = View(this).apply {
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(c.primary) }
            alpha = 0f
        }
        mic = ImageView(this).apply {
            setImageResource(R.drawable.ic_dictation_mic)
            setColorFilter(c.onHero)
            scaleType = ImageView.ScaleType.CENTER
            background = pressable(c.hero, c.heroBorder, c.press, size / 2f)
            elevation = dp(6).toFloat()
            contentDescription = getString(R.string.dictation_speak)
            isClickable = true
        }
        val micBox = FrameLayout(this).apply {
            clipChildren = false
            setPadding(dp(12), dp(12), dp(12), dp(12))
            addView(ring, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
            addView(mic, FrameLayout.LayoutParams(size, size, Gravity.CENTER))
        }
        // The label beside the bubble says what it is doing, on the app's surface, in Geist.
        label = TextView(this).apply {
            typeface = ResourcesCompat.getFont(this@DictationBubbleService, R.font.geist_regular)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTextColor(c.text)
            setPadding(dp(12), dp(8), dp(12), dp(8))
            // Live words keep the newest part in view: two lines, cut at the start.
            maxWidth = resources.displayMetrics.widthPixels - dp(120)
            maxLines = 2
            ellipsize = android.text.TextUtils.TruncateAt.START
            background = pressable(c.key, c.borderLight, c.press, dp(16).toFloat())
            elevation = dp(2).toFloat()
            visibility = View.GONE
            setOnClickListener { setupLink?.let { openSetup(it) } }
        }
        root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            addView(label)
            addView(micBox)
        }
        params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.END }
        mic?.setOnTouchListener(Touch())
    }

    /** Tap to start and stop; hold to talk and let go to write; drag up or down to move it. */
    private inner class Touch : View.OnTouchListener {
        private var downY = 0f
        private var startY = 0
        private var dragging = false
        private var held = false
        private val slop = ViewConfiguration.get(this@DictationBubbleService).scaledTouchSlop
        private val hold = Runnable {
            if (!dragging && state == State.IDLE) {
                held = true
                start()
            }
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouch(view: View, event: MotionEvent): Boolean {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downY = event.rawY; startY = params?.y ?: 0; dragging = false; held = false
                    view.isPressed = true
                    main.postDelayed(hold, HOLD_MS)
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!held && state == State.IDLE && abs(event.rawY - downY) > slop) {
                        dragging = true
                        main.removeCallbacks(hold)
                        view.isPressed = false
                        params?.let { it.y = (startY + (event.rawY - downY)).toInt().coerceAtLeast(0); place(it) }
                    }
                }
                MotionEvent.ACTION_UP -> {
                    main.removeCallbacks(hold)
                    view.isPressed = false
                    when {
                        dragging -> params?.y?.let { y ->
                            pinnedY = y
                            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt(KEY_Y, y).apply()
                        }
                        held -> finish()
                        state == State.IDLE -> start()
                        state == State.LISTENING -> finish()
                    }
                }
                MotionEvent.ACTION_CANCEL -> {
                    main.removeCallbacks(hold)
                    view.isPressed = false
                    if (held) finish()
                }
            }
            return true
        }
    }

    private fun show() {
        val view = root ?: return
        val p = params ?: return
        p.x = dp(4)
        p.y = pinnedY ?: aboveKeyboard()
        if (!shown) {
            view.alpha = 0f
            view.scaleX = 0.8f; view.scaleY = 0.8f
            wm?.addView(view, p)
            shown = true
            view.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(if (animationsOff()) 0 else 180).start()
        } else {
            place(p)
        }
    }

    private fun hide() {
        val view = root ?: return
        if (!shown) return
        shown = false
        view.animate().alpha(0f).scaleX(0.8f).scaleY(0.8f).setDuration(if (animationsOff()) 0 else 140)
            .withEndAction { if (!shown) runCatching { wm?.removeView(view) } }.start()
    }

    private fun place(p: WindowManager.LayoutParams) {
        root?.let { if (shown) runCatching { wm?.updateViewLayout(it, p) } }
    }

    /** Just above the keyboard, at the right edge, where your thumb already is. */
    private fun aboveKeyboard(): Int {
        val bounds = Rect()
        val keyboard = windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD }
        if (keyboard != null) {
            // Many keyboards draw in a full-screen window; the part you can touch is the keyboard itself.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val region = Region()
                keyboard.getRegionInScreen(region)
                bounds.set(region.bounds)
            } else {
                keyboard.getBoundsInScreen(bounds)
            }
        }
        val top = if (bounds.height() > 0) bounds.top else (resources.displayMetrics.heightPixels * 0.62f).toInt()
        return (top - dp(80) - dp(4)).coerceAtLeast(0)
    }

    // ── Speaking ──────────────────────────────────────────────────────────────────────────────────

    private var setupLink: String? = null

    private fun start() {
        field = findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        when (recording.start(live = true, onLevel = ::onLevel)) {
            DictationRecorder.Start.STARTED -> {
                tick()
                setState(State.LISTENING)
            }
            DictationRecorder.Start.NO_MIC -> {
                say(getString(R.string.dictation_needs_mic), "offgrid://dictation/mic")
                openSetup("offgrid://dictation/mic")
            }
            DictationRecorder.Start.BUSY -> say(getString(R.string.dictation_mic_busy))
        }
    }

    private fun finish() {
        tick()
        when (recording.finish()) {
            DictationRecorder.Finish.SENT -> setState(State.WRITING)
            DictationRecorder.Finish.TOO_SHORT -> { setState(State.IDLE); say(getString(R.string.dictation_too_short)) }
            DictationRecorder.Finish.FAILED -> { setState(State.IDLE); say(getString(R.string.dictation_failed)) }
            DictationRecorder.Finish.NOT_RECORDING -> setState(State.IDLE)
        }
    }

    override fun onTranscript(text: String) {
        main.post {
            val words = text.trim()
            setState(State.IDLE)
            if (words.isEmpty()) {
                say(getString(R.string.dictation_heard_nothing))
                return@post
            }
            if (!write(words)) say(getString(R.string.dictation_copied))
        }
    }

    /** The words so far, beside the bubble, while you talk. */
    override fun onPartial(text: String) {
        main.post { if (state == State.LISTENING) status(text) }
    }

    override fun onNeedsModel() {
        main.post {
            setState(State.IDLE)
            say(getString(R.string.dictation_needs_model), "offgrid://dictation/model")
        }
    }

    override fun onFailure(message: String) {
        main.post {
            setState(State.IDLE)
            say(message)
        }
    }

    /** Put the words at the cursor of the box you were in, with a space before them when needed. */
    private fun write(words: String): Boolean {
        val box = field?.takeIf { it.refresh() } ?: findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (box == null || !box.isEditable) return copy(words)
        val current = if (box.isShowingHintText) "" else box.text?.toString().orEmpty()
        val from = box.textSelectionStart.takeIf { it in 0..current.length } ?: current.length
        val to = box.textSelectionEnd.takeIf { it in from..current.length } ?: from
        val before = current.substring(0, from)
        val spaced = if (before.isNotEmpty() && !before.endsWith(" ") && !before.endsWith("\n")) " $words" else words
        val next = before + spaced + current.substring(to)
        val set = box.performAction(
            AccessibilityNodeInfo.ACTION_SET_TEXT,
            Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, next) },
        )
        if (!set) {
            copy(spaced)
            return box.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        }
        val cursor = before.length + spaced.length
        box.performAction(
            AccessibilityNodeInfo.ACTION_SET_SELECTION,
            Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, cursor)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, cursor)
            },
        )
        return true
    }

    /** When no box takes the words, they wait on the clipboard. */
    private fun copy(words: String): Boolean {
        (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Dictation", words))
        return false
    }

    // ── States ────────────────────────────────────────────────────────────────────────────────────

    private fun setState(next: State) = main.post {
        state = next
        setupLink = null
        level = 0f
        val ring = ring ?: return@post
        val mic = mic ?: return@post
        when (next) {
            State.IDLE -> {
                ring.animate().alpha(0f).scaleX(1f).scaleY(1f).setDuration(200).start()
                mic.setImageResource(R.drawable.ic_dictation_mic)
                mic.alpha = 1f
                mic.contentDescription = getString(R.string.dictation_speak)
                label?.visibility = View.GONE
                onAccessibilityEvent(null)
            }
            State.LISTENING -> {
                ring.alpha = 0.18f; ring.scaleX = 1.08f; ring.scaleY = 1.08f
                mic.setImageResource(R.drawable.ic_dictation_stop)
                mic.contentDescription = getString(R.string.dictation_stop)
                status(getString(R.string.dictation_bubble_listening))
            }
            State.WRITING -> {
                ring.animate().alpha(0f).setDuration(200).start()
                mic.setImageResource(R.drawable.ic_dictation_mic)
                mic.alpha = 0.6f
                status(getString(R.string.dictation_writing))
            }
        }
    }

    private fun onLevel(heard: Float) = main.post {
        val ring = ring ?: return@post
        if (state != State.LISTENING || animationsOff()) return@post
        level = level * 0.6f + heard * 0.4f
        ring.scaleX = 1.08f + 0.45f * level
        ring.scaleY = ring.scaleX
        ring.alpha = 0.16f + 0.24f * level
    }

    private fun status(text: String) {
        label?.apply {
            this.text = text
            setTextColor(palette.text)
            visibility = View.VISIBLE
        }
    }

    /** A message beside the bubble for a few seconds; with a link, a tap opens its setup step. */
    private fun say(text: String, link: String? = null) = main.post {
        status(text)
        setupLink = link
        if (link != null) label?.setTextColor(palette.link)
        show()
        main.postDelayed({ if (state == State.IDLE) { label?.visibility = View.GONE; setupLink = null } }, SAY_MS)
    }

    private fun tick() {
        val vibrator = getSystemService(VIBRATOR_SERVICE) as? Vibrator ?: return
        vibrator.vibrate(VibrationEffect.createPredefined(VibrationEffect.EFFECT_TICK))
    }

    private fun openSetup(link: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            startActivity(intent)
        } catch (error: ActivityNotFoundException) {
            packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }

    companion object {
        private const val PREFS = "dictation_bubble"
        private const val KEY_Y = "y"
        private const val HOLD_MS = 350L
        private const val SAY_MS = 4000L
    }
}
