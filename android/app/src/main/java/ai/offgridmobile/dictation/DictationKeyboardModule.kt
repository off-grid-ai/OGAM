package ai.offgridmobile.dictation

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.uimanager.ViewManager
import java.io.File

/** The JS dictation task hands its result back to the keyboard through here. */
class DictationKeyboardModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName(): String = "DictationKeyboard"

    @ReactMethod
    fun deliver(path: String, text: String) {
        File(path).delete()
        DictationInputMethodService.current?.onTranscript(text)
    }

    /** No transcription model: the keyboard offers to open the model list. */
    @ReactMethod
    fun needsModel(path: String) {
        File(path).delete()
        DictationInputMethodService.current?.onNeedsModel()
    }

    @ReactMethod
    fun fail(path: String, message: String) {
        File(path).delete()
        DictationInputMethodService.current?.onFailure(message)
    }
}

class DictationKeyboardPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(DictationKeyboardModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
