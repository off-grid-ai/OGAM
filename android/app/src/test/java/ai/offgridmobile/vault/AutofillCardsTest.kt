package ai.offgridmobile.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import android.app.Application
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Which boxes on another app's screen take a card, and how its details are written into each. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class AutofillCardsTest {
    private val card = mapOf("number" to "4111111111111111", "holder" to "Sam Demo", "month" to "3", "year" to "2031", "code" to "123")

    private fun html(vararg attributes: Pair<String, String>) = FieldInfo(html = mapOf(*attributes))
    private fun text(value: String) = FillValue.Text(value)
    private fun fill(role: CardRole, shape: FieldShape = FieldShape()) = AutofillCards.valueFor(role, card, shape)

    @Test
    fun declaredBoxesAreKnown() {
        assertEquals(CardRole.NUMBER, AutofillCards.classify(FieldInfo(autofillHints = listOf("creditCardNumber"))))
        assertEquals(CardRole.EXPIRY, AutofillCards.classify(FieldInfo(autofillHints = listOf("creditCardExpirationDate"))))
        assertEquals(CardRole.CODE, AutofillCards.classify(html("autocomplete" to "cc-csc", "type" to "password")))
        assertEquals(CardRole.NUMBER, AutofillCards.classify(html("autocomplete" to "billing cc-number")))
        assertNull(AutofillCards.classify(html("autocomplete" to "tel", "name" to "card_number_phone")))
    }

    @Test
    fun namesDecideWhenNothingIsDeclared() {
        assertEquals(CardRole.NUMBER, AutofillCards.classify(html("name" to "cardNumber")))
        assertEquals(CardRole.HOLDER, AutofillCards.classify(FieldInfo(hint = "Name on card")))
        assertEquals(CardRole.MONTH, AutofillCards.classify(html("name" to "expMonth")))
        assertEquals(CardRole.YEAR, AutofillCards.classify(html("id" to "exp-year")))
        assertEquals(CardRole.EXPIRY, AutofillCards.classify(FieldInfo(hint = "MM/YY")))
        assertEquals(CardRole.CODE, AutofillCards.classify(FieldInfo(idEntry = "cvv_input")))
        assertNull(AutofillCards.classify(FieldInfo(hint = "Gift message")))
    }

    @Test
    fun aScreenWithoutACardNumberIsNotAPaymentForm() {
        assertTrue(AutofillCards.pick(listOf(1 to html("autocomplete" to "cc-csc"))).isEmpty())
        val boxes = AutofillCards.pick(
            listOf(
                1 to html("autocomplete" to "cc-number"),
                2 to FieldInfo(html = mapOf("name" to "expMonth"), isText = false),
                3 to html("autocomplete" to "cc-number"),
            ),
        )
        assertEquals(mapOf(CardRole.NUMBER to 1, CardRole.MONTH to 2), boxes)
    }

    @Test
    fun theExpiryIsWrittenTheWayTheBoxAsks() {
        assertEquals(text("03/31"), fill(CardRole.EXPIRY))
        assertEquals(text("0331"), fill(CardRole.EXPIRY, FieldShape(maxLength = 4)))
        assertEquals(text("03/2031"), fill(CardRole.EXPIRY, FieldShape(example = "MM/YYYY")))
        assertEquals(text("2031-03"), fill(CardRole.EXPIRY, FieldShape(example = "month")))
        assertEquals(text("31"), fill(CardRole.YEAR, FieldShape(maxLength = 2)))
        assertEquals(text("2031"), fill(CardRole.YEAR))
        assertEquals(text("03"), fill(CardRole.MONTH))
    }

    @Test
    fun aListGetsTheChoiceThatMatches() {
        val months = listOf("Month", "January", "February", "March")
        assertEquals(FillValue.Choice(3), fill(CardRole.MONTH, FieldShape(options = months)))
        assertEquals(FillValue.Choice(1), fill(CardRole.MONTH, FieldShape(options = listOf("01", "03 - Mar"))))
        assertEquals(FillValue.Choice(1), fill(CardRole.YEAR, FieldShape(options = listOf("2030", "2031"))))
        assertEquals(FillValue.Choice(0), fill(CardRole.YEAR, FieldShape(options = listOf("31"))))
        assertNull(fill(CardRole.YEAR, FieldShape(options = listOf("2026"))))
    }

    @Test
    fun aValueThatDoesNotFitIsLeftOut() {
        assertNull(fill(CardRole.NUMBER, FieldShape(maxLength = 4)))
        assertNull(AutofillCards.valueFor(CardRole.CODE, emptyMap(), FieldShape()))
    }

    @Test
    fun aCardIsHeldByNameAndLastDigitsOnly() {
        val held = AutofillIndex.cardsFromBridge(listOf(mapOf("id" to "c1", "title" to "Visa", "digits" to "4111111111111111")))
        assertEquals(listOf(AutofillCard("c1", "Visa", "1111")), held)
        assertEquals(held, AutofillIndex.decodeCards(AutofillIndex.encodeCards(held)))
    }

    @Test
    fun oneCodeBoxIsFilledAndABoxPerDigitIsNot() {
        val code = html("autocomplete" to "one-time-code")
        assertEquals(1, AutofillFields.pickCode(listOf(1 to code, 2 to FieldInfo(hint = "Search"))))
        assertEquals(1, AutofillFields.pickCode(listOf(1 to html("name" to "verificationCode"))))
        assertNull(AutofillFields.pickCode(listOf(1 to code, 2 to code)))
    }
}
