package ai.offgridmobile.dictation

import ai.offgridmobile.R
import android.content.ActivityNotFoundException
import android.widget.FrameLayout
import androidx.core.content.res.ResourcesCompat
import android.content.Intent
import android.net.Uri
import android.graphics.drawable.GradientDrawable
import android.inputmethodservice.InputMethodService
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Off Grid AI dictation as an Android keyboard. Tap the mic, speak, tap again: the words are written
 * where you are typing, in any app. The audio is transcribed by the app's own transcription (the model
 * on this phone, or on your computer when you chose that), in a headless JS task; this class only
 * records and writes the result. The recording is deleted once it is transcribed.
 */
class DictationInputMethodService : InputMethodService(), DictationTarget {

    private enum class State { IDLE, LISTENING, WRITING }

    private var state = State.IDLE
    private val recording by lazy { DictationRecorder(this, this) }
    /** How loud you are, smoothed, for the ring round the mic. */
    private var level = 0f
    private var status: TextView? = null
    /** A setup step the status line opens on a tap (offgrid://dictation/…), while it names one. */
    private var setupLink: String? = null
    private var mic: ImageButton? = null
    private var halo: View? = null
    private var palette = DictationPalette.LIGHT
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate() {
        super.onCreate()
        current = this
    }

    override fun onDestroy() {
        recording.discard()
        if (current === this) current = null
        super.onDestroy()
    }

    override fun onCreateInputView(): View {
        // The app's own design (@offgrid/design): light or dark as the phone is, Geist for words.
        val c = DictationPalette.of(this)
        palette = c
        // The strip under the keys (the navigation bar) takes the panel's colour, so nothing shows below it.
        @Suppress("DEPRECATION")
        window?.window?.navigationBarColor = c.surface
        val sans = ResourcesCompat.getFont(this, R.font.geist_regular)

        // The panel is the app's surface, with the hairline edge its bars have.
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(c.surface)
        }
        root.addView(View(this).apply { setBackgroundColor(c.borderLight) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1))
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(16), dp(16), dp(16))
        }
        root.addView(body)

        status = TextView(this).apply {
            setTextColor(c.textSecondary)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = sans
            gravity = Gravity.CENTER
            minHeight = dp(24)
            text = getString(R.string.dictation_tap_to_speak)
            setOnClickListener { setupLink?.let { openSetup(it) } }
        }
        body.addView(status, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(8), 0, 0)
        }
        // A key is paper on the panel: the card fill, a hairline, a soft shadow, and a ripple on press.
        fun key(icon: Int, label: Int, onPress: () -> Unit) = ImageButton(this).apply {
            setImageResource(icon)
            setColorFilter(c.textSecondary)
            contentDescription = getString(label)
            tooltipText = getString(label)
            background = pressable(c.key, c.borderLight, c.press, dp(16).toFloat())
            elevation = dp(2).toFloat()
            setOnClickListener { onPress() }
        }
        val switcher = key(R.drawable.ic_dictation_globe, R.string.dictation_switch_keyboard) {
            if (!switchToNextInputMethod(false)) requestHideSelf(0)
        }
        // The mic is the one action: the app's emerald, lifted, with a ring that breathes while it listens.
        halo = View(this).apply {
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(c.primary) }
            alpha = 0f
        }
        mic = ImageButton(this).apply {
            setImageResource(R.drawable.ic_dictation_mic)
            setColorFilter(c.onHero)
            contentDescription = getString(R.string.dictation_speak)
            background = pressable(c.hero, c.heroBorder, c.press, dp(36).toFloat())
            elevation = dp(6).toFloat()
            setOnClickListener { toggle() }
        }
        val micBox = FrameLayout(this).apply {
            clipChildren = false
            addView(halo, FrameLayout.LayoutParams(dp(72), dp(72), Gravity.CENTER))
            addView(mic, FrameLayout.LayoutParams(dp(72), dp(72), Gravity.CENTER))
        }
        val backspace = key(R.drawable.ic_dictation_backspace, R.string.dictation_backspace) {
            sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
        }
        val enter = key(R.drawable.ic_dictation_return, R.string.dictation_return) { pressEnter() }
        val space = key(R.drawable.ic_dictation_space, R.string.dictation_space) {
            currentInputConnection?.commitText(" ", 1)
        }
        // Balanced: two keys a side in equal columns, so the mic sits on the centre line under the words.
        fun side(vararg keys: View, end: Boolean) = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = (if (end) Gravity.END else Gravity.START) or Gravity.CENTER_VERTICAL
            clipChildren = false
            keys.forEachIndexed { i, k ->
                addView(k, LinearLayout.LayoutParams(dp(52), dp(52)).apply { if (i > 0) marginStart = dp(8) })
            }
        }
        row.clipChildren = false
        body.clipChildren = false
        row.addView(side(switcher, space, end = false), LinearLayout.LayoutParams(0, dp(88), 1f))
        row.addView(micBox, LinearLayout.LayoutParams(dp(96), dp(88)))
        row.addView(side(backspace, enter, end = true), LinearLayout.LayoutParams(0, dp(88), 1f))
        body.addView(row)
        // Edge-to-edge (Android 15+): keep the keys above the navigation bar.
        ViewCompat.setOnApplyWindowInsetsListener(body) { view, insets ->
            val bottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
            view.setPadding(dp(16), dp(16), dp(16), dp(16) + bottom)
            insets
        }
        return root
    }

    /** The ring round the mic: shown while it listens, and it swells with your voice. */
    private fun ring(on: Boolean) {
        val ring = halo ?: return
        level = 0f
        if (on) {
            ring.alpha = 0.18f; ring.scaleX = 1.08f; ring.scaleY = 1.08f
        } else {
            ring.animate().alpha(0f).scaleX(1f).scaleY(1f).setDuration(200).start()
        }
    }

    private fun onLevel(heard: Float) = main.post {
        val ring = halo ?: return@post
        if (state != State.LISTENING || animationsOff()) return@post
        level = level * 0.6f + heard * 0.4f
        ring.scaleX = 1.08f + 0.4f * level
        ring.scaleY = ring.scaleX
        ring.alpha = 0.16f + 0.22f * level
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        // Leaving the field ends listening: nothing is recorded behind the person's back.
        if (state == State.LISTENING) {
            recording.discard()
            setState(State.IDLE)
        }
        super.onFinishInputView(finishingInput)
    }

    private fun toggle() {
        when (state) {
            State.IDLE -> startRecording()
            State.LISTENING -> finishRecording()
            State.WRITING -> Unit
        }
    }

    private fun startRecording() {
        when (recording.start(live = true, onLevel = ::onLevel)) {
            DictationRecorder.Start.STARTED -> setState(State.LISTENING)
            DictationRecorder.Start.NO_MIC -> {
                offerSetup(R.string.dictation_needs_mic, "offgrid://dictation/mic")
                openSetup("offgrid://dictation/mic")
            }
            DictationRecorder.Start.BUSY -> show(getString(R.string.dictation_mic_busy))
        }
    }

    /** The field a recording was made in, so its words never land in another one. */
    private var writingFor: String? = null

    private fun fieldId(): String? = currentInputEditorInfo?.let { "${it.packageName}:${it.fieldId}" }

    private fun finishRecording() {
        when (recording.finish()) {
            DictationRecorder.Finish.SENT -> { writingFor = fieldId(); setState(State.WRITING) }
            DictationRecorder.Finish.TOO_SHORT -> { setState(State.IDLE); show(getString(R.string.dictation_too_short)) }
            DictationRecorder.Finish.FAILED -> { setState(State.IDLE); show(getString(R.string.dictation_failed)) }
            DictationRecorder.Finish.NOT_RECORDING -> setState(State.IDLE)
        }
    }

    /** The transcript, from the JS task: write it where the person is typing. */
    override fun onTranscript(text: String) { main.post {
        val words = text.trim()
        val sameField = writingFor == null || writingFor == fieldId()
        writingFor = null
        if (!sameField) {
            // The person moved to another field while it was being written: drop it, never paste it there.
            setState(State.IDLE)
            return@post
        }
        if (words.isNotEmpty()) {
            val before = currentInputConnection?.getTextBeforeCursor(1, 0)?.toString().orEmpty()
            val spaced = if (before.isNotEmpty() && !before.endsWith(" ") && !before.endsWith("\n")) " $words" else words
            currentInputConnection?.commitText(spaced, 1)
        }
        setState(State.IDLE)
        if (words.isEmpty()) show(getString(R.string.dictation_heard_nothing))
    } }

    /** The words so far, in the status line, while the person talks. */
    override fun onPartial(text: String) {
        main.post { if (state == State.LISTENING) status?.text = text }
    }

    /** No transcription model chosen, from the JS task. */
    override fun onNeedsModel() {
        main.post { writingFor = null; setState(State.IDLE) }
        offerSetup(R.string.dictation_needs_model, "offgrid://dictation/model")
    }

    /** Why it could not be written, from the JS task. */
    override fun onFailure(message: String) {
        main.post { writingFor = null; setState(State.IDLE) }
        show(message)
    }

    private fun setState(next: State) = main.post {
        state = next
        setupLink = null
        status?.setTextColor(palette.textSecondary)
        ring(next == State.LISTENING)
        status?.text = getString(
            when (next) {
                State.IDLE -> R.string.dictation_tap_to_speak
                State.LISTENING -> R.string.dictation_listening
                State.WRITING -> R.string.dictation_writing
            }
        )
        mic?.isEnabled = next != State.WRITING
        mic?.alpha = if (next == State.WRITING) 0.5f else 1f
        mic?.setImageResource(if (next == State.LISTENING) R.drawable.ic_dictation_stop else R.drawable.ic_dictation_mic)
        mic?.contentDescription = getString(if (next == State.LISTENING) R.string.dictation_stop else R.string.dictation_speak)
    }

    private fun show(message: String) = main.post { status?.text = message }

    /** Say what is missing, in the accent colour, and open its setup step on a tap. */
    private fun offerSetup(message: Int, link: String) = main.post {
        status?.text = getString(message)
        status?.setTextColor(palette.link)
        setupLink = link
    }

    private fun pressEnter() {
        val options = currentInputEditorInfo?.imeOptions ?: 0
        val action = options and EditorInfo.IME_MASK_ACTION
        // A field that asks for no Enter action (a chat box, multi-line) gets a new line, never Send.
        val noEnterAction = (options and EditorInfo.IME_FLAG_NO_ENTER_ACTION) != 0
        if (!noEnterAction && action != EditorInfo.IME_ACTION_NONE && action != EditorInfo.IME_ACTION_UNSPECIFIED) {
            currentInputConnection?.performEditorAction(action)
        } else {
            sendDownUpKeyEvents(KeyEvent.KEYCODE_ENTER)
        }
    }

    /** Open the app at a setup step; the link stays in this app's own package. */
    private fun openSetup(link: String) {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            startActivity(intent)
        } catch (error: ActivityNotFoundException) {
            packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        }
    }


    companion object {
        @Volatile var current: DictationInputMethodService? = null
    }
}
