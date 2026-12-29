package ai.offgridmobile.onnx

import android.app.Application
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.nio.FloatBuffer

@Suppress("kotlin:S100") // Backtick test names are idiomatic Kotlin
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class OnnxModuleTest {

    private fun profile(vararg steps: Pair<String, Int>) = steps.joinToString(",", """[{"cat":"Session","name":"model_run","dur":999}""", "]") { (provider, micros) ->
        """,{"cat":"Node","dur":$micros,"args":{"provider":"$provider"}}"""
    }.replace(",,", ",")

    @Test
    fun `the chip is the one ONNX Runtime's own record names`() {
        val work = OnnxModule.workByDevice(profile("CPUExecutionProvider" to 5, "CPUExecutionProvider" to 5))
        assertEquals(2, work.getValue("cpu").steps)
        assertEquals("cpu", OnnxModule.deviceOf(work))
    }

    @Test
    fun `a model split between chips ran on the one that worked longest`() {
        val mostlyNpu = OnnxModule.workByDevice(profile("CPUExecutionProvider" to 5, "QNNExecutionProvider" to 900))
        assertEquals("hexagon", OnnxModule.deviceOf(mostlyNpu))
        val mostlyCpu = OnnxModule.workByDevice(profile("CPUExecutionProvider" to 900, "QNNExecutionProvider" to 5))
        assertEquals("cpu", OnnxModule.deviceOf(mostlyCpu))
    }

    @Test
    fun `a record without steps claims no chip`() {
        assertEquals("unknown", OnnxModule.deviceOf(OnnxModule.workByDevice(profile())))
    }

    @Test
    fun `a sentence is the mean of its words only, one long`() {
        val states = FloatBuffer.wrap(floatArrayOf(1f, 0f, 5f, 8f, 99f, 99f)) // two words, then padding
        assertArrayEquals(floatArrayOf(0.6f, 0.8f), OnnxModule.pool(states, 2, 2), 1e-6f)
    }

    @Test
    fun `the text engine keeps its place on the NPU's library path`() {
        assertEquals("/ours", OnnxModule.withLibraries(null, "/ours"))
        assertEquals("/text;/ours", OnnxModule.withLibraries("/text", "/ours"))
        assertEquals("/text;/ours", OnnxModule.withLibraries("/text;/ours", "/ours"))
    }
}
