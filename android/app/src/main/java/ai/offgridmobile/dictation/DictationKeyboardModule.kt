package ai.offgridmobile.dictation

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.uimanager.ViewManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.content.Intent
import android.provider.Settings
import android.view.inputmethod.InputMethodManager
import com.facebook.react.bridge.Promise
import java.io.File

/** The JS dictation task hands its result back to the keyboard or the bubble, whichever recorded it. */
class DictationKeyboardModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName(): String = "DictationKeyboard"

    @ReactMethod
    fun deliver(path: String, text: String) {
        File(path).delete()
        (DictationRouter.target ?: DictationInputMethodService.current)?.onTranscript(text)
    }

    /** The words so far, while the person is still talking. */
    @ReactMethod
    fun partial(path: String, text: String) {
        File(path).delete()
        DictationRouter.liveBusy = false
        if (text.isNotBlank()) (DictationRouter.target ?: DictationInputMethodService.current)?.onPartial(text.trim())
    }

    /** No transcription model: the keyboard offers to open the model list. */
    @ReactMethod
    fun needsModel(path: String) {
        File(path).delete()
        (DictationRouter.target ?: DictationInputMethodService.current)?.onNeedsModel()
    }

    /** Whether this build has the bubble: the APKs from GitHub leave it out (Play Protect). */
    @ReactMethod
    fun hasBubble(promise: Promise) {
        val has = try {
            reactApplicationContext.packageManager.getServiceInfo(
                ComponentName(reactApplicationContext, DictationBubbleService::class.java), 0)
            true
        } catch (e: PackageManager.NameNotFoundException) {
            false
        }
        promise.resolve(has)
    }

    /** Whether the bubble is on in Accessibility settings. */
    @ReactMethod
    fun isBubbleOn(promise: Promise) {
        val on = Settings.Secure.getString(reactApplicationContext.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
            ?.split(':')
            ?.any { it.equals("${reactApplicationContext.packageName}/${DictationBubbleService::class.java.name}", ignoreCase = true) }
            ?: false
        promise.resolve(on)
    }

    /** Whether Off Grid AI dictation is the keyboard in use now. */
    @ReactMethod
    fun isKeyboardOn(promise: Promise) {
        val current = Settings.Secure.getString(reactApplicationContext.contentResolver, Settings.Secure.DEFAULT_INPUT_METHOD).orEmpty()
        promise.resolve(current.startsWith("${reactApplicationContext.packageName}/"))
    }

    /** Android's own keyboard picker, to switch to (or from) the dictation keyboard now. */
    @ReactMethod
    fun showKeyboardPicker() {
        (reactApplicationContext.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).showInputMethodPicker()
    }

    /** Accessibility settings, where the bubble is turned on. */
    @ReactMethod
    fun openBubbleSettings() {
        reactApplicationContext.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    @ReactMethod
    fun fail(path: String, message: String) {
        File(path).delete()
        (DictationRouter.target ?: DictationInputMethodService.current)?.onFailure(message)
    }
}

class DictationKeyboardPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(DictationKeyboardModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
