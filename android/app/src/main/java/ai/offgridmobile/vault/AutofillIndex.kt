package ai.offgridmobile.vault

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/** A login as the autofill service may know it before the vault opens: who and where, no secret. */
data class AutofillLogin(
    val id: String,
    val title: String,
    val username: String,
    val urls: List<String>,
    /** It has a one-time code, so a screen asking only for one can offer it. */
    val hasCode: Boolean = false,
) {
    /** What a suggestion shows: the username, or the title when there is none. */
    val displayUser: String get() = username.ifEmpty { title }
}

/** A card as the autofill service may know it before the vault opens: its name and last digits only. */
data class AutofillCard(val id: String, val title: String, val digits: String)

/**
 * What the app hands Android's autofill (src/services/vaultAutofill.ts): the logins' names and sites, the cards' names,
 * and whether Vault autofill may run (Pro). App-private storage; never a password or a card number.
 */
class AutofillIndex(private val prefs: SharedPreferences) {
    constructor(context: Context) : this(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE))

    var enabled: Boolean
        get() = prefs.getBoolean(ENABLED, false)
        set(value) {
            prefs.edit().putBoolean(ENABLED, value).apply { if (!value) remove(LOGINS).remove(CARDS) }.apply()
        }

    fun replace(logins: List<AutofillLogin>) {
        prefs.edit().putString(LOGINS, encode(logins)).apply()
    }

    fun replaceCards(cards: List<AutofillCard>) {
        prefs.edit().putString(CARDS, encodeCards(cards)).apply()
    }

    fun cards(): List<AutofillCard> = decodeCards(prefs.getString(CARDS, null)).sortedBy { it.title.lowercase() }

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
        private const val CARDS = "cards"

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
                hasCode = item["hasCode"] == true,
            )
        }

        /** Only id, title and the last four digits are kept, whatever the object holds. */
        fun cardsFromBridge(items: List<Map<String, Any?>>): List<AutofillCard> = items.mapNotNull { item ->
            val id = (item["id"] as? String)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            AutofillCard(
                id = id,
                title = item["title"] as? String ?: "",
                digits = (item["digits"] as? String).orEmpty().filter { it.isDigit() }.takeLast(4),
            )
        }

        internal fun encodeCards(cards: List<AutofillCard>): String = JSONArray().apply {
            for (card in cards) {
                put(JSONObject().put("id", card.id).put("title", card.title).put("digits", card.digits))
            }
        }.toString()

        internal fun decodeCards(text: String?): List<AutofillCard> {
            if (text.isNullOrEmpty()) return emptyList()
            return try {
                val array = JSONArray(text)
                (0 until array.length()).map { i ->
                    val o = array.getJSONObject(i)
                    AutofillCard(o.getString("id"), o.optString("title"), o.optString("digits"))
                }
            } catch (_: Exception) {
                emptyList()
            }
        }

        internal fun encode(logins: List<AutofillLogin>): String = JSONArray().apply {
            for (login in logins) {
                put(
                    JSONObject()
                        .put("id", login.id)
                        .put("title", login.title)
                        .put("username", login.username)
                        .put("urls", JSONArray(login.urls))
                        .put("hasCode", login.hasCode),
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
                        hasCode = o.optBoolean("hasCode"),
                    )
                }
            } catch (_: Exception) {
                emptyList()
            }
        }
    }
}
