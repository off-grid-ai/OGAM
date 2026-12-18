package ai.offgridmobile.dictation

import ai.offgridmobile.R
import android.Manifest
import android.animation.ValueAnimator
import android.content.ActivityNotFoundException
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.drawable.RippleDrawable
import android.provider.Settings
import android.view.animation.AccelerateDecelerateInterpolator
import android.widget.FrameLayout
import androidx.core.content.res.ResourcesCompat
import android.content.Intent
import android.net.Uri
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.inputmethodservice.InputMethodService
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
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
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.HeadlessJsTaskService
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile

/**
 * Off Grid AI dictation as an Android keyboard. Tap the mic, speak, tap again: the words are written
 * where you are typing, in any app. The audio is transcribed by the app's own transcription (the model
 * on this phone, or on your computer when you chose that), in a headless JS task; this class only
 * records and writes the result. The recording is deleted once it is transcribed.
 */
class DictationInputMethodService : InputMethodService() {

    private enum class State { IDLE, LISTENING, WRITING }

    private var state = State.IDLE
    private var recorder: AudioRecord? = null
    private var recordingThread: Thread? = null
    private var recordingFile: File? = null
    private var status: TextView? = null
    /** A setup step the status line opens on a tap (offgrid://dictation/…), while it names one. */
    private var setupLink: String? = null
    private var mic: ImageButton? = null
    private var halo: View? = null
    private var breathing: ValueAnimator? = null
    private var palette = LIGHT
    private val main = Handler(Looper.getMainLooper())

    override fun onCreate() {
        super.onCreate()
        current = this
    }

    override fun onDestroy() {
        stopRecording(discard = true)
        if (current === this) current = null
        super.onDestroy()
    }

    override fun onCreateInputView(): View {
        val dp = { value: Int -> TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt() }
        // The app's own design (@offgrid/design): light or dark as the phone is, Geist for words.
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        val c = if (night) DARK else LIGHT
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
            background = pressable(c.key, c.borderLight, c.press, dp(16).toFloat(), dp)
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
            background = pressable(c.hero, c.heroBorder, c.press, dp(36).toFloat(), dp)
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

    /** A rounded fill with a hairline edge that ripples where it is pressed. */
    private fun pressable(fill: Int, edge: Int, press: Int, radius: Float, dp: (Int) -> Int): RippleDrawable {
        val shape = GradientDrawable().apply {
            cornerRadius = radius
            setColor(fill)
            setStroke(1.coerceAtLeast(dp(1) / 2), edge)
        }
        val mask = GradientDrawable().apply { cornerRadius = radius; setColor(Color.WHITE) }
        return RippleDrawable(ColorStateList.valueOf(press), shape, mask)
    }

    /** The ring round the mic breathes while it listens; still when animations are off. */
    private fun breathe(on: Boolean) {
        breathing?.cancel()
        breathing = null
        val ring = halo ?: return
        val animationsOff = Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
        if (!on) {
            ring.animate().alpha(0f).scaleX(1f).scaleY(1f).setDuration(200).start()
            return
        }
        if (animationsOff) {
            ring.alpha = 0.2f; ring.scaleX = 1.2f; ring.scaleY = 1.2f
            return
        }
        breathing = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1100
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            interpolator = AccelerateDecelerateInterpolator()
            addUpdateListener {
                val t = it.animatedValue as Float
                ring.scaleX = 1.08f + 0.22f * t
                ring.scaleY = 1.08f + 0.22f * t
                ring.alpha = 0.28f - 0.16f * t
            }
            start()
        }
    }

    override fun onFinishInputView(finishingInput: Boolean) {
        // Leaving the field ends listening: nothing is recorded behind the person's back.
        if (state == State.LISTENING) stopRecording(discard = true)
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
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            offerSetup(R.string.dictation_needs_mic, "offgrid://dictation/mic")
            openSetup("offgrid://dictation/mic")
            return
        }
        val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val audio = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, minBuffer * 4)
        } catch (error: SecurityException) {
            offerSetup(R.string.dictation_needs_mic, "offgrid://dictation/mic")
            return
        }
        if (audio.state != AudioRecord.STATE_INITIALIZED) {
            audio.release()
            show(getString(R.string.dictation_mic_busy))
            return
        }
        val file = File(cacheDir, "dictation-${System.currentTimeMillis()}.wav")
        recordingFile = file
        recorder = audio
        audio.startRecording()
        setState(State.LISTENING)
        recordingThread = Thread {
            FileOutputStream(file).use { out ->
                out.write(ByteArray(WAV_HEADER_BYTES))
                val buffer = ByteArray(minBuffer)
                while (recorder === audio && audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    val read = audio.read(buffer, 0, buffer.size)
                    if (read > 0) out.write(buffer, 0, read)
                }
            }
        }.apply { start() }
    }

    /** Stop and keep the recording, or throw it away. */
    private fun stopRecording(discard: Boolean): File? {
        val audio = recorder ?: return null
        recorder = null
        try { audio.stop() } catch (_: IllegalStateException) {}
        recordingThread?.join(2000)
        recordingThread = null
        audio.release()
        val file = recordingFile
        recordingFile = null
        if (discard) {
            file?.delete()
            setState(State.IDLE)
            return null
        }
        return file
    }

    private fun finishRecording() {
        val file = stopRecording(discard = false) ?: return
        writeWavHeader(file)
        if (file.length() < WAV_HEADER_BYTES + SAMPLE_RATE / 4) {
            file.delete()
            setState(State.IDLE)
            show(getString(R.string.dictation_too_short))
            return
        }
        setState(State.WRITING)
        val intent = Intent(this, DictationTaskService::class.java).putExtra("path", file.absolutePath)
        try {
            startService(intent)
            HeadlessJsTaskService.acquireWakeLockNow(this)
        } catch (error: IllegalStateException) {
            file.delete()
            setState(State.IDLE)
            show(getString(R.string.dictation_failed))
        }
    }

    /** The transcript, from the JS task: write it where the person is typing. */
    fun onTranscript(text: String) = main.post {
        val words = text.trim()
        if (words.isNotEmpty()) {
            val before = currentInputConnection?.getTextBeforeCursor(1, 0)?.toString().orEmpty()
            val spaced = if (before.isNotEmpty() && !before.endsWith(" ") && !before.endsWith("\n")) " $words" else words
            currentInputConnection?.commitText(spaced, 1)
        }
        setState(State.IDLE)
        if (words.isEmpty()) show(getString(R.string.dictation_heard_nothing))
    }

    /** No transcription model chosen, from the JS task. */
    fun onNeedsModel() = main.post {
        setState(State.IDLE)
        offerSetup(R.string.dictation_needs_model, "offgrid://dictation/model")
    }

    /** Why it could not be written, from the JS task. */
    fun onFailure(message: String) = main.post {
        setState(State.IDLE)
        show(message)
    }

    private fun setState(next: State) = main.post {
        state = next
        setupLink = null
        status?.setTextColor(palette.textSecondary)
        breathe(next == State.LISTENING)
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
        val action = currentInputEditorInfo?.imeOptions?.and(EditorInfo.IME_MASK_ACTION) ?: EditorInfo.IME_ACTION_NONE
        if (action != EditorInfo.IME_ACTION_NONE && action != EditorInfo.IME_ACTION_UNSPECIFIED) {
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
        private const val SAMPLE_RATE = 16_000
        private const val WAV_HEADER_BYTES = 44

        /** The app's colours, from @offgrid/design: the panel, a key, the mic and the words on it. */
        private class Palette(
            val surface: Int, val key: Int, val borderLight: Int, val textSecondary: Int,
            val primary: Int, val hero: Int, val heroBorder: Int, val onHero: Int, val link: Int, val press: Int,
        )
        private fun rgb(hex: String) = Color.parseColor(hex)
        private val LIGHT = Palette(
            surface = rgb("#F5F5F5"), key = rgb("#FFFFFF"), borderLight = rgb("#D4D4D4"), textSecondary = rgb("#525252"),
            primary = rgb("#059669"), hero = rgb("#047857"), heroBorder = rgb("#065F46"), onHero = rgb("#FFFFFF"),
            link = rgb("#047857"), press = Color.argb(31, 0, 0, 0),
        )
        private val DARK = Palette(
            surface = rgb("#141414"), key = rgb("#1E1E1E"), borderLight = rgb("#2A2A2A"), textSecondary = rgb("#BDBDBD"),
            primary = rgb("#34D399"), hero = rgb("#217B5A"), heroBorder = Color.argb(140, 52, 211, 153), onHero = rgb("#F2FFF8"),
            link = rgb("#34D399"), press = Color.argb(41, 255, 255, 255),
        )

        /** Fill in the 44-byte RIFF header for 16 kHz mono 16-bit PCM now that the length is known. */
        fun writeWavHeader(file: File) {
            val dataBytes = (file.length() - WAV_HEADER_BYTES).coerceAtLeast(0)
            RandomAccessFile(file, "rw").use { raf ->
                val header = java.nio.ByteBuffer.allocate(WAV_HEADER_BYTES).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                header.put("RIFF".toByteArray()).putInt((dataBytes + 36).toInt()).put("WAVE".toByteArray())
                header.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
                header.putInt(SAMPLE_RATE).putInt(SAMPLE_RATE * 2).putShort(2).putShort(16)
                header.put("data".toByteArray()).putInt(dataBytes.toInt())
                raf.seek(0)
                raf.write(header.array())
            }
        }
    }
}
