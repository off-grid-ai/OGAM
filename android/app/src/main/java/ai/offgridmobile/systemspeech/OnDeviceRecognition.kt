package ai.offgridmobile.systemspeech

import ai.offgridmobile.SafePromise
import android.content.Context
import android.content.Intent
import android.icu.util.ULocale
import android.media.AudioFormat
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.annotation.RequiresApi
import java.io.File
import java.io.IOException
import java.util.Locale
import kotlin.concurrent.thread

/**
 * Turns a recording into text with Android's on-device recognizer. A recording can be handed to it
 * from Android 13; before that it only listens to the microphone, which our recorder owns.
 */
class OnDeviceRecognition(private val context: Context) {

    fun isAvailable(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    /** Main thread only, as SpeechRecognizer requires. */
    fun transcribe(path: String, language: String, promise: SafePromise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || !isAvailable()) {
            promise.reject("unavailable", "This phone has no on-device speech recognition")
            return
        }
        val wav = try {
            WavFile.read(File(path.removePrefix("file://")))
        } catch (error: IOException) {
            promise.reject("audio", "The recording could not be read", error)
            return
        }
        listen(wav, language, promise)
    }

    /** "en" as a full locale: the phone's own region when it speaks that language, else the usual one. */
    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun withRegion(language: String): String {
        val asked = Locale.forLanguageTag(language)
        if (asked.country.isNotEmpty()) return language
        val phone = context.resources.configuration.locales
        val own = (0 until phone.size()).map(phone::get)
            .firstOrNull { it.language == asked.language && it.country.isNotEmpty() }
        val region = own?.country ?: ULocale.addLikelySubtags(ULocale.forLocale(asked)).country
        return if (region.isNullOrEmpty()) language else "${asked.language}-$region"
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun listen(wav: WavFile, language: String, promise: SafePromise) {
        val (source, sink) = ParcelFileDescriptor.createPipe()
        // The language alone: also what asks Android to fetch it, which cannot carry the audio pipe.
        val spoken = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, withRegion(language))
        val intent = Intent(spoken)
            .putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, source)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, wav.channels)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, wav.sampleRate)
            // Keep going past a pause, to the end of the recording.
            .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)

        val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        val heard = mutableListOf<String>()
        var settled = false
        fun settle(finish: () -> Unit) {
            if (settled) return
            settled = true
            // After whatever is already queued for it. Android 13 queues a language download, and crashes
            // the app when the recognizer is gone by the time it gets there.
            Handler(Looper.getMainLooper()).post { recognizer.destroy() }
            source.close()
            finish()
        }

        recognizer.setRecognitionListener(object : RecognitionListener {
            private fun keep(results: Bundle?) {
                results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }?.let(heard::add)
            }

            override fun onSegmentResults(segmentResults: Bundle) = keep(segmentResults)
            override fun onEndOfSegmentedSession() = settle { promise.resolve(heard.joinToString(" ")) }
            override fun onResults(results: Bundle?) {
                keep(results)
                settle { promise.resolve(heard.joinToString(" ")) }
            }

            override fun onError(error: Int) = when (error) {
                // Silence, or nothing more after the last sentence.
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                    settle { promise.resolve(heard.joinToString(" ")) }
                SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> {
                    // Android can speak it but has not fetched it: ask for it, so the next try works.
                    runCatching { recognizer.triggerModelDownload(spoken) }
                    settle { promise.reject("language-not-installed", "The phone has not downloaded $language yet") }
                }
                SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
                    settle { promise.reject("language-not-supported", "The phone cannot recognize $language") }
                else -> settle { promise.reject("recognizer", "On-device recognition failed (code $error)") }
            }

            override fun onReadyForSpeech(params: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onPartialResults(partialResults: Bundle?) = Unit
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })
        recognizer.startListening(intent)

        thread(name = "system-speech-audio") {
            try {
                ParcelFileDescriptor.AutoCloseOutputStream(sink).use { output ->
                    output.write(wav.samples)
                    // A second of quiet, so the last word is not cut off.
                    output.write(ByteArray(wav.sampleRate * wav.channels * 2))
                }
            } catch (error: IOException) {
                // The recognizer closed its end: it has finished or failed, and says so itself.
                Log.i(SystemSpeechModule.NAME, "The recognizer stopped reading early", error)
            }
        }
    }
}

/** The 16-bit PCM inside a WAV file. */
internal class WavFile(val sampleRate: Int, val channels: Int, val samples: ByteArray) {
    companion object {
        private const val HEADER = 12

        fun read(file: File): WavFile {
            val bytes = file.readBytes()
            fun int(at: Int) = (0..3).fold(0) { sum, i -> sum or ((bytes[at + i].toInt() and 0xff) shl (8 * i)) }
            fun short(at: Int) = (bytes[at].toInt() and 0xff) or ((bytes[at + 1].toInt() and 0xff) shl 8)
            if (bytes.size < HEADER || String(bytes, 0, 4) != "RIFF") throw IOException("Not a WAV file")
            var at = HEADER
            var sampleRate = 0
            var channels = 0
            while (at + 8 <= bytes.size) {
                val name = String(bytes, at, 4)
                val size = int(at + 4)
                val body = at + 8
                if (name == "fmt " && body + 16 <= bytes.size) {
                    if (short(body + 14) != 16) throw IOException("Only 16-bit WAV is supported")
                    channels = short(body + 2)
                    sampleRate = int(body + 4)
                }
                if (name == "data") {
                    if (sampleRate == 0) throw IOException("The WAV file has no format")
                    // A recorder that was cut off leaves a wrong size: read what is there.
                    val end = if (size < 0 || body + size > bytes.size) bytes.size else body + size
                    return WavFile(sampleRate, channels, bytes.copyOfRange(body, end))
                }
                if (size < 0) break
                at = body + size + (size and 1)
            }
            throw IOException("The WAV file has no audio")
        }
    }
}
