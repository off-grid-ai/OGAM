package ai.offgridmobile.litert

import ai.offgridmobile.devicememory.AvailableMemory
import android.util.Log
import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Debug
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import ai.offgridmobile.SafePromise
import com.google.ai.edge.litertlm.ActivationDataType
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.BenchmarkInfo
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.ExperimentalApi
import com.google.ai.edge.litertlm.ExperimentalFlags
import com.google.ai.edge.litertlm.SamplerConfig
import com.google.ai.edge.litertlm.OpenApiTool
import com.google.ai.edge.litertlm.ToolProvider
import com.google.ai.edge.litertlm.tool
import com.google.ai.edge.litertlm.ThinkingConfig
import com.google.ai.edge.litertlm.Message as LiteRTMessage
import com.google.gson.JsonParser
import kotlinx.coroutines.*
import java.io.File
import java.io.InputStream
import java.io.ByteArrayOutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.BitmapFactory

class LiteRTModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    init {
        enableEngineBenchmark()
    }

    // The engine's own prefill/decode speeds (getBenchmarkInfo) for "Use fastest settings": without
    // the flag every conversation answers "Benchmark is not enabled" and JS falls back to wall-clock.
    @OptIn(ExperimentalApi::class)
    private fun enableEngineBenchmark() {
        ExperimentalFlags.enableBenchmark = true
    }

    companion object {
        private const val TAG = "LiteRTModule"

        // Streaming events sent to JS
        const val EVENT_TOKEN     = "litert_token"
        const val EVENT_THINKING  = "litert_thinking"
        const val EVENT_COMPLETE  = "litert_complete"
        const val EVENT_ERROR     = "litert_error"
        const val EVENT_TOOL_CALL = "litert_tool_call"
        const val EVENT_DEBUG_LOG = "litert_debug_log"

        /** Set while a TPU engine initializes; still set at launch means that load killed the app. */
        private const val TPU_LOAD_IN_FLIGHT = "tpu_load_in_flight"
        private const val TPU_LOAD_STRIKES = "tpu_load_strikes"
        private const val TPU_STRIKES_STAMP = "tpu_strikes_install"
        private const val TPU_MAX_STRIKES = 2

        // Base timeouts per backend tier (for default 4096-token context).
        // Actual timeout scales up proportionally for larger context windows
        // because KV-cache allocation takes longer at higher token counts.
        private const val NPU_BASE_TIMEOUT_MS = 90_000L
        private const val GPU_BASE_TIMEOUT_MS = 90_000L
        private const val CPU_BASE_TIMEOUT_MS = 90_000L
        private const val DEFAULT_CONTEXT_TOKENS = 4096

        fun initTimeoutMs(backend: Backend, maxNumTokens: Int): Long {
            val base = when (backend) {
                is Backend.NPU -> NPU_BASE_TIMEOUT_MS
                is Backend.GPU -> GPU_BASE_TIMEOUT_MS
                else           -> CPU_BASE_TIMEOUT_MS
            }
            // Scale linearly above the default context size, capped at 3 minutes.
            val scalar = maxOf(1.0, maxNumTokens.toDouble() / DEFAULT_CONTEXT_TOKENS)
            return minOf((base * scalar).toLong(), 180_000L)
        }

        /** Headroom reserved for the OS and rest of the app, never given to the KV cache. */
        private const val TOKEN_BUDGET_HEADROOM_MB = 768L
        /** Never clamp below this — a model should still load with a usable context. */
        private const val MIN_TOKEN_FLOOR = 1024
        /** Conservative upper bound on KV-cache cost per token (MB) for litert at these sizes. */
        private const val KV_MB_PER_TOKEN = 0.15

        /**
         * Pure token-budget clamp (no Android deps, unit-testable). Reserve model weights
         * + headroom; spend the rest on KV cache at [KV_MB_PER_TOKEN]/token. Never returns
         * more than [requested] and never below [MIN_TOKEN_FLOOR].
         */
        fun clampMaxTokens(requested: Int, availMb: Long, modelMb: Long): Int {
            val kvBudgetMb = availMb - modelMb - TOKEN_BUDGET_HEADROOM_MB
            if (kvBudgetMb <= 0) {
                // No KV budget after weights + headroom. Don't force MIN_TOKEN_FLOOR —
                // that can still overcommit and hit the native OOM this clamp exists to
                // avoid. Spend only what sits between the weights and available RAM
                // (eating into the headroom reserve as a last resort), capped at the
                // floor; if even the weights don't fit, fall to 1 token and let the
                // caller's memory guard reject the load.
                val lastResortTokens = ((availMb - modelMb) / KV_MB_PER_TOKEN).toInt()
                return requested.coerceAtMost(lastResortTokens.coerceIn(1, MIN_TOKEN_FLOOR))
            }
            val affordableTokens = (kvBudgetMb / KV_MB_PER_TOKEN).toInt()
            return requested.coerceAtMost(maxOf(MIN_TOKEN_FLOOR, affordableTokens))
        }

        /**
         * Whether [clampMaxTokens] left too little context to load at all: below the floor it only goes
         * when free RAM cannot hold the weights. A small budget the caller asked for is not this.
         */
        fun isUnusableContext(effective: Int, requested: Int): Boolean =
            effective < MIN_TOKEN_FLOOR && effective < requested

        /** Sub-directory of the app cache where LiteRT-LM keeps its compiled programs. */
        const val ENGINE_CACHE_DIR_NAME = "litert-cache-f32"
        /** Programs compiled for 16-bit maths, which must never serve 32-bit. */
        const val OLD_ENGINE_CACHE_DIR_NAME = "litert-cache"

        /**
         * Directory where LiteRT-LM stores compiled GPU programs between loads. Without
         * one, every load compiles every GPU kernel again (nativeCreateEngine -> clFinish),
         * and that long GPU job makes the UI thread wait on its eglSwapBuffers fence (ANR).
         * Created on each call, because the OS can clear the app cache between loads.
         * Returns null (engine default) when the directory can't be created or written:
         * the native side rejects a cache dir that is missing or not writable.
         */
        fun resolveEngineCacheDir(baseDir: File?): String? {
            if (baseDir == null) return null
            File(baseDir, OLD_ENGINE_CACHE_DIR_NAME).deleteRecursively()
            val dir = File(baseDir, ENGINE_CACHE_DIR_NAME)
            if (!dir.isDirectory && !dir.mkdirs()) return null
            return if (dir.canWrite()) dir.absolutePath else null
        }

        /**
         * Try each backend tier once, in order, and return the first one that initializes
         * (null when all fail). One attempt per tier: a GPU attempt is a long blocking GPU
         * job (nativeCreateEngine -> clFinish) that withTimeout cannot interrupt, and the UI
         * thread waits on the same GPU for eglSwapBuffers. The old back-to-back GPU retries
         * (for VRAM not yet freed after a model switch) stacked three of those jobs and
         * made the ANR longer. cleanupEngine closes the previous engine before a load, and
         * the CPU tier keeps the model usable when the GPU attempt fails.
         */
        suspend fun <T> firstWorkingBackend(chain: List<T>, tryInit: suspend (T) -> Boolean): T? {
            for (backend in chain) {
                if (tryInit(backend)) return backend
            }
            return null
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    private var engine: Engine? = null
    @Volatile private var conversation: com.google.ai.edge.litertlm.Conversation? = null
    /** The chat's conversation, kept prefilled while a side call (a suggestion) runs in its own. */
    @Volatile private var parkedConversation: com.google.ai.edge.litertlm.Conversation? = null
    private var activeBackend: String = "cpu"
    private var supportsVision: Boolean = false
    private var supportsAudio: Boolean = false
    private var currentJob: Job? = null

    // Pending tool calls waiting for JS to respond via respondToToolCall()
    private val pendingToolCalls = ConcurrentHashMap<String, CompletableDeferred<String>>()
    private var configuredMaxTokens: Int = 4096
    private var engineCacheDir: String? = null
    private var loadedModelName: String = ""

    override fun getName(): String = "LiteRTModule"

    // -------------------------------------------------------------------------
    // loadModel
    // -------------------------------------------------------------------------

    @ReactMethod
    fun loadModel(modelPath: String, backendStr: String, visionEnabled: Boolean, audioEnabled: Boolean, maxNumTokens: Int, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        Log.i(TAG, "loadModel — path=$modelPath backend=$backendStr vision=$visionEnabled audio=$audioEnabled maxNumTokens=$maxNumTokens")

        scope.launch {
            try {
                val requestedBackend = parseBackend(backendStr)
                // Clamp the token budget to what free RAM can actually hold. The KV cache
                // grows with the budget, and an over-budget request aborts engine creation
                // (SIGABRT in nativeCreateEngine) or segfaults during inference. Degrading
                // to a smaller context keeps the app working instead of crashing. Not on the
                // TPU: a TPU build's KV cache is fixed at compile time, so a smaller budget
                // saves no memory and only shrinks the usable context.
                configuredMaxTokens = if (requestedBackend is Backend.NPU) maxNumTokens
                    else resolveSafeMaxTokens(modelPath, maxNumTokens)
                engineCacheDir = withContext(Dispatchers.IO) { resolveEngineCacheDir(reactContext.cacheDir) }
                if (engineCacheDir == null) Log.w(TAG, "loadModel — no writable engine cache dir, GPU programs will compile again")
                // Unload any existing engine first
                cleanupEngine()
                // A Load Anyway reaches here past the memory gate. Every backend would fail on a context
                // this small, after seconds of trying, and report nothing about memory.
                if (isUnusableContext(configuredMaxTokens, maxNumTokens)) {
                    Log.w(TAG, "loadModel — refused: free RAM leaves room for only $configuredMaxTokens tokens")
                    safe.reject(
                        "LITERT_LOW_MEMORY",
                        "Not enough free memory to run this model right now. Close other apps or choose a smaller model.",
                        null,
                    )
                    return@launch
                }

                Log.i(TAG, "loadModel — attempting backend chain from $backendStr")

                // Sets supportsVision/supportsAudio to what the engine actually came up with — the
                // NPU tier may have dropped to text-only.
                val resolvedBackend = initializeWithFallback(modelPath, requestedBackend, visionEnabled, audioEnabled)
                activeBackend = backendName(resolvedBackend)
                loadedModelName = File(modelPath).name

                Log.i(TAG, "loadModel — success on backend=$activeBackend vision=$supportsVision audio=$supportsAudio maxNumTokens=$configuredMaxTokens")
                // Resolve what we ACTUALLY configured, not just the backend: resolveSafeMaxTokens
                // may have clamped the context below the requested budget to fit free RAM. JS
                // adopts the effective value so compaction thresholds + the context-usage bar
                // reflect reality (they were stale at the requested figure otherwise).
                val result = com.facebook.react.bridge.Arguments.createMap().apply {
                    putString("backend", activeBackend)
                    putInt("maxNumTokens", configuredMaxTokens)
                    putBoolean("vision", supportsVision)
                    putBoolean("audio", supportsAudio)
                }
                safe.resolve(result)
            } catch (e: Exception) {
                Log.e(TAG, "loadModel — all backends failed: ${e.message}", e)
                // The chat's alert already says "Failed to load model:"; repeating it here doubled it.
                safe.reject("LITERT_LOAD_ERROR", e.message ?: "Unknown error", e)
            }
        }
    }

    // Fallback chain: GPU → CPU. NPU stands alone (see buildBackendChain).
    /** GPU init crashes on Pixel 10 (open LiteRT SDK bug) — skip the GPU delegate
     *  there, on both the main backend chain and the vision delegate. */
    private fun shouldSkipGpu(): Boolean =
        Build.MODEL?.lowercase()?.contains("pixel 10") == true

    private fun buildBackendChain(requested: Backend): List<Backend> {
        val skipGpu = shouldSkipGpu()
        return when (requested) {
            // NPU is requested only for a file compiled for this phone's TPU, whose graphs are
            // TPU bytecode (DISPATCH_OP): no GPU or CPU tier can run it, so fail with the TPU's
            // own error instead of masking it with a doomed fallback.
            is Backend.NPU -> listOf(Backend.NPU(nativeLibraryDir = reactContext.applicationInfo.nativeLibraryDir))
            is Backend.GPU -> if (skipGpu) listOf(Backend.CPU()) else listOf(Backend.GPU(), Backend.CPU())
            else           -> listOf(Backend.CPU())
        }
    }

    private suspend fun tryInitBackend(modelPath: String, backend: Backend, name: String, visionEnabled: Boolean, audioEnabled: Boolean): Boolean {
        var eng: Engine? = null
        return try {
            val cfg = EngineConfig(
                modelPath = modelPath,
                backend = backend,
                maxNumTokens = configuredMaxTokens,
                cacheDir = engineCacheDir,
                // Vision delegate follows the main backend tier. Forcing the Mali GPU
                // delegate even when the main backend has fallen to CPU is a SIGSEGV
                // source (libGLES_mali) on weak/low-VRAM GPUs; on the CPU tier the vision
                // sub-model runs on CPU too, so the CPU fallback can actually succeed.
                visionBackend = if (visionEnabled) visionBackendFor(backend) else null,
                // Audio sub-model runs on CPU — the USM conformer encoder has no
                // GPU/NPU delegate in litert-lm, and CPU keeps it off the GPU path
                // that vision/decoder use.
                audioBackend = if (audioEnabled) Backend.CPU() else null,
                // The GPU's own default, 16-bit, loses digits once a chat passes about 2,000 tokens
                // (google-ai-edge/LiteRT-LM#4001, and Gemma 4 E4B by hand on an iPhone).
                activationDataType = if (backend is Backend.GPU) ActivationDataType.FLOAT32 else null,
            )
            eng = Engine(cfg)
            // A broken TPU runtime aborts the process (SIGABRT) rather than throwing. Mark the
            // attempt so the next launch reports the TPU as unusable instead of crashing again.
            if (backend is Backend.NPU) markTpuLoadInFlight(true)
            try {
                // initialize() blocks in native code (GPU program compile) for up to minutes.
                // Run it on the IO pool so it never holds a Default worker or the main thread.
                // withTimeout cannot interrupt it; it only fails the attempt after it returns.
                withTimeout(initTimeoutMs(backend, configuredMaxTokens)) {
                    withContext(Dispatchers.IO) {
                        eng.initialize()
                        // LiteRT-LM starts the vision and audio encoders with the first conversation, not
                        // in initialize(). Open one now, within the same time budget, so an encoder that
                        // can't run on the TPU fails this attempt, and the text-only retry, instead of
                        // every chat turn.
                        if (backend is Backend.NPU && (visionEnabled || audioEnabled)) {
                            eng.createConversation().close()
                        }
                    }
                }
            } finally {
                if (backend is Backend.NPU) markTpuLoadInFlight(false)
            }
            if (backend is Backend.NPU) recordTpuLoadSucceeded()
            engine = eng
            supportsVision = visionEnabled
            supportsAudio = audioEnabled
            true
        } catch (e: Exception) {
            Log.w(TAG, "initializeWithFallback — $name failed: ${e.message}")
            // Close the local engine attempt — not the module-level `engine` field,
            // which belongs to a previous successful load and must not be touched here.
            try { eng?.close() } catch (closeEx: Exception) {
                Log.w(TAG, "initializeWithFallback — $name engine close error: ${closeEx.message}")
            }
            false
        }
    }

    private suspend fun initializeWithFallback(modelPath: String, requested: Backend, visionEnabled: Boolean, audioEnabled: Boolean): Backend {
        val chain = buildBackendChain(requested)
        return firstWorkingBackend(chain) { backend ->
            val name = backendName(backend)
            Log.i(TAG, "initializeWithFallback — trying $name vision=$visionEnabled audio=$audioEnabled")
            var ok = tryInitBackend(modelPath, backend, name, visionEnabled, audioEnabled)
            // Google's Tensor TPU reference app keeps a model on the TPU text-only when its vision
            // or audio executor can't start there, rather than dropping to a far slower tier.
            if (!ok && backend is Backend.NPU && (visionEnabled || audioEnabled)) {
                Log.i(TAG, "initializeWithFallback — $name retrying text-only")
                ok = tryInitBackend(modelPath, backend, name, visionEnabled = false, audioEnabled = false)
            }
            if (!ok && backend != chain.last()) {
                Log.i(TAG, "initializeWithFallback — $name failed, falling back to next tier")
            }
            ok
        } ?: throw IllegalStateException("All backends failed")
    }

    // -------------------------------------------------------------------------
    // useSideConversation — a side call (the next-message suggestion) runs in a
    // conversation of its own, so the chat's prefilled one is parked, not closed,
    // and the next turn does not prefill the system prompt, tools and history again.
    // -------------------------------------------------------------------------

    @ReactMethod
    fun useSideConversation(on: Boolean, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        scope.launch {
            try {
                if (on) {
                    if (parkedConversation == null) {
                        currentJob?.join()
                        parkedConversation = conversation
                        conversation = null
                    }
                } else {
                    closeConversationSafely()
                    conversation = parkedConversation
                    parkedConversation = null
                }
                debugLog("useSideConversation on=$on parked=${parkedConversation != null}")
                safe.resolve(parkedConversation != null || conversation != null)
            } catch (e: Exception) {
                Log.e(TAG, "useSideConversation — error: ${e.message}", e)
                safe.reject("LITERT_CONV_ERROR", "Side conversation failed: ${e.message}", e)
            }
        }
    }

    // -------------------------------------------------------------------------
    // resetConversation — closes and recreates Conversation only, Engine stays
    // -------------------------------------------------------------------------

    @ReactMethod
    fun resetConversation(systemPrompt: String, temperature: Double, topK: Int, topP: Double, toolsJson: String, historyJson: String, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        Log.i(TAG, "resetConversation — systemPrompt length=${systemPrompt.length} temperature=$temperature topK=$topK topP=$topP tools=${toolsJson.length}ch history=${historyJson.length}ch")

        scope.launch {
            try {
                val eng = engine
                if (eng == null) {
                    Log.w(TAG, "resetConversation — no engine loaded")
                    safe.reject("LITERT_NOT_LOADED", "No model loaded", null)
                    return@launch
                }

                // Close existing conversation first
                closeConversationSafely()

                // SamplerConfig is not supported on NPU
                val samplerConfig = if (activeBackend == "npu") {
                    debugLog("SamplerConfig — skipped (NPU backend does not support it)")
                    null
                } else {
                    debugLog("SamplerConfig — temperature=$temperature topK=$topK topP=$topP")
                    SamplerConfig(
                        topK = topK,
                        topP = topP,
                        temperature = temperature,
                    )
                }

                val toolProviders = buildToolProviders(toolsJson)
                val initialMessages = parseHistoryMessages(historyJson)
                debugLog("ConversationConfig — historyTurns=${initialMessages.size} tools=${toolProviders.size} maxTokenBudget=$configuredMaxTokens autoToolCalling=${toolProviders.isNotEmpty()}")
                val (system, thinking) = LiteRTThinking.of(systemPrompt, loadedModelName)
                val convConfig = ConversationConfig(
                    systemInstruction = if (system.isNotEmpty())
                        Contents.of(system) else null,
                    initialMessages = initialMessages,
                    tools = toolProviders,
                    samplerConfig = samplerConfig,
                    automaticToolCalling = toolProviders.isNotEmpty(),
                    thinkingConfig = thinking?.let { ThinkingConfig(enableThinking = it) },
                )

                try {
                    conversation = eng.createConversation(convConfig)
                } catch (e: Exception) {
                    if (e.message?.contains("session already exists", ignoreCase = true) == true) {
                        Log.w(TAG, "resetConversation — stale session detected, forcing teardown and retrying")
                        closeConversationSafely()
                        conversation = eng.createConversation(convConfig)
                    } else throw e
                }
                debugLog("conversation ready — historyTurns=${initialMessages.size} tools=${toolProviders.size} maxTokenBudget=$configuredMaxTokens")
                safe.resolve(null)
            } catch (e: Exception) {
                Log.e(TAG, "resetConversation — error: ${e.message}", e)
                safe.reject("LITERT_CONV_ERROR", "Failed to reset conversation: ${e.message}", e)
            }
        }
    }

    private fun dispatchStreamToken(message: LiteRTMessage) {
        val thought = message.channels["thought"]
        if (thought != null && thought.isNotEmpty()) {
            sendEvent(EVENT_THINKING, thought)
        } else {
            val token = message.contents.contents
                .filterIsInstance<Content.Text>()
                .joinToString("") { it.text }
            if (token.isNotEmpty()) sendEvent(EVENT_TOKEN, token)
        }
    }

    @OptIn(ExperimentalApi::class)
    private fun buildBenchmarkJson(conv: com.google.ai.edge.litertlm.Conversation): String {
        return try {
            val b = conv.getBenchmarkInfo()
            val contextUsed = b.lastPrefillTokenCount + b.lastDecodeTokenCount
            // All the context holds now, instructions and tools included; 0 when the engine will not say.
            val contextTokens = runCatching { conv.getTokenCount() }.getOrDefault(0)
            debugLog("context — prefill=${b.lastPrefillTokenCount} decoded=${b.lastDecodeTokenCount} total=$contextUsed/$configuredMaxTokens ttft=${b.timeToFirstTokenInSecond}s decode=${b.lastDecodeTokensPerSecond}tok/s")
            """{"ttft":${b.timeToFirstTokenInSecond},"decodeTokensPerSecond":${b.lastDecodeTokensPerSecond},"prefillTokensPerSecond":${b.lastPrefillTokensPerSecond},"prefillTokenCount":${b.lastPrefillTokenCount},"decodeTokenCount":${b.lastDecodeTokenCount},"maxNumTokens":$configuredMaxTokens,"contextTokens":$contextTokens,"initTimeSeconds":${b.initTimeInSecond}}"""
        } catch (e: Exception) {
            Log.w(TAG, "getBenchmarkInfo failed: ${e.message}")
            ""
        }
    }

    private fun buildSendContents(imageUris: List<String>, audioUris: List<String>, text: String, safe: SafePromise): Contents? {
        val usableImages = if (supportsVision) imageUris else emptyList()
        val usableAudio = if (supportsAudio) audioUris else emptyList()
        if (usableImages.isEmpty() && usableAudio.isEmpty()) {
            if (audioUris.isNotEmpty() && !supportsAudio) {
                Log.w(TAG, "buildSendContents — audio was provided but supportsAudio=false; " +
                    "dropping audio and sending text-only (textLen=${text.length}). " +
                    "Model was loaded without audioEnabled.")
            }
            return Contents.of(text)
        }
        return try {
            val contents = mutableListOf<Content>()
            usableImages.forEach { imageUri ->
                contents += Content.ImageBytes(readImageAsPngBytes(imageUri))
            }
            usableAudio.forEach { audioUri ->
                // litert-lm decodes Content.AudioBytes with miniaudio, which needs a
                // real audio container (WAV/MP3/FLAC with header) — NOT headerless PCM.
                // Pass the full .wav file bytes (RIFF header intact) so miniaudio can
                // decode + resample it. Stripping to raw PCM fails native init with
                // "miniaudio decoder, error code: -10" (MA_INVALID_FILE).
                val audioBytes = File(stripFileScheme(audioUri)).readBytes()
                contents += Content.AudioBytes(audioBytes)
            }
            // Text goes after media, and only when present — an empty text turn
            // alongside audio produces no reply.
            if (text.isNotEmpty()) {
                contents += Content.Text(text)
            }
            Contents.of(*contents.toTypedArray())
        } catch (e: Exception) {
            Log.e(TAG, "sendMessage — failed to read media: ${e.message}", e)
            sendEvent(EVENT_ERROR, "Failed to read media: ${e.message}")
            safe.reject("LITERT_MEDIA_ERROR", "Failed to read media: ${e.message}", e)
            null
        }
    }

    private fun stripFileScheme(uri: String): String =
        if (uri.startsWith("file://")) Uri.parse(uri).path ?: uri.removePrefix("file://") else uri

    // -------------------------------------------------------------------------
    // sendMessage — sends only the current user turn, library holds history
    // -------------------------------------------------------------------------

    @ReactMethod
    fun sendMessage(text: String, imageUri: String?, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        Log.i(TAG, "sendMessage — text length=${text.length} hasImage=${imageUri != null}")
        sendMessageInternal(text, imageUri?.let { listOf(it) } ?: emptyList(), emptyList(), safe)
    }

    @ReactMethod
    fun sendMessageWithImages(text: String, imageUris: ReadableArray?, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        val uris = readableArrayToStringList(imageUris)
        Log.i(TAG, "sendMessageWithImages — text length=${text.length} imageCount=${uris.size}")
        sendMessageInternal(text, uris, emptyList(), safe)
    }

    @ReactMethod
    fun sendMessageWithAudio(text: String, audioUris: ReadableArray?, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        val uris = readableArrayToStringList(audioUris)
        sendMessageInternal(text, emptyList(), uris, safe)
    }

    @ReactMethod
    fun sendMessageWithMedia(text: String, imageUris: ReadableArray?, audioUris: ReadableArray?, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        val imgs = readableArrayToStringList(imageUris)
        val auds = readableArrayToStringList(audioUris)
        sendMessageInternal(text, imgs, auds, safe)
    }

    private fun sendMessageInternal(text: String, imageUris: List<String>, audioUris: List<String>, safe: SafePromise) {
        scope.launch {
            currentJob?.join()

            val conv = conversation
            if (conv == null) {
                Log.w(TAG, "sendMessage — no conversation, call resetConversation first")
                safe.reject("LITERT_NO_CONV", "No conversation. Call resetConversation first.", null)
                return@launch
            }

            currentJob = launch {
                try {
                    val contents = buildSendContents(imageUris, audioUris, text, safe) ?: return@launch

                    var tokenCount = 0
                    conv.sendMessageAsync(contents)
                        .collect { message ->
                            tokenCount++
                            if (tokenCount == 1) Log.i(TAG, "sendMessage — first message from model (audio=${audioUris.size} image=${imageUris.size})")
                            dispatchStreamToken(message)
                        }

                    sendEvent(EVENT_COMPLETE, buildBenchmarkJson(conv))
                    safe.resolve(null)
                } catch (e: CancellationException) {
                    Log.i(TAG, "sendMessage — job cancelled")
                    sendEvent(EVENT_COMPLETE, "")
                    safe.resolve(null)
                } catch (e: OutOfMemoryError) {
                    Log.e(TAG, "sendMessage — OOM: ${e.message}")
                    sendEvent(EVENT_ERROR, "Out of memory processing image")
                    safe.reject("LITERT_OOM", "Out of memory processing image", null)
                } catch (e: Exception) {
                    Log.e(TAG, "sendMessage — error: ${e.message}", e)
                    sendEvent(EVENT_ERROR, e.message ?: "Unknown error")
                    safe.reject("LITERT_GEN_ERROR", "Generation failed: ${e.message}", e)
                } finally {
                    currentJob = null
                }
            }
        }
    }

    private fun readableArrayToStringList(array: ReadableArray?): List<String> {
        if (array == null) return emptyList()
        val values = mutableListOf<String>()
        for (i in 0 until array.size()) {
            val value = array.getString(i)?.trim()
            if (!value.isNullOrEmpty()) values += value
        }
        return values
    }

    // -------------------------------------------------------------------------
    // respondToToolCall — called from JS to unblock a pending tool execute()
    // -------------------------------------------------------------------------

    @ReactMethod
    fun respondToToolCall(callId: String, result: String) {
        Log.d(TAG, "respondToToolCall — callId=$callId resultLen=${result.length}")
        pendingToolCalls.remove(callId)?.complete(result)
    }

    // -------------------------------------------------------------------------
    // stopGeneration
    // -------------------------------------------------------------------------

    @ReactMethod
    fun stopGeneration(promise: Promise) {
        val safe = SafePromise(promise, TAG)
        Log.i(TAG, "stopGeneration — signalling stop")
        // Cancel the coroutine job — CancellationException propagates into sendMessageAsync
        currentJob?.cancel()
        // Signal the native inference thread to stop — safe to call from any thread
        try {
            conversation?.cancelProcess()
        } catch (e: Exception) {
            Log.w(TAG, "stopGeneration — cancelProcess error: ${e.message}")
        }
        Log.i(TAG, "stopGeneration — done")
        safe.resolve(null)
    }

    // -------------------------------------------------------------------------
    // unloadModel — conversation first, then engine (order is critical)
    // -------------------------------------------------------------------------

    @ReactMethod
    fun unloadModel(promise: Promise) {
        val safe = SafePromise(promise, TAG)
        Log.i(TAG, "unloadModel — starting cleanup")

        scope.launch {
            try {
                cleanupEngine()
                activeBackend = "cpu"
                supportsVision = false
                Log.i(TAG, "unloadModel — done")
                safe.resolve(null)
            } catch (e: Exception) {
                Log.e(TAG, "unloadModel — error: ${e.message}", e)
                safe.resolve(null) // resolve anyway
            }
        }
    }

    // -------------------------------------------------------------------------
    // getActiveBackend — returns which backend is actually running
    // -------------------------------------------------------------------------

    @ReactMethod
    fun getActiveBackend(promise: Promise) {
        SafePromise(promise, TAG).resolve(activeBackend)
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    private suspend fun closeConversationSafely() {
        // Cancel and wait for any running inference job to fully stop before closing
        currentJob?.cancel()
        currentJob?.join()
        currentJob = null

        pendingToolCalls.forEach { (callId, deferred) ->
            Log.d(TAG, "closeConversationSafely — cancelling pending tool call $callId")
            deferred.cancel(CancellationException("Conversation closed"))
        }
        pendingToolCalls.clear()

        // Null first — any concurrent caller gets null and returns, preventing double-close
        val conv = conversation ?: return
        conversation = null

        // Safety net: signal stop in case stopGeneration was not called before close
        try {
            conv.cancelProcess()
        } catch (e: Exception) {
            Log.w(TAG, "closeConversationSafely — cancelProcess error: ${e.message}")
        }
        try {
            conv.close()
            Log.d(TAG, "closeConversationSafely — closed")
        } catch (e: Exception) {
            Log.w(TAG, "closeConversationSafely — error: ${e.message}")
        }
    }

    private suspend fun cleanupEngine() {
        // conversation MUST be closed before engine
        closeConversationSafely()
        parkedConversation?.let { parked ->
            parkedConversation = null
            try { parked.close() } catch (e: Exception) { Log.w(TAG, "cleanupEngine — parked close error: ${e.message}") }
        }
        try {
            engine?.close()
            Log.d(TAG, "cleanupEngine — engine closed")
        } catch (e: Exception) {
            Log.w(TAG, "cleanupEngine — engine close error (ignored): ${e.message}")
        } finally {
            engine = null
        }
    }

    // -------------------------------------------------------------------------
    // getMemoryInfo — live RAM usage + process GPU memory
    // -------------------------------------------------------------------------

    @ReactMethod
    fun getMemoryInfo(promise: Promise) {
        val safe = SafePromise(promise, TAG)
        try {
            val am = reactContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager

            // System RAM
            val ramInfo = ActivityManager.MemoryInfo()
            am.getMemoryInfo(ramInfo)
            val totalRamMb = ramInfo.totalMem / (1024 * 1024)
            val availRamMb = ramInfo.availMem / (1024 * 1024)
            val usedRamMb = totalRamMb - availRamMb

            // Process GPU memory (graphics + GL textures) via Debug.MemoryInfo
            val memInfo = Debug.MemoryInfo()
            Debug.getMemoryInfo(memInfo)
            val gpuPrivateMb = try {
                (memInfo.getMemoryStat("summary.graphics") ?: "0").toLong() / 1024
            } catch (e: Exception) { 0L }

            val result = Arguments.createMap().apply {
                putDouble("totalRamMb", totalRamMb.toDouble())
                putDouble("usedRamMb", usedRamMb.toDouble())
                putDouble("availRamMb", availRamMb.toDouble())
                putDouble("gpuPrivateMb", gpuPrivateMb.toDouble())
                putBoolean("lowMemory", ramInfo.lowMemory)
            }
            safe.resolve(result)
        } catch (e: Exception) {
            safe.reject("MEM_ERROR", "Failed to get memory info: ${e.message}", e)
        }
    }

    private fun parseBackend(s: String): Backend = when (s.lowercase()) {
        "npu", "htp" -> Backend.NPU(
            nativeLibraryDir = reactContext.applicationInfo.nativeLibraryDir
        )
        "gpu", "opencl", "metal" -> Backend.GPU()
        else -> Backend.CPU()
    }

    private fun backendName(b: Backend): String = when (b) {
        is Backend.NPU -> "npu"
        is Backend.GPU -> "gpu"
        else           -> "cpu"
    }

    /** Vision delegate matched to the main backend tier (CPU main -> CPU vision, NPU main ->
     *  NPU vision, as in Google's Tensor TPU reference app). Also honors the Pixel 10 GPU
     *  gate: never hand the GPU vision delegate to a device where GPU init crashes. */
    private fun visionBackendFor(mainBackend: Backend): Backend = when {
        mainBackend is Backend.NPU -> Backend.NPU(nativeLibraryDir = reactContext.applicationInfo.nativeLibraryDir)
        mainBackend is Backend.CPU || shouldSkipGpu() -> Backend.CPU()
        else -> Backend.GPU()
    }

    // -------------------------------------------------------------------------
    // getNpuSupport — can this phone run a LiteRT NPU build, and on which vendor's runtime?
    // Google Tensor today (TensorTpu); another vendor adds its own check object beside it.
    // -------------------------------------------------------------------------

    @ReactMethod
    fun getNpuSupport(promise: Promise) {
        val safe = SafePromise(promise, TAG)
        val sdk = Build.VERSION.SDK_INT
        val socModel = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Build.SOC_MODEL else ""
        val socManufacturer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Build.SOC_MANUFACTURER else ""
        val generation = TensorTpu.generation(socModel, socManufacturer)
        val dispatchLibPresent = File(reactContext.applicationInfo.nativeLibraryDir, TensorTpu.DISPATCH_LIB).exists()
        // Only probe the vendor library on a phone that passed the cheap checks.
        val eligible = generation != null && sdk >= TensorTpu.MIN_SDK && dispatchLibPresent
        val vendorLoads = eligible && vendorLibLoads()
        val driver = if (vendorLoads) TensorDriver.version() else null
        val reason = TensorTpu.unsupportedReason(
            generation, sdk, Build.ID ?: "", dispatchLibPresent,
            vendorLibLoads = !eligible || vendorLoads,
            previousInitCrashed = tpuLoadCrashedBefore(),
            driver = driver,
        )
        Log.i(TAG, "getNpuSupport — soc=$socModel/$socManufacturer build=${Build.ID} tensorGeneration=$generation sdk=$sdk dispatchLib=$dispatchLibPresent driver=$driver reason=$reason")
        safe.resolve(Arguments.createMap().apply {
            putBoolean("supported", reason == null)
            if (generation != null) putString("vendor", "google-tensor") else putNull("vendor")
            // The chip and build, for the shared LiteRT NPU rules and for Test Lab logs (a BP2A build fails the gate).
            putString("soc", socModel)
            putString("buildId", Build.ID ?: "")
            if (generation != null) putInt("tensorGeneration", generation) else putNull("tensorGeneration")
            if (reason != null) putString("reason", reason) else putNull("reason")
            if (driver != null) putString("driver", driver) else putNull("driver")
        })
    }

    private fun vendorLibLoads(): Boolean = try {
        System.loadLibrary(TensorTpu.VENDOR_LIB)
        true
    } catch (e: Throwable) {
        Log.w(TAG, "getNpuSupport — lib${TensorTpu.VENDOR_LIB}.so does not load: ${e.message}")
        false
    }

    // Strikes are keyed to this install: an app update gets a fresh start.
    private val tpuPrefs by lazy { reactContext.getSharedPreferences("litert_tpu", Context.MODE_PRIVATE) }
    private fun installStamp(): Long = try {
        reactContext.packageManager.getPackageInfo(reactContext.packageName, 0).lastUpdateTime
    } catch (e: Exception) { 0L }

    private fun markTpuLoadInFlight(inFlight: Boolean) {
        // commit(), not apply(): the marker must be on disk before a native abort can kill us.
        val edit = tpuPrefs.edit()
        if (inFlight) edit.putBoolean(TPU_LOAD_IN_FLIGHT, true) else edit.remove(TPU_LOAD_IN_FLIGHT)
        edit.commit()
    }

    private fun recordTpuLoadSucceeded() { tpuPrefs.edit().remove(TPU_LOAD_STRIKES).commit() }

    /**
     * A marker still set at launch means a TPU load never returned: the process died in it. Two
     * such deaths in a row (one may just be the user closing the app mid-load) turn the TPU off
     * for this install, so a crashing TPU runtime cannot crash the app on every load.
     */
    private fun tpuLoadCrashedBefore(): Boolean {
        val stamp = installStamp()
        var strikes = if (tpuPrefs.getLong(TPU_STRIKES_STAMP, stamp) == stamp) tpuPrefs.getInt(TPU_LOAD_STRIKES, 0) else 0
        if (tpuPrefs.getBoolean(TPU_LOAD_IN_FLIGHT, false)) {
            strikes++
            tpuPrefs.edit().remove(TPU_LOAD_IN_FLIGHT).putInt(TPU_LOAD_STRIKES, strikes).putLong(TPU_STRIKES_STAMP, stamp).commit()
        }
        return strikes >= TPU_MAX_STRIKES
    }

    /**
     * Memory the phone can still hand out, in MB: the kernel's own figure, the one the app's load check
     * reads. `availMem` read 2.2 GB lower on a OnePlus Nord 5, and Gemma 4 E4B got 1,024 tokens where
     * 4,096 fit: the instructions filled them and replies stopped mid-sentence (30 Dec 2026).
     */
    private fun availableRamMb(): Long {
        val am = reactContext.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val info = ActivityManager.MemoryInfo()
        am.getMemoryInfo(info)
        return AvailableMemory.bytes(info) / (1024 * 1024)
    }

    /**
     * Clamp the requested token budget to what free RAM can hold. The KV cache grows
     * with the budget, so an over-budget request aborts engine creation or segfaults
     * during inference under memory pressure. We reserve the model weights plus headroom
     * and estimate the rest as KV cache, never going below a 1024-token floor so a model
     * still loads. Returns the requested value unchanged when memory is comfortable or
     * when we can't measure it.
     */
    private fun resolveSafeMaxTokens(modelPath: String, requested: Int): Int {
        return try {
            val avail = availableRamMb()
            val modelMb = (File(modelPath).length() / (1024 * 1024)).coerceAtLeast(0)
            val safe = clampMaxTokens(requested, avail, modelMb)
            if (safe < requested) {
                Log.w(TAG, "resolveSafeMaxTokens — clamping tokens $requested -> $safe (avail=${avail}MB, model=${modelMb}MB)")
            }
            safe
        } catch (e: Exception) {
            Log.w(TAG, "resolveSafeMaxTokens — failed, using requested $requested: ${e.message}")
            requested
        }
    }

    /**
     * Decode image URI → Bitmap → PNG bytes.
     * Handles content:// (gallery picker) and file:// (filesystem) URIs.
     * Converting to PNG ensures the model receives a well-formed image format
     * regardless of the source (JPEG, WebP, HEIC, etc.).
     * Max dimension is capped at 1024px to avoid OOM on large photos.
     */
    private fun readImageAsPngBytes(uri: String): ByteArray {
        val inputStream: InputStream = if (uri.startsWith("content://")) {
            reactContext.contentResolver.openInputStream(Uri.parse(uri))
                ?: throw IllegalArgumentException("Cannot open content URI: $uri")
        } else {
            File(uri.removePrefix("file://")).inputStream()
        }

        val bitmap = inputStream.use { BitmapFactory.decodeStream(it) }
            ?: throw IllegalArgumentException("Failed to decode image from URI: $uri")

        // Scale down if either dimension exceeds 1024px to avoid OOM
        val scaled = scaleBitmapIfNeeded(bitmap, maxDim = 1024)

        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.PNG, 100, out)
        if (scaled !== bitmap) scaled.recycle()
        bitmap.recycle()
        return out.toByteArray()
    }

    private fun scaleBitmapIfNeeded(src: Bitmap, maxDim: Int): Bitmap {
        val w = src.width
        val h = src.height
        if (w <= maxDim && h <= maxDim) return src
        val scale = maxDim.toFloat() / maxOf(w, h)
        val newW = (w * scale).toInt()
        val newH = (h * scale).toInt()
        return Bitmap.createScaledBitmap(src, newW, newH, true)
    }

    /**
     * Convert a JSON array of prior turns into LiteRT Message objects for ConversationConfig.initialMessages.
     * Only user/assistant text turns are replayed — tool call bridge messages are skipped because
     * the native SDK doesn't need them when automaticToolCalling handles the cycle.
     * Format: [{"role":"user"|"assistant","content":"..."}]
     */
    private fun parseHistoryMessages(historyJson: String): List<LiteRTMessage> {
        if (historyJson.isBlank()) return emptyList()
        return try {
            val arr = JsonParser.parseString(historyJson).asJsonArray
            arr.mapNotNull { element ->
                val obj = element.asJsonObject
                val content = obj.get("content")?.asString?.trim() ?: return@mapNotNull null
                if (content.isEmpty()) return@mapNotNull null
                when (obj.get("role")?.asString) {
                    "user"      -> LiteRTMessage.user(content)
                    "assistant" -> LiteRTMessage.model(Contents.of(content))
                    else        -> return@mapNotNull null
                }
            }.also { Log.i(TAG, "parseHistoryMessages — replaying ${it.size} turns") }
        } catch (e: Exception) {
            Log.w(TAG, "parseHistoryMessages — failed: ${e.message}")
            emptyList()
        }
    }

    /**
     * Parse toolsJson (OpenAPI-format array) into a list of ToolProviders.
     * Each ToolProvider wraps one OpenApiTool whose execute() bridges the synchronous SDK
     * callback to async JS via CompletableDeferred:
     *   1. Emit litert_tool_call event to JS with a unique callId and the raw args JSON string
     *   2. Block on a CompletableDeferred until JS calls respondToToolCall(callId, result)
     *   3. Return the result string to the SDK
     */
    private fun buildToolProviders(toolsJson: String): List<ToolProvider> {
        if (toolsJson.isBlank()) return emptyList()
        return try {
            val toolsArray = JsonParser.parseString(toolsJson).asJsonArray
            if (toolsArray.size() == 0) return emptyList()

            val providers = toolsArray.mapNotNull { element ->
                val wrapper = element.asJsonObject

                // JS sends OpenAI format: { type: "function", function: { name, description, parameters } }
                // LiteRT SDK expects the unwrapped OpenAPI object: { name, description, parameters }
                val funcObj = if (wrapper.has("function"))
                    wrapper.getAsJsonObject("function")
                else
                    wrapper

                val toolName = funcObj.get("name")?.asString ?: return@mapNotNull null

                // Build clean OpenAPI JSON for the SDK
                val openApiJson = com.google.gson.JsonObject().apply {
                    addProperty("name", toolName)
                    funcObj.get("description")?.let { addProperty("description", it.asString) }
                    funcObj.get("parameters")?.let { add("parameters", it) }
                }.toString()

                debugLog("tool schema — $toolName: $openApiJson")

                val openApiTool = object : OpenApiTool {
                    override fun getToolDescriptionJsonString(): String = openApiJson

                    override fun execute(argsJson: String): String {
                        val callId = UUID.randomUUID().toString()
                        val deferred = CompletableDeferred<String>()
                        pendingToolCalls[callId] = deferred

                        val eventJson = """{"id":"$callId","name":"$toolName","arguments":$argsJson}"""
                        debugLog("tool_call — callId=$callId name=$toolName argsLen=${argsJson.length}")
                        sendEvent(EVENT_TOOL_CALL, eventJson)

                        return try {
                            runBlocking { withTimeout(30_000L) { deferred.await() } }
                        } catch (e: TimeoutCancellationException) {
                            debugLog("tool_call timed out — callId=$callId name=$toolName")
                            pendingToolCalls.remove(callId)
                            "Error: Tool call timed out"
                        } catch (e: CancellationException) {
                            pendingToolCalls.remove(callId)
                            "Error: Tool call cancelled"
                        }
                    }
                }
                tool(openApiTool)
            }

            debugLog("buildToolProviders — registered ${providers.size} tools: [${toolsArray.mapNotNull { it.asJsonObject.getAsJsonObject("function")?.get("name")?.asString }.joinToString()}]")
            providers
        } catch (e: Exception) {
            debugLog("buildToolProviders — failed to parse toolsJson: ${e.message}")
            emptyList()
        }
    }

    private fun sendEvent(eventName: String, data: String) {
        try {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(eventName, data)
        } catch (e: Exception) {
            Log.w(TAG, "sendEvent — failed to emit $eventName: ${e.message}")
        }
    }

    private fun debugLog(msg: String) {
        Log.i(TAG, msg)
        sendEvent(EVENT_DEBUG_LOG, msg)
    }

    override fun onCatalystInstanceDestroy() {
        Log.i(TAG, "onCatalystInstanceDestroy — cleaning up")
        scope.cancel()
        runBlocking { cleanupEngine() }
        super.onCatalystInstanceDestroy()
    }
}
