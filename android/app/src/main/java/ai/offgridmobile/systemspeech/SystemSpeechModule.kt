package ai.offgridmobile.systemspeech

import ai.offgridmobile.SafePromise
import android.media.AudioAttributes
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.util.Locale

/**
 * The phone's own voice and speech recognition.
 *
 * Only what runs on the phone is offered: a voice that needs the network is left out, and recognition
 * uses the on-device recognizer, never the one that may send audio to a server.
 */
class SystemSpeechModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val main = Handler(Looper.getMainLooper())
    private val recognition by lazy { OnDeviceRecognition(reactContext) }

    /** Main thread only. */
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()

    override fun getName(): String = NAME

    /** Run [use] on the main thread with the phone's voice engine, or null when it has none. */
    private fun withTts(use: (TextToSpeech?) -> Unit) = main.post {
        if (ttsReady) return@post use(tts)
        waiting.add(use)
        if (tts != null) return@post
        tts = TextToSpeech(reactContext) { status -> main.post { onTtsStarted(status) } }
    }

    private fun onTtsStarted(status: Int) {
        val engine = tts.takeIf { status == TextToSpeech.SUCCESS }
        if (engine == null) {
            // Not kept: a person can install or enable a voice engine and try again.
            Log.w(NAME, "No text-to-speech engine started (status=$status)")
            tts?.shutdown()
            tts = null
        } else {
            ttsReady = true
            engine.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            engine.setOnUtteranceProgressListener(progress)
        }
        val ready = waiting.toList()
        waiting.clear()
        ready.forEach { it(engine) }
    }

    private val progress = object : UtteranceProgressListener() {
        override fun onStart(id: String) = send("start", id)
        override fun onDone(id: String) = send("done", id)
        override fun onRangeStart(id: String, start: Int, end: Int, frame: Int) = send("range", id, start)

        @Deprecated("Replaced by onError(id, code), which older engines never call")
        override fun onError(id: String) = send("error", id)
        override fun onError(id: String, code: Int) = send("error", id, code)
    }

    private fun send(type: String, id: String, value: Int = 0) {
        if (!reactContext.hasActiveReactInstance()) return
        reactContext.emitDeviceEvent(
            EVENT,
            Arguments.createMap().apply {
                putString("type", type)
                putString("id", id)
                putInt("value", value)
            },
        )
    }

    private fun offlineVoices(engine: TextToSpeech): List<Voice> = try {
        engine.voices.orEmpty().filter {
            !it.isNetworkConnectionRequired &&
                TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
        }
    } catch (error: RuntimeException) {
        // Some vendors' engines throw here instead of answering.
        Log.w(NAME, "The voice engine could not list its voices", error)
        emptyList()
    }

    @ReactMethod
    fun voices(rawPromise: Promise) {
        val promise = SafePromise(rawPromise, NAME)
        withTts { engine ->
            val list = Arguments.createArray()
            if (engine != null) {
                val preferred = runCatching { engine.defaultVoice?.name }.getOrNull()
                offlineVoices(engine).sortedBy { it.name }.forEach { voice ->
                    list.pushMap(
                        Arguments.createMap().apply {
                            putString("id", voice.name)
                            putString("language", voice.locale.toLanguageTag())
                            putString("languageLabel", voice.locale.getDisplayName(Locale.getDefault()))
                            putBoolean("isDefault", voice.name == preferred)
                        },
                    )
                }
            }
            promise.resolve(list)
        }
    }

    /** Say [text] after whatever is already queued. Progress arrives as events carrying [id]. */
    @ReactMethod
    fun speak(id: String, text: String, voiceId: String?, speed: Double) {
        withTts { engine ->
            if (engine == null) return@withTts send("error", id)
            // Only ever a voice that works offline: the engine's current one may send the text away.
            val offline = offlineVoices(engine)
            val preferred = runCatching { engine.defaultVoice?.name }.getOrNull()
            val voice = offline.firstOrNull { it.name == voiceId }
                ?: offline.firstOrNull { it.name == preferred }
                ?: offline.firstOrNull()
            if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) return@withTts send("error", id)
            engine.setSpeechRate(speed.toFloat())
            if (engine.speak(text, TextToSpeech.QUEUE_ADD, Bundle(), id) != TextToSpeech.SUCCESS) send("error", id)
        }
    }

    @ReactMethod
    fun stopSpeaking() {
        withTts { it?.stop() }
    }

    @ReactMethod
    fun canRecognize(promise: Promise) {
        promise.resolve(recognition.isAvailable())
    }

    @ReactMethod
    fun transcribe(path: String, language: String, rawPromise: Promise) {
        val promise = SafePromise(rawPromise, NAME)
        main.post { recognition.transcribe(path, language, promise) }
    }

    // Required by NativeEventEmitter.
    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) = Unit

    @ReactMethod
    fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) = Unit

    override fun invalidate() {
        main.post {
            tts?.shutdown()
            tts = null
            ttsReady = false
        }
        super.invalidate()
    }

    companion object {
        const val NAME = "SystemSpeechModule"
        private const val EVENT = "SystemSpeechEvent"
    }
}
