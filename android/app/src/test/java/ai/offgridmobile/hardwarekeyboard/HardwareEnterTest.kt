package ai.offgridmobile.hardwarekeyboard

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class HardwareEnterTest {

    @After
    fun forget() = HardwareEnter.reset()

    @Test
    fun `a hardware Enter is credited with the line break it just typed`() {
        HardwareEnter.record(enterDown = true, fromHardware = true, shiftHeld = false, now = 1_000)
        assertEquals(true to false, HardwareEnter.last(now = 1_050))
    }

    @Test
    fun `a hardware Shift+Enter reports Shift`() {
        HardwareEnter.record(enterDown = true, fromHardware = true, shiftHeld = true, now = 1_000)
        assertEquals(true to true, HardwareEnter.last(now = 1_050))
    }

    @Test
    fun `the on-screen return key is never recorded`() {
        HardwareEnter.record(enterDown = true, fromHardware = false, shiftHeld = false, now = 1_000)
        assertEquals(false to false, HardwareEnter.last(now = 1_050))
    }

    @Test
    fun `an old hardware Enter is not credited with a later on-screen return`() {
        HardwareEnter.record(enterDown = true, fromHardware = true, shiftHeld = false, now = 1_000)
        assertEquals(false to false, HardwareEnter.last(now = 1_000 + HardwareEnter.WINDOW_MS + 1))
    }

    @Test
    fun `other keys and key releases change nothing`() {
        HardwareEnter.record(enterDown = false, fromHardware = true, shiftHeld = true, now = 1_000)
        assertEquals(false to false, HardwareEnter.last(now = 1_010))
    }
}
