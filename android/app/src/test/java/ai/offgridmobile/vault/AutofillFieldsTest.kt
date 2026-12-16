package ai.offgridmobile.vault

import android.text.InputType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which fields on another app's screen take the username and the password. */
class AutofillFieldsTest {
    private val text = InputType.TYPE_CLASS_TEXT
    private val password = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
    private val email = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS

    @Test
    fun declaredHintsWin() {
        assertEquals(AutofillFields.Kind.PASSWORD, AutofillFields.classify(FieldInfo(autofillHints = listOf("password"), inputType = text)))
        assertEquals(AutofillFields.Kind.USERNAME, AutofillFields.classify(FieldInfo(autofillHints = listOf("emailAddress"))))
    }

    @Test
    fun browserFieldsReadTheirHtml() {
        assertEquals(AutofillFields.Kind.PASSWORD, AutofillFields.classify(FieldInfo(html = mapOf("type" to "password"))))
        assertEquals(AutofillFields.Kind.USERNAME, AutofillFields.classify(FieldInfo(html = mapOf("type" to "text", "autocomplete" to "section-a username"))))
        assertEquals(AutofillFields.Kind.USERNAME, AutofillFields.classify(FieldInfo(html = mapOf("type" to "email"))))
        assertNull(AutofillFields.classify(FieldInfo(html = mapOf("type" to "search", "name" to "user"))))
    }

    @Test
    fun inputTypesAndWordsDecideTheRest() {
        assertEquals(AutofillFields.Kind.PASSWORD, AutofillFields.classify(FieldInfo(inputType = password)))
        assertEquals(AutofillFields.Kind.USERNAME, AutofillFields.classify(FieldInfo(inputType = email)))
        assertEquals(
            AutofillFields.Kind.PASSWORD,
            AutofillFields.classify(FieldInfo(inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD)),
        )
        assertEquals(AutofillFields.Kind.USERNAME, AutofillFields.classify(FieldInfo(inputType = text, idEntry = "login_field")))
        assertEquals(AutofillFields.Kind.PASSWORD, AutofillFields.classify(FieldInfo(inputType = text, hint = "Passcode")))
        assertNull(AutofillFields.classify(FieldInfo(inputType = text, hint = "Search")))
        assertEquals(AutofillFields.Kind.PASSWORD, AutofillFields.classify(FieldInfo(inputType = text, idEntry = "login_pass")))
        assertNull(AutofillFields.classify(FieldInfo(inputType = text, idEntry = "passport_number")))
        assertNull(AutofillFields.classify(FieldInfo(isText = false, autofillHints = listOf("password"))))
    }

    @Test
    fun theUsernameIsTheDeclaredOneElseTheFieldBeforeThePassword() {
        val declared = AutofillFields.pick(
            listOf(1 to FieldInfo(inputType = email), 2 to FieldInfo(inputType = text), 3 to FieldInfo(inputType = password)),
        )
        assertEquals(LoginFields(1, 3), declared)
        val unnamed = AutofillFields.pick(
            listOf(1 to FieldInfo(inputType = text, hint = "Search"), 2 to FieldInfo(inputType = text), 3 to FieldInfo(inputType = password)),
        )
        assertEquals(LoginFields(2, 3), unnamed)
    }

    @Test
    fun aPassportNumberBeforeThePasswordIsNotThePassword() {
        val fields = AutofillFields.pick(
            listOf(1 to FieldInfo(inputType = email), 2 to FieldInfo(inputType = text, idEntry = "passport_number"), 3 to FieldInfo(inputType = password)),
        )
        assertEquals(LoginFields(1, 3), fields)
    }

    @Test
    fun aScreenWithoutLoginFieldsIsNotALogin() {
        assertTrue(AutofillFields.pick(listOf(1 to FieldInfo(inputType = text, hint = "Search"))).isEmpty)
        assertEquals(LoginFields<Int>(1, null), AutofillFields.pick(listOf(1 to FieldInfo(inputType = email))))
    }
}
