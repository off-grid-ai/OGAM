package ai.offgridmobile.vault

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/** A login as the autofill service may know it before the vault opens: who and where, no secret. */
data class AutofillLogin(val id: String, val title: String, val username: String, val urls: List<String>) {
    /** What a suggestion shows: the username, or the title when there is none. */
    val displayUser: String get() = username.ifEmpty { title }
}

/**
 * What the app hands Android's autofill (src/services/vaultAutofill.ts): the logins' names and sites,
 * and whether Vault autofill may run (Pro). App-private storage; never a password.
 */
class AutofillIndex(private val prefs: SharedPreferences) {
    constructor(context: Context) : this(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE))

    var enabled: Boolean
        get() = prefs.getBoolean(ENABLED, false)
        set(value) {
            prefs.edit().putBoolean(ENABLED, value).apply { if (!value) remove(LOGINS) }.apply()
        }

    fun replace(logins: List<AutofillLogin>) {
        prefs.edit().putString(LOGINS, encode(logins)).apply()
    }

    fun logins(): List<AutofillLogin> = decode(prefs.getString(LOGINS, null))

    /**
     * The logins for a request, best first: exact site matches, then related ones, then (an app with
     * no web domain) logins saved from that app, then logins whose site its package names. Ties keep the title order.
     */
    fun matching(webDomain: String?, packageName: String?): List<AutofillLogin> =
        rank(logins(), webDomain, packageName)

    companion object {
        private const val PREFS = "offgrid_vault_autofill"
        private const val ENABLED = "enabled"
        private const val LOGINS = "logins"

        fun rank(logins: List<AutofillLogin>, webDomain: String?, packageName: String?): List<AutofillLogin> {
            val sorted = logins.sortedBy { it.title.lowercase() }
            if (!webDomain.isNullOrBlank()) {
                return sorted
                    .mapNotNull { login -> SiteMatch.best(login.urls, listOf(webDomain))?.let { login to it } }
                    .sortedByDescending { it.second }
                    .map { it.first }
            }
            if (packageName.isNullOrBlank()) return emptyList()
            return sorted
                .mapNotNull { login -> SiteMatch.bestForApp(login.urls, packageName)?.let { login to it } }
                .sortedByDescending { it.second }
                .map { it.first }
        }

        /** Only id, title, username and urls are read: anything else in the object is dropped. */
        fun fromBridge(items: List<Map<String, Any?>>): List<AutofillLogin> = items.mapNotNull { item ->
            val id = (item["id"] as? String)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            AutofillLogin(
                id = id,
                title = item["title"] as? String ?: "",
                username = item["username"] as? String ?: "",
                urls = (item["urls"] as? List<*>)?.filterIsInstance<String>() ?: emptyList(),
            )
        }

        internal fun encode(logins: List<AutofillLogin>): String = JSONArray().apply {
            for (login in logins) {
                put(
                    JSONObject()
                        .put("id", login.id)
                        .put("title", login.title)
                        .put("username", login.username)
                        .put("urls", JSONArray(login.urls)),
                )
            }
        }.toString()

        internal fun decode(text: String?): List<AutofillLogin> {
            if (text.isNullOrEmpty()) return emptyList()
            return try {
                val array = JSONArray(text)
                (0 until array.length()).map { i ->
                    val o = array.getJSONObject(i)
                    val urls = o.optJSONArray("urls")
                    AutofillLogin(
                        id = o.getString("id"),
                        title = o.optString("title"),
                        username = o.optString("username"),
                        urls = if (urls == null) emptyList() else (0 until urls.length()).map { urls.getString(it) },
                    )
                }
            } catch (_: Exception) {
                emptyList()
            }
        }
    }
}
