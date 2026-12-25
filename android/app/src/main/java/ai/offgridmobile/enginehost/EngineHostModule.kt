package ai.offgridmobile.enginehost

import ai.offgridmobile.SafePromise
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * Runs the one engine API (our Lemonade fork, `lemond`) and its engines as programs of this app, like the picture
 * engine: they ship as lib*.so so Android unpacks them where they may run. Everything stays on the phone's loopback
 * address behind a key made for each start.
 */
class EngineHostModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val worker = Executors.newSingleThreadExecutor()
    private var process: Process? = null
    private var address: Pair<String, String>? = null

    override fun getName() = "EngineHost"

    private val libs get() = File(reactApplicationContext.applicationInfo.nativeLibraryDir)
    private val root get() = File(reactApplicationContext.filesDir, "engine-host")

    /** False in a build that carries no engines. */
    @ReactMethod
    fun isAvailable(promise: Promise) = promise.resolve(File(libs, PROGRAM).exists())

    /** Starts the API with these models (Lemonade's user_models.json), or answers with the running one. */
    @ReactMethod
    fun start(modelsJson: String, promise: Promise) {
        val safe = SafePromise(promise, TAG)
        worker.execute {
            try {
                val running = address?.takeIf { process?.isAlive == true }
                val (url, key) = running ?: launch(modelsJson)
                safe.resolve(Arguments.createMap().apply { putString("url", url); putString("key", key) })
            } catch (e: Exception) {
                stopProcess()
                safe.reject("ENGINE_HOST", e.message ?: "The engine did not start.", e)
            }
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        val safe = SafePromise(promise, TAG)
        worker.execute { stopProcess(); safe.resolve(null) }
    }

    override fun invalidate() {
        worker.execute { stopProcess() }
        worker.shutdown()
        super.invalidate()
    }

    private fun launch(modelsJson: String): Pair<String, String> {
        stopProcess()
        val program = File(libs, PROGRAM)
        check(program.exists()) { "This build carries no engines." }
        val config = File(root, "config").apply { mkdirs() }
        val cache = File(root, "cache").apply { mkdirs() }
        val temp = File(root, "tmp").apply { deleteRecursively(); mkdirs() }
        copyAssets("engine-host/resources", File(root, "resources"))
        val (port, socketPort) = freePorts()
        File(config, "config.json").writeText(configFor(port, socketPort).toString())
        File(config, "user_models.json").writeText(modelsJson)
        val key = UUID.randomUUID().toString()
        val log = File(root, "engine.log")
        process = ProcessBuilder(
            program.path, "--port", "$port", "--host", LOOPBACK, "--no-broadcast", cache.path, config.path,
        ).directory(root).redirectErrorStream(true).redirectOutput(log).apply {
            environment().putAll(
                mapOf(
                    "HOME" to root.path, "TMPDIR" to temp.path, "XDG_RUNTIME_DIR" to temp.path,
                    "LEMONADE_RESOURCE_ROOT" to root.path, "LEMONADE_API_KEY" to key,
                    // The engines behind the API ask for the same key: other apps can reach their ports too.
                    "LLAMA_API_KEY" to key,
                    "LD_LIBRARY_PATH" to "${libs.path}:/vendor/lib64",
                ),
            )
        }.start()
        val url = "http://$LOOPBACK:$port/api/v1"
        waitUntilReady("$url/models", key, log)
        Log.i(TAG, "Engine API ready on port $port")
        return (url to key).also { address = it }
    }

    private fun configFor(port: Int, socketPort: Int): JSONObject {
        fun engine(program: String) = JSONObject()
            .put("backend", "opencl")
            .put("opencl_bin", File(libs, program).path)
            .put("cpu_bin", File(libs, program).path)
        return JSONObject()
            .put("config_version", 2).put("host", LOOPBACK).put("port", port).put("websocket_port", socketPort)
            .put("broadcast", false).put("telemetry", false).put("offline", true).put("no_fetch_executables", true)
            .put("auto_check_model_updates", false).put("auto_update_models", false)
            // A phone shares one memory: models are unloaded when it runs low.
            .put("auto_evict", true).put("auto_evict_threshold_pct", 0.8)
            .put("ctx_size", 4096)
            .put("llamacpp", engine("libllama-server.so").put("prefer_system", false))
            .put("sdcpp", engine("libsd-server.so"))
            .put("whispercpp", engine("libwhisper-server.so"))
    }

    private fun waitUntilReady(url: String, key: String, log: File) {
        val end = System.currentTimeMillis() + START_TIMEOUT_MS
        while (System.currentTimeMillis() < end) {
            check(process?.isAlive == true) { "The engine stopped while starting: ${log.readText().takeLast(LOG_TAIL)}" }
            if (answers(url, key)) return
            Thread.sleep(POLL_MS)
        }
        error("The engine did not answer in ${START_TIMEOUT_MS / 1000} s: ${log.readText().takeLast(LOG_TAIL)}")
    }

    private fun answers(url: String, key: String): Boolean = try {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.setRequestProperty("Authorization", "Bearer $key")
        connection.connectTimeout = 1000
        connection.readTimeout = 2000
        connection.responseCode.also { connection.disconnect() } == HttpURLConnection.HTTP_OK
    } catch (_: IOException) {
        false
    }

    /** SIGTERM first: the API stops its engine programs itself. */
    private fun stopProcess() {
        val running = process ?: return
        running.destroy()
        if (!running.waitFor(STOP_SECONDS, TimeUnit.SECONDS)) running.destroyForcibly()
        process = null
        address = null
    }

    private fun freePorts(): Pair<Int, Int> =
        ServerSocket(0).use { a -> ServerSocket(0).use { b -> a.localPort to b.localPort } }

    private fun copyAssets(from: String, to: File) {
        val assets = reactApplicationContext.assets
        val children = assets.list(from).orEmpty()
        if (children.isEmpty()) {
            to.parentFile?.mkdirs()
            assets.open(from).use { input -> to.outputStream().use { input.copyTo(it) } }
        } else {
            children.forEach { copyAssets("$from/$it", File(to, it)) }
        }
    }

    private companion object {
        const val TAG = "EngineHost"
        const val PROGRAM = "liblemond.so"
        const val LOOPBACK = "127.0.0.1"
        const val START_TIMEOUT_MS = 20_000L
        const val POLL_MS = 200L
        const val STOP_SECONDS = 5L
        const val LOG_TAIL = 600
    }
}
