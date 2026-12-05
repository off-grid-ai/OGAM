package ai.offgridmobile.vault

import android.app.assist.AssistStructure
import android.os.Build
import android.view.View
import android.view.autofill.AutofillId
import androidx.annotation.RequiresApi

/**
 * What Android's view structure says about the screen asking for autofill: its app, the site when a
 * browser shows one, its login fields and, when saving, what was typed in them. Reading only:
 * deciding which field is which is AutofillFields' job.
 */
@RequiresApi(Build.VERSION_CODES.O)
data class AutofillScreen(
    val packageName: String,
    val webDomain: String?,
    val fields: LoginFields<AutofillId>,
    val typed: Map<AutofillId, String>,
) {
    /** The website a login saved from this screen keeps: the site, else the app. */
    val savedUrl: String get() = webDomain?.let { "https://$it" } ?: SiteMatch.appUrl(packageName)

    fun typedUsername(): String = fields.username?.let { typed[it] }.orEmpty()
    fun typedPassword(): String = fields.password?.let { typed[it] }.orEmpty()

    companion object {
        fun read(structure: AssistStructure): AutofillScreen {
            val found = mutableListOf<Pair<AutofillId, FieldInfo>>()
            val typed = mutableMapOf<AutofillId, String>()
            var webDomain: String? = null
            fun visit(node: AssistStructure.ViewNode) {
                node.webDomain?.takeIf { it.isNotBlank() && webDomain == null }?.let { webDomain = it }
                val id = node.autofillId
                if (id != null && node.autofillType == View.AUTOFILL_TYPE_TEXT && node.visibility == View.VISIBLE) {
                    val html = node.htmlInfo
                        ?.takeIf { it.tag.equals("input", ignoreCase = true) }
                        ?.attributes
                        ?.associate { it.first.lowercase() to it.second }
                        .orEmpty()
                    found += id to FieldInfo(
                        autofillHints = node.autofillHints?.toList().orEmpty(),
                        inputType = node.inputType,
                        idEntry = node.idEntry,
                        hint = node.hint,
                        html = html,
                    )
                    node.autofillValue?.takeIf { it.isText }?.textValue?.toString()?.let { typed[id] = it }
                }
                for (i in 0 until node.childCount) visit(node.getChildAt(i))
            }
            for (i in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(i).rootViewNode)
            return AutofillScreen(
                packageName = structure.activityComponent.packageName,
                webDomain = webDomain,
                fields = AutofillFields.pick(found),
                typed = typed,
            )
        }
    }
}
