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
import java.io.RandomAccessFile
import kotlin.math.sqrt

/** Where the words of a recording go: the keyboard or the bubble, whichever started it. */
interface DictationTarget {
    fun onTranscript(text: String)
    fun onNeedsModel()
    fun onFailure(message: String)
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

    val isRecording: Boolean get() = recorder != null

    /** Start listening. [onLevel] gets 0..1 about twenty times a second, off the main thread. */
    fun start(onLevel: (Float) -> Unit = {}): Start {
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
        thread = Thread {
            FileOutputStream(out).use { stream ->
                stream.write(ByteArray(WAV_HEADER_BYTES))
                val buffer = ByteArray(minBuffer)
                while (recorder === audio && audio.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    val read = audio.read(buffer, 0, buffer.size)
                    if (read > 0) {
                        stream.write(buffer, 0, read)
                        onLevel(level(buffer, read))
                    }
                }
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
        writeWavHeader(recorded)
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
}
