package ai.offgridmobile.dictation

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.core.content.ContextCompat
import com.facebook.react.HeadlessJsTaskService
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import kotlin.math.sqrt

/** Where the words of a recording go: the keyboard or the bubble, whichever started it. */
interface DictationTarget {
    fun onTranscript(text: String)
    fun onNeedsModel()
    fun onFailure(message: String)
    /** What it has heard so far, while you are still talking. */
    fun onPartial(text: String) {}
}

/**
 * One dictation recording, shared by the keyboard and the bubble: it records 16 kHz mono to a WAV
 * in the cache, reports how loud you are while it listens, and hands the file to the JS task that
 * transcribes it. The task deletes the file once the words are back.
 */
class DictationRecorder(private val context: Context, private val target: DictationTarget) {

    enum class Start { STARTED, NO_MIC, BUSY }
    enum class Finish { SENT, TOO_SHORT, FAILED, NOT_RECORDING }

    private var recorder: AudioRecord? = null
    private var thread: Thread? = null
    private var file: File? = null
    /** Set when the recording could not be written (storage full): the take is failed, never sent. */
    @Volatile private var writeFailed = false

    val isRecording: Boolean get() = recorder != null

    /**
     * Start listening. [onLevel] gets 0..1 about twenty times a second, off the main thread. With
     * [live], what was said so far is written down every [LIVE_EVERY_MS] and arrives at the
     * target's onPartial, so you see the words while you talk.
     */
    fun start(live: Boolean = false, onLevel: (Float) -> Unit = {}): Start {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return Start.NO_MIC
        }
        val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val audio = try {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, minBuffer * 4)
        } catch (error: SecurityException) {
            return Start.NO_MIC
        }
        if (audio.state != AudioRecord.STATE_INITIALIZED) {
            audio.release()
            return Start.BUSY
        }
        val out = File(context.cacheDir, "dictation-${System.currentTimeMillis()}.wav")
        file = out
        recorder = audio
        audio.startRecording()
        writeFailed = false
        thread = Thread {
            try {
                FileOutputStream(out).use { stream ->
                    stream.write(ByteArray(WAV_HEADER_BYTES))
                    val buffer = ByteArray(minBuffer)
                    var written = 0L
                    var voiceAt = -1L
                    var lastLive = System.currentTimeMillis()
                    while (recorder === audio && audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                        val read = audio.read(buffer, 0, buffer.size)
                        if (read > 0) {
                            stream.write(buffer, 0, read)
                            written += read
                            val heard = level(buffer, read)
                            onLevel(heard)
                            // Previews start at the first sound of a voice: silence alone makes the model guess words.
                            if (voiceAt < 0 && heard >= VOICE_LEVEL) voiceAt = (written - LEAD_BYTES).coerceAtLeast(0) and 1L.inv()
                            val now = System.currentTimeMillis()
                            if (live && voiceAt >= 0 && now - lastLive >= LIVE_EVERY_MS && written - voiceAt in LIVE_MIN_BYTES..LIVE_MAX_BYTES && !DictationRouter.liveBusy) {
                                lastLive = now
                                stream.flush()
                                // Only the last few seconds: quick to write down, and it is what you are saying now.
                                sendLive(out, maxOf(voiceAt, (written - LIVE_WINDOW_BYTES) and 1L.inv()), written)
                            }
                        }
                    }
                }
            } catch (error: IOException) {
                // Storage full or the file went away: stop writing; finish() reports the take as failed.
                writeFailed = true
            }
        }.apply { start() }
        return Start.STARTED
    }

    /** Stop and throw the recording away. */
    fun discard() {
        stop()?.delete()
    }

    /** Stop and send the recording to be written down; its words arrive at the target. */
    fun finish(): Finish {
        val recorded = stop() ?: return Finish.NOT_RECORDING
        val written = !writeFailed && try {
            writeWavHeader(recorded)
            true
        } catch (error: IOException) {
            false
        }
        if (!written) {
            recorded.delete()
            return Finish.FAILED
        }
        if (recorded.length() < WAV_HEADER_BYTES + SAMPLE_RATE / 4) {
            recorded.delete()
            return Finish.TOO_SHORT
        }
        DictationRouter.target = target
        return try {
            context.startService(Intent(context, DictationTaskService::class.java).putExtra("path", recorded.absolutePath))
            HeadlessJsTaskService.acquireWakeLockNow(context)
            Finish.SENT
        } catch (error: IllegalStateException) {
            recorded.delete()
            Finish.FAILED
        }
    }

    /** Copy what was said so far (from [from], audio bytes) and send it to be written down, as a preview. */
    private fun sendLive(recording: File, from: Long, bytes: Long) {
        val snapshot = File(context.cacheDir, "dictation-live-${System.currentTimeMillis()}.wav")
        try {
            recording.inputStream().use { input ->
                FileOutputStream(snapshot).use { output ->
                    output.write(ByteArray(WAV_HEADER_BYTES))
                    input.skip(WAV_HEADER_BYTES + from)
                    val chunk = ByteArray(64 * 1024)
                    var left = bytes - from
                    while (left > 0) {
                        val n = input.read(chunk, 0, minOf(chunk.size.toLong(), left).toInt())
                        if (n <= 0) break
                        output.write(chunk, 0, n)
                        left -= n
                    }
                }
            }
            writeWavHeader(snapshot)
            DictationRouter.target = target
            DictationRouter.liveBusy = true
            context.startService(Intent(context, DictationTaskService::class.java).putExtra("path", snapshot.absolutePath).putExtra("live", true))
        } catch (error: Exception) {
            DictationRouter.liveBusy = false
            snapshot.delete()
        }
    }

    private fun stop(): File? {
        val audio = recorder ?: return null
        recorder = null
        try { audio.stop() } catch (_: IllegalStateException) {}
        thread?.join(2000)
        thread = null
        audio.release()
        return file.also { file = null }
    }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val WAV_HEADER_BYTES = 44
        /** How often the words so far are written down while you talk. */
        const val LIVE_EVERY_MS = 1500L
        /** Live words start after about a second, and stop after about 30 (the full text still comes). */
        private const val LIVE_MIN_BYTES = SAMPLE_RATE * 2L
        private const val LIVE_MAX_BYTES = SAMPLE_RATE * 2L * 30
        /** A preview reads at most the last 10 seconds. */
        private const val LIVE_WINDOW_BYTES = SAMPLE_RATE * 2L * 10
        /** How loud counts as a voice, on the 0..1 level scale, and the half second kept before it. */
        private const val VOICE_LEVEL = 0.35f
        private const val LEAD_BYTES = SAMPLE_RATE.toLong()

        /** How loud a chunk is, 0..1, on a curve that makes speech fill the range. */
        private fun level(buffer: ByteArray, read: Int): Float {
            var sum = 0.0
            var i = 0
            while (i + 1 < read) {
                val sample = (buffer[i].toInt() and 0xFF) or (buffer[i + 1].toInt() shl 8)
                sum += sample.toDouble() * sample
                i += 2
            }
            val rms = sqrt(sum / (read / 2).coerceAtLeast(1)) / 32768.0
            return (sqrt(rms) * 2.2).toFloat().coerceIn(0f, 1f)
        }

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

/** The target of the recording being written down now. */
object DictationRouter {
    @Volatile var target: DictationTarget? = null
    /** A preview is being written down; the next waits for it. */
    @Volatile var liveBusy: Boolean = false
}
