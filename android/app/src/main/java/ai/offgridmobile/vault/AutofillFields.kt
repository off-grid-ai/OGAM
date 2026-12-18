package ai.offgridmobile.vault

import android.text.InputType

/** What a field on another app's screen says about itself, read from Android's view structure. */
data class FieldInfo(
    val autofillHints: List<String> = emptyList(),
    val inputType: Int = 0,
    val idEntry: String? = null,
    val hint: String? = null,
    /** HTML `<input>` attributes from a browser: type, name, id, autocomplete. */
    val html: Map<String, String> = emptyMap(),
    val isText: Boolean = true,
)

/** The login fields on a screen: where the username and the password go. */
data class LoginFields<Id>(val username: Id?, val password: Id?) {
    val isEmpty: Boolean get() = username == null && password == null
}

object AutofillFields {
    enum class Kind { USERNAME, PASSWORD }

    private val CODE_HINTS = setOf("one-time-code", "smsotpcode", "emailotpcode", "2faappotpcode")
    private val CODE_WORDS = Regex("\\b(otp|totp|2fa|mfa|one ?time ?(code|password)|verification ?code|auth\\w* ?code)\\b")

    private val PASSWORD_HINTS = setOf("password", "newpassword", "current-password", "new-password")
    private val USERNAME_HINTS = setOf("username", "newusername", "emailaddress", "email", "phone", "phonenumber")
    private val USERNAME_WORDS = listOf("user", "login", "email", "e-mail", "account", "phone", "mobile")
    /** Words in a field's id or hint that name a password. "pass" counts only on its own (not passport). */
    private val PASSWORD_WORDS = listOf("password", "passwd", "passcode", "passphrase", "pwd")
    private val WORD_BREAK = Regex("[^a-z0-9]+")

    /** A field's kind from what it declares first (hints, HTML, input type), then its id and hint text. */
    fun classify(field: FieldInfo): Kind? {
        if (!field.isText) return null
        for (hint in field.autofillHints.map { it.lowercase() }) {
            if (hint in PASSWORD_HINTS) return Kind.PASSWORD
            if (hint in USERNAME_HINTS) return Kind.USERNAME
        }
        val htmlType = field.html["type"]?.lowercase()
        val autocomplete = field.html["autocomplete"]?.lowercase()?.split(' ')?.lastOrNull()
        if (htmlType == "password" || autocomplete in PASSWORD_HINTS) return Kind.PASSWORD
        if (htmlType == "email" || autocomplete in USERNAME_HINTS) return Kind.USERNAME
        if (htmlType != null && htmlType !in setOf("text", "tel")) return null
        val kindClass = field.inputType and InputType.TYPE_MASK_CLASS
        val variation = field.inputType and InputType.TYPE_MASK_VARIATION
        if (kindClass == InputType.TYPE_CLASS_TEXT) {
            when (variation) {
                InputType.TYPE_TEXT_VARIATION_PASSWORD,
                InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
                InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD -> return Kind.PASSWORD
                InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
                InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS -> return Kind.USERNAME
            }
        }
        if (kindClass == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD) {
            return Kind.PASSWORD
        }
        val words = listOfNotNull(field.idEntry, field.hint, field.html["name"], field.html["id"])
            .joinToString(" ").lowercase()
        if (PASSWORD_WORDS.any { words.contains(it) } || "pass" in words.split(WORD_BREAK)) return Kind.PASSWORD
        if (USERNAME_WORDS.any { words.contains(it) }) return Kind.USERNAME
        return null
    }

    /** The box for an authenticator code. Null when there are several: one box per digit is not filled. */
    fun <Id> pickCode(fields: List<Pair<Id, FieldInfo>>): Id? =
        fields.filter { (_, info) -> info.isText && isCode(info) }.singleOrNull()?.first

    private fun isCode(field: FieldInfo): Boolean {
        val declared = field.autofillHints.map { it.lowercase() } +
            listOfNotNull(field.html["autocomplete"]?.lowercase()?.split(' ')?.lastOrNull())
        if (declared.any { it in CODE_HINTS || it.startsWith("smsotpcode") }) return true
        if (classify(field) != null) return false
        return listOfNotNull(field.idEntry, field.hint, field.html["name"], field.html["id"]).any {
            CODE_WORDS.containsMatchIn(it.replace(Regex("([a-z])([A-Z])"), "$1 $2").lowercase().replace(WORD_BREAK, " "))
        }
    }

    /**
     * The username and password fields among a screen's text fields, in screen order. The password is
     * the first password field. The username is a declared one, else the text field just before the
     * password (most login forms put it there). A screen with neither is not a login.
     */
    fun <Id> pick(fields: List<Pair<Id, FieldInfo>>): LoginFields<Id> {
        val kinds = fields.map { (id, info) -> Triple(id, info, classify(info)) }
        val passwordAt = kinds.indexOfFirst { it.third == Kind.PASSWORD }
        val password = kinds.getOrNull(passwordAt)?.first
        val username = kinds.firstOrNull { it.third == Kind.USERNAME }?.first
            ?: if (passwordAt > 0) {
                kinds.subList(0, passwordAt).lastOrNull { it.second.isText && it.third == null }?.first
            } else {
                null
            }
        return LoginFields(username, password)
    }
}
