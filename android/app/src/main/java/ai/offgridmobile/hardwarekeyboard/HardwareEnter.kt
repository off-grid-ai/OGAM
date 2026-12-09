package ai.offgridmobile.hardwarekeyboard

import android.os.SystemClock
import android.view.KeyEvent

/**
 * The last Enter pressed on a real keyboard (DeX, Bluetooth, USB, a Chromebook) and whether Shift
 * was held. The on-screen keyboard's return comes from a virtual device, so it is never recorded:
 * it adds a line even while a hardware keyboard is attached.
 */
object HardwareEnter {
    /** How long after the keypress its line break can still be credited to it. */
    const val WINDOW_MS = 500L

    @Volatile private var pressedAt = 0L
    @Volatile private var shift = false

    fun record(event: KeyEvent, now: Long = SystemClock.uptimeMillis()) {
        val enter = event.keyCode == KeyEvent.KEYCODE_ENTER || event.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
        if (event.action != KeyEvent.ACTION_DOWN || !enter) return
        // Only an Enter keypress looks up its device, so other keys cost nothing.
        val fromHardware = event.device?.isVirtual == false
        record(enterDown = true, fromHardware = fromHardware, shiftHeld = event.isShiftPressed, now = now)
    }

    /** Notes an Enter keypress; [fromHardware] is false for the on-screen keyboard's virtual device. */
    fun record(enterDown: Boolean, fromHardware: Boolean, shiftHeld: Boolean, now: Long) {
        if (!enterDown || !fromHardware) return
        shift = shiftHeld
        pressedAt = now
    }

    /** Forgets the last keypress (tests). */
    fun reset() {
        pressedAt = 0L
        shift = false
    }

    /** Whether the Return that just typed a line break was a hardware key, and with Shift. */
    fun last(now: Long = SystemClock.uptimeMillis()): Pair<Boolean, Boolean> {
        val hardware = pressedAt != 0L && now - pressedAt <= WINDOW_MS
        return hardware to (hardware && shift)
    }
}
