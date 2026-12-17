package ai.offgridmobile.vault

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.autofill.AutofillManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * JS side of Vault AutoFill on Android (src/services/vaultAutofill.ts, vaultAutofillEntry.ts): keeps
 * the logins' names and sites for the autofill service, switches it on and off with Pro, hands the
 * app the waiting request and gives the chosen login back. Same name as the iOS module.
 */
class VaultAutofillModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val index by lazy { AutofillIndex(reactContext) }

    init {
        VaultAutofillRequests.onOffer = {
            val running = reactContext.hasActiveReactInstance()
            if (running) {
                reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("VaultAutofillRequested", null)
            }
            running
        }
    }

    override fun getName(): String = "OffgridVaultAutofill"

    override fun invalidate() {
        VaultAutofillRequests.onOffer = null
        super.invalidate()
    }

    @ReactMethod
    fun replaceLogins(logins: ReadableArray, promise: Promise) {
        @Suppress("UNCHECKED_CAST")
        val items = logins.toArrayList().mapNotNull { it as? Map<String, Any?> }
        val parsed = AutofillIndex.fromBridge(items)
        if (index.enabled) index.replace(parsed)
        promise.resolve(if (index.enabled) parsed.size else 0)
    }

    @ReactMethod
    fun replaceCards(cards: ReadableArray, promise: Promise) {
        @Suppress("UNCHECKED_CAST")
        val parsed = AutofillIndex.cardsFromBridge(cards.toArrayList().mapNotNull { it as? Map<String, Any?> })
        if (index.enabled) index.replaceCards(parsed)
        promise.resolve(if (index.enabled) parsed.size else 0)
    }

    @ReactMethod
    fun setEnabled(enabled: Boolean, promise: Promise) {
        index.enabled = enabled
        promise.resolve(null)
    }

    /** Whether this phone has autofill, and whether Off Grid AI is the service it uses. */
    @ReactMethod
    fun getServiceState(promise: Promise) {
        val manager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            reactContext.getSystemService(AutofillManager::class.java)
        } else {
            null
        }
        val supported = manager?.isAutofillSupported == true
        promise.resolve(
            Arguments.createMap().apply {
                putBoolean("supported", supported)
                putBoolean("selected", supported && manager?.hasEnabledAutofillServices() == true)
            },
        )
    }

    /** Android's own "Use Off Grid AI for autofill?" prompt, or its autofill settings. */
    @ReactMethod
    fun requestService(promise: Promise) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            promise.resolve(false)
            return
        }
        val activity = reactContext.currentActivity
        val ask = Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE)
            .setData(Uri.parse("package:${reactContext.packageName}"))
        try {
            if (activity != null) activity.startActivity(ask) else reactContext.startActivity(ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            promise.resolve(true)
        } catch (_: Exception) {
            promise.resolve(false)
        }
    }

    @ReactMethod
    fun takePending(promise: Promise) {
        val request = VaultAutofillRequests.take()
        if (request == null) {
            promise.resolve(null)
            return
        }
        promise.resolve(
            Arguments.createMap().apply {
                putString("id", request.id)
                putString("mode", request.mode.wire)
                putString("recordId", request.recordId)
                putString("site", request.site)
                putString("app", request.app)
                putString("appName", request.appName)
                putArray("matchIds", Arguments.fromList(request.matchIds))
                putString("kind", request.kind.wire)
                putMap("typed", Arguments.createMap().apply { request.typed.forEach { (role, text) -> putString(role, text) } })
            },
        )
    }

    /** A login or card, by role, fills the other app; null leaves its fields as they were. Back to that app either way. */
    @ReactMethod
    fun finish(id: String, values: ReadableMap?, promise: Promise) {
        val byRole = values?.toHashMap()?.mapNotNull { (role, value) -> (value as? String)?.let { role to it } }?.toMap()
        val shown = VaultAutofillRequests.current?.caller?.get()?.opened == true
        val delivered = VaultAutofillRequests.finish(id, byRole)
        if (delivered && shown) reactContext.currentActivity?.moveTaskToBack(true)
        promise.resolve(delivered)
    }

    /** The request needs the person: show the app over the other one. */
    @ReactMethod
    fun openApp(id: String, promise: Promise) {
        VaultAutofillRequests.openApp(id)
        promise.resolve(null)
    }

    @ReactMethod
    fun addListener(eventName: String) {
        // Required by React Native's NativeEventEmitter contract.
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        // Requests are held natively until taken; nothing to stop.
    }
}
