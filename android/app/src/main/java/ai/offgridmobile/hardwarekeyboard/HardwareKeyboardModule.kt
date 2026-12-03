package ai.offgridmobile.hardwarekeyboard

import android.content.res.Configuration
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Whether a hardware keyboard is attached and in use: Samsung DeX, a Bluetooth or USB keyboard,
 * a Chromebook. Read from the configuration, never from keyboard height: a floating on-screen
 * keyboard reports no height, and its return key must still add a line.
 */
class HardwareKeyboardModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "HardwareKeyboardModule"

    @ReactMethod
    fun isConnected(promise: Promise) {
        val config = reactApplicationContext.resources.configuration
        promise.resolve(
            config.keyboard == Configuration.KEYBOARD_QWERTY &&
                config.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO,
        )
    }

    /** Where the Return that just typed a line break came from: a hardware key, and whether with Shift. */
    @ReactMethod
    fun lastEnter(promise: Promise) {
        val (hardware, shift) = HardwareEnter.last()
        promise.resolve(
            Arguments.createMap().apply {
                putBoolean("hardware", hardware)
                putBoolean("shift", shift)
            },
        )
    }
}
