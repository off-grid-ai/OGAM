package ai.offgridmobile.litert

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LiteRTThinkingTest {
    @Test
    fun `Gemma keeps its own thinking mark`() {
        val (system, thinks) = LiteRTThinking.of("<|think|>\nBe brief.", "gemma-4-E4B-it.litertlm")
        assertEquals("<|think|>\nBe brief.", system)
        assertNull(thinks)
    }

    @Test
    fun `any other model gets the engine's switch and no mark`() {
        val (system, thinks) = LiteRTThinking.of("<|think|>\nBe brief.", "Qwen3.5-0.8B_q8.litertlm")
        assertEquals("Be brief.", system)
        assertEquals(true, thinks)
    }

    @Test
    fun `thinking off is said out loud`() {
        val (system, thinks) = LiteRTThinking.of("Be brief.", "Qwen3.5-0.8B_q8.litertlm")
        assertEquals("Be brief.", system)
        assertEquals(false, thinks)
    }
}
