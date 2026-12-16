package ai.offgridmobile.vault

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
 * is offered for saving). It hands the request to the app, which unlocks the vault, and stays until
 * the app answers: the login then fills the other app's fields, and this closes. Coming back without
 * an answer leaves the fields as they were. Same pattern as Scribe's ImproveTextActivity.
 */
@RequiresApi(Build.VERSION_CODES.O)
class VaultAutofillActivity : Activity() {
    private var opened = false
    private var usernameId: AutofillId? = null
    private var passwordId: AutofillId? = null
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
        @Suppress("DEPRECATION")
        usernameId = extras.getParcelable(EXTRA_USERNAME_ID)
        @Suppress("DEPRECATION")
        passwordId = extras.getParcelable(EXTRA_PASSWORD_ID)
        val app = extras.getString(EXTRA_APP)
        VaultAutofillRequests.offer(
            VaultAutofillRequests.Request(
                id = "",
                mode = mode,
                recordId = extras.getString(EXTRA_RECORD_ID),
                site = extras.getString(EXTRA_SITE),
                app = app,
                appName = app?.let { appLabel(this, it) },
                matchIds = extras.getStringArrayList(EXTRA_MATCH_IDS).orEmpty(),
                username = extras.getString(EXTRA_TYPED_USERNAME),
                password = extras.getString(EXTRA_TYPED_PASSWORD),
                caller = WeakReference(this),
            ),
        )
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        opened = true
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

    fun finishWith(credential: VaultAutofillRequests.Credential?) {
        if (isFinishing) return
        val dataset = credential?.takeIf { mode != VaultAutofillRequests.Mode.SAVE }?.let { filled(it) }
        if (dataset == null) {
            setResult(RESULT_CANCELED)
        } else {
            setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset))
        }
        finish()
    }

    /** The login as Android fills it: the username and password into the fields that asked. */
    private fun filled(credential: VaultAutofillRequests.Credential): Dataset? {
        if (usernameId == null && passwordId == null) return null
        val presentation = VaultAutofillService.presentation(this, credential.username, null)
        @Suppress("DEPRECATION")
        return Dataset.Builder(presentation).apply {
            usernameId?.let { setValue(it, AutofillValue.forText(credential.username)) }
            passwordId?.let { setValue(it, AutofillValue.forText(credential.password)) }
        }.build()
    }

    companion object {
        private const val EXTRA_MODE = "vaultAutofill.mode"
        private const val EXTRA_RECORD_ID = "vaultAutofill.recordId"
        private const val EXTRA_SITE = "vaultAutofill.site"
        private const val EXTRA_APP = "vaultAutofill.app"
        private const val EXTRA_MATCH_IDS = "vaultAutofill.matchIds"
        private const val EXTRA_USERNAME_ID = "vaultAutofill.usernameId"
        private const val EXTRA_PASSWORD_ID = "vaultAutofill.passwordId"
        private const val EXTRA_TYPED_USERNAME = "vaultAutofill.typedUsername"
        private const val EXTRA_TYPED_PASSWORD = "vaultAutofill.typedPassword"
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
                .putExtra(EXTRA_USERNAME_ID, screen.fields.username)
                .putExtra(EXTRA_PASSWORD_ID, screen.fields.password)
            if (mode == VaultAutofillRequests.Mode.SAVE) {
                intent.putExtra(EXTRA_TYPED_USERNAME, screen.typedUsername())
                    .putExtra(EXTRA_TYPED_PASSWORD, screen.typedPassword())
            }
            val flags = PendingIntent.FLAG_CANCEL_CURRENT or
                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
            return PendingIntent.getActivity(context, nextRequestCode++, intent, flags).intentSender
        }

        fun appLabel(context: Context, packageName: String): String? = try {
            val info = context.packageManager.getApplicationInfo(packageName, 0)
            context.packageManager.getApplicationLabel(info).toString()
        } catch (_: PackageManager.NameNotFoundException) {
            null
        }
    }
}
