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
 * login fills. "Off Grid Vault" offers every login. A payment form gets the saved cards, by name and
 * last digits, and a box for a one-time code the logins that have one. After the person signs in or
 * pays with something new, Android offers to save it in the Vault. Nothing is offered while Pro is off.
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
        val ids = screen.ids
        // Nothing here to fill, or one of this app's own screens (the Vault fills its own forms).
        if (screen.kind == null || screen.packageName == packageName) {
            callback.onSuccess(null)
            return
        }
        val offers = offers(index, screen)
        val matchIds = offers.map { it.id }
        val response = FillResponse.Builder()
        for (offer in offers.take(MAX_SUGGESTIONS)) {
            val sender = VaultAutofillActivity.sender(this, VaultAutofillRequests.Mode.FILL, screen, matchIds, offer.id)
            response.addDataset(locked(ids, presentation(this, offer.title, offer.subtitle), sender))
        }
        val pick = VaultAutofillActivity.sender(this, VaultAutofillRequests.Mode.PICK, screen, matchIds)
        response.addDataset(locked(ids, presentation(this, getString(R.string.vault_autofill_open), null), pick))
        saveInfo(screen, request.flags)?.let { response.setSaveInfo(it) }
        callback.onSuccess(response.build())
    }

    private data class Offer(val id: String, val title: String, val subtitle: String?)

    /** What fits this screen, best first: cards fit any payment form, logins only their own site or app. */
    private fun offers(index: AutofillIndex, screen: AutofillScreen): List<Offer> {
        if (screen.kind == AutofillKind.CARD) {
            return index.cards().map { Offer(it.id, it.title, if (it.digits.isEmpty()) null else "•••• ${it.digits}") }
        }
        return index.matching(screen.webDomain, screen.packageName)
            .filter { screen.kind == AutofillKind.LOGIN || it.hasCode }
            .map { Offer(it.id, it.displayUser, it.title) }
    }

    private fun saveInfo(screen: AutofillScreen, requestFlags: Int): SaveInfo? {
        val card = screen.kind == AutofillKind.CARD
        val main = screen.boxes[if (card) CardRole.NUMBER.wire else AutofillScreen.PASSWORD]?.id ?: return null
        val others = screen.boxes
            .filter { (role, box) -> box.id != main && (card || role == AutofillScreen.USERNAME) }
            .map { it.value.id }
        val type = when {
            card -> SaveInfo.SAVE_DATA_TYPE_CREDIT_CARD
            others.isEmpty() -> SaveInfo.SAVE_DATA_TYPE_PASSWORD
            else -> SaveInfo.SAVE_DATA_TYPE_PASSWORD or SaveInfo.SAVE_DATA_TYPE_USERNAME
        }
        return SaveInfo.Builder(type, arrayOf(main)).apply {
            if (others.isNotEmpty()) setOptionalIds(others.toTypedArray())
            // In a browser read through compatibility mode, the next page's address ends the session before
            // anything can be saved, unless Android is told to wait for the form itself to go.
            if (requestFlags and FillRequest.FLAG_COMPATIBILITY_MODE_REQUEST != 0) {
                setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
            }
        }.build()
    }

    override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
        val structure = request.fillContexts.lastOrNull()?.structure
        if (!AutofillIndex(this).enabled || structure == null) {
            callback.onSuccess()
            return
        }
        val screen = AutofillScreen.read(structure)
        val main = if (screen.kind == AutofillKind.CARD) CardRole.NUMBER.wire else AutofillScreen.PASSWORD
        if (screen.typed[main].isNullOrEmpty()) {
            callback.onSuccess()
            return
        }
        val matchIds = offers(AutofillIndex(this), screen).map { it.id }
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
