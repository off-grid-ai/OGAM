package ai.offgridmobile.dictation

import ai.offgridmobile.R
import android.Manifest
import android.content.ActivityNotFoundException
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
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(BACKGROUND)
            setPadding(dp(12), dp(10), dp(12), dp(14))
        }
        status = TextView(this).apply {
            setTextColor(MUTED)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
            text = getString(R.string.dictation_tap_to_speak)
            setOnClickListener { setupLink?.let { openSetup(it) } }
        }
        root.addView(status, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(10), 0, 0)
        }
        fun key(icon: Int, label: Int, onPress: () -> Unit) = ImageButton(this).apply {
            setImageResource(icon)
            setColorFilter(TEXT)
            contentDescription = getString(label)
            background = round(SURFACE, dp(12).toFloat())
            setOnClickListener { onPress() }
        }
        val switcher = key(R.drawable.ic_dictation_globe, R.string.dictation_switch_keyboard) {
            if (!switchToNextInputMethod(false)) requestHideSelf(0)
        }
        mic = key(R.drawable.ic_dictation_mic, R.string.dictation_speak) { toggle() }.apply {
            background = round(ACCENT, dp(36).toFloat())
            setColorFilter(BACKGROUND)
        }
        val backspace = key(R.drawable.ic_dictation_backspace, R.string.dictation_backspace) {
            sendDownUpKeyEvents(KeyEvent.KEYCODE_DEL)
        }
        val enter = key(R.drawable.ic_dictation_return, R.string.dictation_return) { pressEnter() }
        val side = LinearLayout.LayoutParams(dp(52), dp(52)).apply { marginEnd = dp(8) }
        row.addView(switcher, side)
        row.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
        row.addView(mic, LinearLayout.LayoutParams(dp(72), dp(72)))
        row.addView(View(this), LinearLayout.LayoutParams(0, 1, 1f))
        row.addView(backspace, side)
        row.addView(enter, LinearLayout.LayoutParams(dp(52), dp(52)))
        root.addView(row)
        // Edge-to-edge (Android 15+): keep the keys above the navigation bar.
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
            view.setPadding(dp(12), dp(10), dp(12), dp(14) + bottom)
            insets
        }
        return root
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
        status?.setTextColor(MUTED)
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
        status?.setTextColor(ACCENT)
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

    private fun round(color: Int, radius: Float) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radius
    }

    companion object {
        @Volatile var current: DictationInputMethodService? = null
        private const val SAMPLE_RATE = 16_000
        private const val WAV_HEADER_BYTES = 44
        private val BACKGROUND = Color.parseColor("#0B0B0C")
        private val SURFACE = Color.parseColor("#1C1C1F")
        private val TEXT = Color.parseColor("#EDEDED")
        private val MUTED = Color.parseColor("#8A8A8E")
        private val ACCENT = Color.parseColor("#34D399")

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
