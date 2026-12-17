package ai.offgridmobile.vault

import ai.offgridmobile.R
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.app.PendingIntent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.service.autofill.Dataset
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import androidx.annotation.RequiresApi
import java.lang.ref.WeakReference

/**
 * The invisible screen Android opens over another app when a Vault suggestion is tapped (or a login
 * is offered for saving). It hands the request to the app and stays until the app answers: the login
 * then fills the other app's fields, and this closes. With the vault already open the app answers a
 * tapped suggestion without being shown; otherwise it comes to the front to unlock or choose. Coming
 * back without an answer leaves the fields as they were. Same pattern as Scribe's ImproveTextActivity.
 */
@RequiresApi(Build.VERSION_CODES.O)
class VaultAutofillActivity : Activity() {
    /** The app was brought to the front for this request. */
    @Volatile var opened = false
        private set
    private var boxes: Map<String, AutofillBox> = emptyMap()
    private var kind = AutofillKind.LOGIN
    private var mode = VaultAutofillRequests.Mode.PICK

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val extras = intent?.extras
        val parsed = VaultAutofillRequests.Mode.entries.firstOrNull { it.wire == extras?.getString(EXTRA_MODE) }
        if (extras == null || parsed == null || savedInstanceState != null) {
            // Recreated after the process died: the request it carried is gone.
            finishWith(null)
            return
        }
        mode = parsed
        kind = AutofillKind.entries.firstOrNull { it.wire == extras.getString(EXTRA_KIND) } ?: AutofillKind.LOGIN
        boxes = extras.getBundle(EXTRA_BOXES)?.let { readBoxes(it) }.orEmpty()
        val app = extras.getString(EXTRA_APP)
        val heard = VaultAutofillRequests.offer(
            VaultAutofillRequests.Request(
                id = "",
                mode = mode,
                kind = kind,
                recordId = extras.getString(EXTRA_RECORD_ID),
                site = extras.getString(EXTRA_SITE),
                app = app,
                appName = app?.let { appLabel(this, it) },
                matchIds = extras.getStringArrayList(EXTRA_MATCH_IDS).orEmpty(),
                typed = extras.getBundle(EXTRA_TYPED)?.let { typed ->
                    typed.keySet().associateWith { typed.getString(it).orEmpty() }
                }.orEmpty(),
                caller = WeakReference(this),
            ),
        )
        // A tapped suggestion may be answered without showing the app. No answer soon: show it.
        if (heard && mode == VaultAutofillRequests.Mode.FILL) {
            window.decorView.postDelayed({ openApp() }, QUIET_ANSWER_MS)
        } else {
            openApp()
        }
    }

    /** Bring the app to the front, once, for the person to unlock or choose. */
    fun openApp() {
        if (opened || isFinishing) return
        opened = true
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    override fun onRestart() {
        super.onRestart()
        // The person came back to the other app without choosing: nothing fills.
        if (opened) finishWith(null)
    }

    override fun onDestroy() {
        VaultAutofillRequests.release(this)
        super.onDestroy()
    }

    fun finishWith(values: Map<String, String>?) {
        if (isFinishing) return
        val dataset = values?.takeIf { mode != VaultAutofillRequests.Mode.SAVE }?.let { filled(it) }
        if (dataset == null) {
            setResult(RESULT_CANCELED)
        } else {
            setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset))
        }
        finish()
    }

    /** The login or card as Android fills it: each value into the box that asked for it. */
    private fun filled(values: Map<String, String>): Dataset? {
        val fills = boxes.mapNotNull { (role, box) -> valueFor(role, box, values)?.let { box.id to it } }
        if (fills.isEmpty()) return null
        val presentation = VaultAutofillService.presentation(this, getString(R.string.vault_autofill_open), null)
        @Suppress("DEPRECATION")
        return Dataset.Builder(presentation).apply { for ((id, value) in fills) setValue(id, value) }.build()
    }

    private fun valueFor(role: String, box: AutofillBox, values: Map<String, String>): AutofillValue? {
        if (kind != AutofillKind.CARD) return values[role]?.let { AutofillValue.forText(it) }
        val card = CardRole.entries.firstOrNull { it.wire == role } ?: return null
        return when (val value = AutofillCards.valueFor(card, values, box.shape)) {
            is FillValue.Text -> AutofillValue.forText(value.text)
            is FillValue.Choice -> AutofillValue.forList(value.index)
            null -> null
        }
    }

    companion object {
        /** How long the app has to answer before it is shown. */
        private const val QUIET_ANSWER_MS = 1200L
        private const val EXTRA_MODE = "vaultAutofill.mode"
        private const val EXTRA_RECORD_ID = "vaultAutofill.recordId"
        private const val EXTRA_SITE = "vaultAutofill.site"
        private const val EXTRA_APP = "vaultAutofill.app"
        private const val EXTRA_MATCH_IDS = "vaultAutofill.matchIds"
        private const val EXTRA_KIND = "vaultAutofill.kind"
        private const val EXTRA_BOXES = "vaultAutofill.boxes"
        private const val EXTRA_TYPED = "vaultAutofill.typed"
        private const val BOX_ID = "id"
        private const val BOX_OPTIONS = "options"
        private const val BOX_MAX = "max"
        private const val BOX_EXAMPLE = "example"
        private var nextRequestCode = 0

        /**
         * What Android starts when a suggestion is tapped (fill or pick) or a login is saved. Mutable:
         * Android adds the screen's structure to it.
         */
        fun sender(
            context: Context,
            mode: VaultAutofillRequests.Mode,
            screen: AutofillScreen,
            matchIds: List<String>,
            recordId: String? = null,
        ): IntentSender {
            val intent = Intent(context, VaultAutofillActivity::class.java)
                .putExtra(EXTRA_MODE, mode.wire)
                .putExtra(EXTRA_RECORD_ID, recordId)
                .putExtra(EXTRA_SITE, screen.webDomain)
                .putExtra(EXTRA_APP, screen.packageName)
                .putStringArrayListExtra(EXTRA_MATCH_IDS, ArrayList(matchIds))
                .putExtra(EXTRA_KIND, screen.kind?.wire)
                .putExtra(EXTRA_BOXES, writeBoxes(screen.boxes))
            if (mode == VaultAutofillRequests.Mode.SAVE) {
                intent.putExtra(EXTRA_TYPED, Bundle().apply { screen.typed.forEach { (role, text) -> putString(role, text) } })
            }
            val flags = PendingIntent.FLAG_CANCEL_CURRENT or
                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
            return PendingIntent.getActivity(context, nextRequestCode++, intent, flags).intentSender
        }

        private fun writeBoxes(boxes: Map<String, AutofillBox>): Bundle = Bundle().apply {
            for ((role, box) in boxes) {
                putBundle(
                    role,
                    Bundle().apply {
                        putParcelable(BOX_ID, box.id)
                        putStringArrayList(BOX_OPTIONS, ArrayList(box.shape.options))
                        putInt(BOX_MAX, box.shape.maxLength)
                        putString(BOX_EXAMPLE, box.shape.example)
                    },
                )
            }
        }

        private fun readBoxes(bundle: Bundle): Map<String, AutofillBox> = bundle.keySet().mapNotNull { role ->
            val box = bundle.getBundle(role) ?: return@mapNotNull null
            @Suppress("DEPRECATION")
            val id = box.getParcelable<AutofillId>(BOX_ID) ?: return@mapNotNull null
            val shape = FieldShape(
                options = box.getStringArrayList(BOX_OPTIONS).orEmpty(),
                maxLength = box.getInt(BOX_MAX),
                example = box.getString(BOX_EXAMPLE).orEmpty(),
            )
            role to AutofillBox(id, shape)
        }.toMap()

        fun appLabel(context: Context, packageName: String): String? = try {
            val info = context.packageManager.getApplicationInfo(packageName, 0)
            context.packageManager.getApplicationLabel(info).toString()
        } catch (_: PackageManager.NameNotFoundException) {
            null
        }
    }
}
