package ai.offgridmobile.vault

import android.app.assist.AssistStructure
import android.app.assist.AssistStructure.ViewNode
import android.os.Build
import android.view.View
import android.view.autofill.AutofillId
import androidx.annotation.RequiresApi

/** What the screen asking for autofill wants: a login (with its one-time code), or a payment card. */
enum class AutofillKind(val wire: String) { LOGIN("login"), CARD("card"), CODE("code") }

/** One box to fill: where it is and what it accepts. */
@RequiresApi(Build.VERSION_CODES.O)
data class AutofillBox(val id: AutofillId, val shape: FieldShape = FieldShape())

/**
 * What Android's view structure says about the screen asking for autofill: its app, the site when a
 * browser shows one, the boxes to fill by role and, when saving, what was typed in them. Reading only:
 * deciding which field is which is AutofillFields' and AutofillCards' job.
 */
@RequiresApi(Build.VERSION_CODES.O)
data class AutofillScreen(
    val packageName: String,
    val webDomain: String?,
    val kind: AutofillKind?,
    /** By role: username, password and code for a login; AutofillCards' roles for a card. */
    val boxes: Map<String, AutofillBox>,
    /** What is in each box now, by role. */
    val typed: Map<String, String>,
) {
    val ids: List<AutofillId> get() = boxes.values.map { it.id }

    companion object {
        const val USERNAME = "username"
        const val PASSWORD = "password"
        const val CODE = "code"

        private class Found {
            val fields = mutableListOf<Pair<AutofillId, FieldInfo>>()
            val shapes = mutableMapOf<AutofillId, FieldShape>()
            val typed = mutableMapOf<AutofillId, String>()
            var webDomain: String? = null
            var webScheme: String? = null
        }

        fun read(structure: AssistStructure): AutofillScreen {
            val found = Found()
            for (i in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(i).rootViewNode, found)
            val (kind, ids) = choose(found)
            return AutofillScreen(
                packageName = structure.activityComponent.packageName,
                webDomain = found.webDomain,
                kind = kind,
                boxes = ids.mapValues { (_, id) -> AutofillBox(id, found.shapes[id] ?: FieldShape()) },
                typed = ids.mapNotNull { (role, id) -> found.typed[id]?.let { role to readable(role, it) } }.toMap(),
            )
        }

        /** A month chosen by name ("March") as its number, which is how a card keeps it. */
        private fun readable(role: String, text: String): String =
            if (role == CardRole.MONTH.wire) AutofillCards.monthOf(text)?.toString() ?: text else text

        private fun choose(found: Found): Pair<AutofillKind?, Map<String, AutofillId>> {
            // A card never goes to a page without https (a page on this phone itself is fine).
            val secure = found.webScheme != "http" || found.webDomain in setOf("localhost", "127.0.0.1")
            val card = if (secure) AutofillCards.pick(found.fields) else emptyMap()
            if (card.isNotEmpty()) return AutofillKind.CARD to card.mapKeys { it.key.wire }
            val login = AutofillFields.pick(found.fields.filter { it.second.isText })
            val code = AutofillFields.pickCode(found.fields)?.takeIf { it != login.username && it != login.password }
            val ids = buildMap {
                login.username?.let { put(USERNAME, it) }
                login.password?.let { put(PASSWORD, it) }
                code?.let { put(CODE, it) }
            }
            val kind = when {
                !login.isEmpty -> AutofillKind.LOGIN
                code != null -> AutofillKind.CODE
                else -> null
            }
            return kind to ids
        }

        private fun visit(node: ViewNode, found: Found) {
            node.webDomain?.takeIf { it.isNotBlank() && found.webDomain == null }?.let {
                found.webDomain = it
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) found.webScheme = node.webScheme
            }
            val id = node.autofillId
            val isList = node.autofillType == View.AUTOFILL_TYPE_LIST
            if (id != null && node.visibility == View.VISIBLE && (isList || node.autofillType == View.AUTOFILL_TYPE_TEXT)) {
                readField(id, node, isList, found)
            }
            for (i in 0 until node.childCount) visit(node.getChildAt(i), found)
        }

        private fun readField(id: AutofillId, node: ViewNode, isList: Boolean, found: Found) {
            val html = node.htmlInfo
                ?.takeIf { it.tag.equals("input", ignoreCase = true) || it.tag.equals("select", ignoreCase = true) }
                ?.attributes
                ?.associate { it.first.lowercase() to it.second.orEmpty() }
                .orEmpty()
            found.fields += id to FieldInfo(
                autofillHints = node.autofillHints?.toList().orEmpty(),
                inputType = node.inputType,
                idEntry = node.idEntry,
                hint = node.hint,
                html = html,
                isText = !isList,
            )
            val options = if (isList) node.autofillOptions?.map { it?.toString().orEmpty() }.orEmpty() else emptyList()
            val max = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) node.maxTextLength else 0
            found.shapes[id] = FieldShape(
                options = options,
                maxLength = html["maxlength"]?.toIntOrNull() ?: max.coerceAtLeast(0),
                example = if (html["type"] == "month") "month" else html["placeholder"] ?: node.hint.orEmpty(),
            )
            val value = node.autofillValue ?: return
            when {
                value.isText -> found.typed[id] = value.textValue.toString()
                value.isList -> options.getOrNull(value.listValue)?.let { found.typed[id] = it }
            }
        }
    }
}
