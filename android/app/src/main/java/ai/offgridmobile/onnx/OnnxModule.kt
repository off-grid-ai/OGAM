package ai.offgridmobile.onnx

import ai.offgridmobile.SafePromise
import ai.onnxruntime.OnnxJavaType
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.system.Os
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import org.json.JSONArray
import java.io.File
import java.nio.IntBuffer
import java.nio.LongBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.sqrt

/**
 * ONNX Runtime (Microsoft's onnxruntime-android-qnn): sentence embeddings on the CPU or the Hexagon NPU.
 * The Hexagon libraries are the ones the app already ships for pictures.
 */
class OnnxModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {

    /** `inputs`: each input's name, and whether it takes 32-bit numbers (NPU models) in place of 64-bit. */
    private class Open(val session: OrtSession, val inputs: Map<String, Boolean>, val fixedLength: Int?)

    private val sessions = ConcurrentHashMap<Int, Open>()
    private val nextId = AtomicInteger(1)

    /** One lane: a session is never closed while it runs. */
    private val lane = Executors.newSingleThreadExecutor()

    override fun getName(): String = NAME

    /** Opens the model and runs it once, so the reply names the chip its steps really ran on. */
    @ReactMethod
    fun open(path: String, device: String, threads: Double, promise: Promise) = work(promise, "ONNX_OPEN_FAILED") {
        val environment = OrtEnvironment.getEnvironment()
        val npu = device == HEXAGON
        val session = OrtSession.SessionOptions().use { options ->
            options.setIntraOpNumThreads(threads.toInt())
            options.enableProfiling(File(reactApplicationContext.cacheDir, "onnx-profile").path)
            if (npu) useHexagon(options)
            environment.createSession(path, options)
        }
        try {
            val inputs = session.inputInfo.mapValues { (it.value.info as TensorInfo).type == OnnxJavaType.INT32 }
            val opened = Open(session, inputs, if (npu) NPU_LENGTH else null)
            meanPooled(opened, longArrayOf(101, 102))
            val record = File(session.endProfiling())
            val work = workByDevice(record.readText()).also { record.delete() }
            val id = nextId.getAndIncrement()
            sessions[id] = opened
            Arguments.createMap().apply {
                putInt("id", id)
                putString("device", deviceOf(work))
                putMap("steps", Arguments.createMap().apply { work.forEach { (chip, done) -> putInt(chip, done.steps) } })
            }
        } catch (error: Throwable) {
            session.close()
            throw error
        }
    }

    /** One text's tokens to one unit-length vector. */
    @ReactMethod
    fun embed(id: Double, tokens: ReadableArray, promise: Promise) = work(promise, "ONNX_RUN_FAILED") {
        val opened = sessions[id.toInt()] ?: error("This ONNX model is closed.")
        val vector = meanPooled(opened, LongArray(tokens.size()) { tokens.getDouble(it).toLong() })
        Arguments.createArray().apply { vector.forEach { pushDouble(it.toDouble()) } }
    }

    @ReactMethod
    fun close(id: Double, promise: Promise) = work(promise, "ONNX_CLOSE_FAILED") {
        sessions.remove(id.toInt())?.session?.close()
        null
    }

    private fun useHexagon(options: OrtSession.SessionOptions) {
        // Qualcomm's libraries, which OGAI-E brings.
        val libraries = File(reactApplicationContext.applicationInfo.nativeLibraryDir)
        Os.setenv("ADSP_LIBRARY_PATH", withLibraries(Os.getenv("ADSP_LIBRARY_PATH"), libraries.path), true)
        // The NPU compiles a graph for one size, so every text is padded to it.
        options.setSymbolicDimensionValue("batch_size", 1)
        options.setSymbolicDimensionValue("sequence_length", NPU_LENGTH.toLong())
        options.addQnn(
            mapOf(
                "backend_path" to File(libraries, "libQnnHtp.so").path,
                "htp_performance_mode" to "burst",
                "enable_htp_fp16_precision" to "1",
            ),
        )
    }

    private fun meanPooled(opened: Open, tokens: LongArray): FloatArray {
        val length = opened.fixedLength ?: tokens.size
        val used = minOf(tokens.size, length)
        val shape = longArrayOf(1, length.toLong())
        val environment = OrtEnvironment.getEnvironment()
        val feeds = opened.inputs.mapValues { (name, small) ->
            val values = when (name) {
                "input_ids" -> tokens.copyOf(length)
                "attention_mask" -> LongArray(length) { if (it < used) 1L else 0L }
                else -> LongArray(length)
            }
            if (small) OnnxTensor.createTensor(environment, IntBuffer.wrap(IntArray(length) { values[it].toInt() }), shape)
            else OnnxTensor.createTensor(environment, LongBuffer.wrap(values), shape)
        }
        try {
            opened.session.run(feeds).use { result ->
                val states = result[0] as OnnxTensor
                return pool(states.floatBuffer, used, states.info.shape.last().toInt())
            }
        } finally {
            feeds.values.forEach { it.close() }
        }
    }

    private fun work(promise: Promise, code: String, task: () -> Any?) {
        val safe = SafePromise(promise, NAME)
        lane.execute {
            // Throwable: a phone without the library throws UnsatisfiedLinkError.
            try {
                safe.resolve(task())
            } catch (error: Throwable) {
                safe.reject(code, error.message ?: error.toString(), error)
            }
        }
    }

    override fun invalidate() {
        lane.execute {
            sessions.values.forEach { it.session.close() }
            sessions.clear()
        }
        super.invalidate()
    }

    companion object {
        const val NAME = "OnnxModule"
        private const val HEXAGON = "hexagon"
        private const val NPU_LENGTH = 256

        /** The text engine keeps its own NPU libraries on this path, so ours are added to it. */
        internal fun withLibraries(path: String?, directory: String): String {
            val places = path.orEmpty().split(';').filter { it.isNotEmpty() }
            return if (directory in places) places.joinToString(";") else (places + directory).joinToString(";")
        }

        internal class Work(val steps: Int, val micros: Long)

        /** ONNX Runtime's own record of a run: how many steps each chip took, and how long they lasted. */
        internal fun workByDevice(profile: String): Map<String, Work> {
            val events = JSONArray(profile)
            return (0 until events.length()).map { events.getJSONObject(it) }
                .filter { !it.optJSONObject("args")?.optString("provider").isNullOrEmpty() }
                .groupBy { deviceName(it.getJSONObject("args").getString("provider")) }
                .mapValues { (_, steps) -> Work(steps.size, steps.sumOf { it.optLong("dur") }) }
        }

        private fun deviceName(provider: String): String = when (provider) {
            "QNNExecutionProvider" -> HEXAGON
            "CPUExecutionProvider" -> "cpu"
            else -> "unknown"
        }

        /** A model can be split between chips: the one that worked longest is the one it ran on. */
        internal fun deviceOf(work: Map<String, Work>): String = work.maxByOrNull { it.value.micros }?.key ?: "unknown"

        /** The mean of the words' vectors, made one long, as sentence-transformers models are trained. */
        internal fun pool(states: java.nio.FloatBuffer, words: Int, size: Int): FloatArray {
            val vector = FloatArray(size)
            for (word in 0 until words) for (i in 0 until size) vector[i] += states.get(word * size + i)
            val norm = sqrt(vector.sumOf { (it * it).toDouble() }).toFloat()
            return if (norm > 0f) FloatArray(size) { vector[it] / norm } else vector
        }
    }
}
