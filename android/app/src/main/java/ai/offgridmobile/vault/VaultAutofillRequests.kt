package ai.offgridmobile.vault

import java.lang.ref.WeakReference
import java.util.UUID

/**
 * The one AutoFill request waiting for the app, and its caller (the invisible screen over the other
 * app, which gives the login back). Same shape as Scribe's Improve requests.
 */
object VaultAutofillRequests {
    enum class Mode(val wire: String) { FILL("fill"), PICK("pick"), SAVE("save") }

    data class Request(
        val id: String,
        val mode: Mode,
        val recordId: String?,
        val site: String?,
        val app: String?,
        val appName: String?,
        val matchIds: List<String>,
        val username: String?,
        val password: String?,
        val caller: WeakReference<VaultAutofillActivity>?,
    )

    @Volatile var pending: Request? = null
        private set
    @Volatile var current: Request? = null
        private set
    var onOffer: (() -> Unit)? = null

    fun offer(request: Request) {
        // A newer request replaces an unanswered one: that caller is answered with nothing.
        current?.caller?.get()?.finishWith(null)
        pending?.caller?.get()?.finishWith(null)
        pending = request.copy(id = UUID.randomUUID().toString())
        onOffer?.invoke()
    }

    fun take(): Request? {
        val request = pending ?: return null
        pending = null
        current = request
        return request
    }

    /** Hand the login to the caller (null leaves its fields as they were). False when it is gone. */
    fun finish(id: String, credential: Credential?): Boolean {
        val request = current?.takeIf { it.id == id } ?: return false
        current = null
        val caller = request.caller?.get() ?: return false
        caller.runOnUiThread { caller.finishWith(credential) }
        return true
    }

    fun release(activity: VaultAutofillActivity) {
        if (current?.caller?.get() === activity) current = null
        if (pending?.caller?.get() === activity) pending = null
    }

    data class Credential(val username: String, val password: String)
}
