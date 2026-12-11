package ai.offgridmobile.vault

import ai.offgridmobile.R
import android.content.Context
import android.os.Build
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveInfo
import android.service.autofill.SaveRequest
import android.widget.RemoteViews
import androidx.annotation.RequiresApi

/**
 * Off Grid AI as Android's autofill service (Settings → Passwords & accounts → Autofill service).
 *
 * On a login screen it offers the Vault's logins for that site or app, by username, from the list the
 * app keeps without secrets (AutofillIndex). Tapping one opens the app to unlock the vault, and the
 * login fills. "Off Grid Vault" offers every login. After the person signs in with something new,
 * Android offers to save it in the Vault. Nothing is offered while Pro is off.
 */
@RequiresApi(Build.VERSION_CODES.O)
class VaultAutofillService : AutofillService() {

    override fun onFillRequest(request: FillRequest, cancellationSignal: CancellationSignal, callback: FillCallback) {
        val index = AutofillIndex(this)
        val structure = request.fillContexts.lastOrNull()?.structure
        if (!index.enabled || structure == null) {
            callback.onSuccess(null)
            return
        }
        val screen = AutofillScreen.read(structure)
        val ids = listOfNotNull(screen.fields.username, screen.fields.password)
        // Not a login screen, or one of this app's own (the Vault fills its own forms).
        if (screen.fields.isEmpty || screen.packageName == packageName) {
            callback.onSuccess(null)
            return
        }
        val matches = index.matching(screen.webDomain, screen.packageName)
        val matchIds = matches.map { it.id }
        val response = FillResponse.Builder()
        for (login in matches.take(MAX_SUGGESTIONS)) {
            val sender = VaultAutofillActivity.sender(this, VaultAutofillRequests.Mode.FILL, screen, matchIds, login.id)
            response.addDataset(locked(ids, presentation(this, login.displayUser, login.title), sender))
        }
        val pick = VaultAutofillActivity.sender(this, VaultAutofillRequests.Mode.PICK, screen, matchIds)
        response.addDataset(locked(ids, presentation(this, getString(R.string.vault_autofill_open), null), pick))
        screen.fields.password?.let { password ->
            val type = SaveInfo.SAVE_DATA_TYPE_PASSWORD or
                (if (screen.fields.username != null) SaveInfo.SAVE_DATA_TYPE_USERNAME else 0)
            response.setSaveInfo(SaveInfo.Builder(type, arrayOf(password)).apply {
                screen.fields.username?.let { setOptionalIds(arrayOf(it)) }
            }.build())
        }
        callback.onSuccess(response.build())
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure
        if (!AutofillIndex(this).enabled || structure == null) {
            callback.onSuccess()
            return
        }
        val screen = AutofillScreen.read(structure)
        if (screen.typedPassword().isEmpty()) {
            callback.onSuccess()
            return
        }
        val matchIds = AutofillIndex(this).matching(screen.webDomain, screen.packageName).map { it.id }
        val sender = VaultAutofillActivity.sender(this, VaultAutofillRequests.Mode.SAVE, screen, matchIds)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            callback.onSuccess(sender)
        } else {
            // Android 8 cannot open a screen from here: nothing is saved, and it says so.
            callback.onFailure(getString(R.string.vault_autofill_save_unsupported))
        }
    }

    /** A suggestion that needs the vault opened first: no value until the person unlocks it. */
    private fun locked(ids: List<android.view.autofill.AutofillId>, view: RemoteViews, sender: android.content.IntentSender): Dataset {
        @Suppress("DEPRECATION")
        return Dataset.Builder(view).apply {
            for (id in ids) setValue(id, null)
            setAuthentication(sender)
        }.build()
    }

    companion object {
        private const val MAX_SUGGESTIONS = 5

        fun presentation(context: Context, title: String, subtitle: String?): RemoteViews =
            RemoteViews(context.packageName, R.layout.vault_autofill_item).apply {
                setTextViewText(R.id.vault_autofill_title, title)
                if (subtitle.isNullOrEmpty() || subtitle == title) {
                    setViewVisibility(R.id.vault_autofill_subtitle, android.view.View.GONE)
                } else {
                    setTextViewText(R.id.vault_autofill_subtitle, subtitle)
                }
            }
    }
}
