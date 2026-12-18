package ai.offgridmobile.vault

import java.lang.ref.WeakReference
import java.util.UUID

/**
 * The one AutoFill request waiting for the app, and its caller (the invisible screen over the other
 * app, which gives the answer back). Same shape as Scribe's Improve requests.
 */
object VaultAutofillRequests {
    enum class Mode(val wire: String) { FILL("fill"), PICK("pick"), SAVE("save") }

    data class Request(
        val id: String,
        val mode: Mode,
        val kind: AutofillKind,
        val recordId: String?,
        val site: String?,
        val app: String?,
        val appName: String?,
        val matchIds: List<String>,
        /** For save: what the person typed, by role. */
        val typed: Map<String, String>,
        val caller: WeakReference<VaultAutofillActivity>?,
    )

    @Volatile var pending: Request? = null
        private set
    @Volatile var current: Request? = null
        private set
    /** Tells the running app about a request; false when no app is running to hear it. */
    var onOffer: (() -> Boolean)? = null

    /** Queue the request and tell the app. False when the app has to be opened to answer. */
    fun offer(request: Request): Boolean {
        // A newer request replaces an unanswered one: that caller is answered with nothing.
        current?.caller?.get()?.finishWith(null)
        pending?.caller?.get()?.finishWith(null)
        pending = request.copy(id = UUID.randomUUID().toString())
        return onOffer?.invoke() == true
    }

    fun take(): Request? {
        val request = pending ?: return null
        pending = null
        current = request
        return request
    }

    /** Hand the login or card, by role, to the caller (null leaves its fields as they were). False when it is gone. */
    fun finish(id: String, values: Map<String, String>?): Boolean {
        val request = current?.takeIf { it.id == id } ?: return false
        current = null
        val caller = request.caller?.get() ?: return false
        caller.runOnUiThread { caller.finishWith(values) }
        return true
    }

    /** The app needs the person (to unlock or choose): bring it to the front. */
    fun openApp(id: String) {
        val caller = current?.takeIf { it.id == id }?.caller?.get() ?: return
        caller.runOnUiThread { caller.openApp() }
    }

    fun release(activity: VaultAutofillActivity) {
        if (current?.caller?.get() === activity) current = null
        if (pending?.caller?.get() === activity) pending = null
    }
}
