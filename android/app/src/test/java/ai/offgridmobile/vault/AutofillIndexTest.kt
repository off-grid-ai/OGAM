package ai.offgridmobile.vault

import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import android.app.Application
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The list the autofill service knows before the vault opens: who and where, never a secret. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class AutofillIndexTest {
    private val index = AutofillIndex(ApplicationProvider.getApplicationContext<Application>())

    private val instagram = AutofillLogin("a", "Instagram", "ali", listOf("https://www.instagram.com/"))
    private val instagramApp = AutofillLogin("b", "Insta app", "ali.app", listOf("androidapp://com.instagram.android"))
    private val google = AutofillLogin("c", "Google", "ali@gmail.com", listOf("google.com"))
    private val mail = AutofillLogin("d", "Gmail", "", listOf("https://mail.google.com"))

    @Test
    fun keepsOnlyIdTitleUsernameAndUrlsFromTheBridge() {
        val logins = AutofillIndex.fromBridge(
            listOf(
                mapOf("id" to "a", "title" to "Instagram", "username" to "ali", "urls" to listOf("instagram.com", 3), "password" to "secret"),
                mapOf("id" to "", "title" to "no id"),
                mapOf("title" to "missing id"),
            ),
        )
        assertEquals(listOf(AutofillLogin("a", "Instagram", "ali", listOf("instagram.com"))), logins)
        assertFalse(AutofillIndex.encode(logins).contains("secret"))
    }

    @Test
    fun holdsLoginsOnlyWhileOnAndForgetsThemWhenTurnedOff() {
        index.enabled = true
        index.replace(listOf(instagram, google))
        assertEquals(listOf(instagram, google), index.logins())
        index.enabled = false
        assertFalse(index.enabled)
        assertTrue(index.logins().isEmpty())
    }

    @Test
    fun aSiteGetsExactMatchesFirstThenRelatedOnesNeverOthers() {
        val ranked = AutofillIndex.rank(listOf(mail, instagram, google), "mail.google.com", "com.android.chrome")
        assertEquals(listOf(mail, google), ranked)
    }

    @Test
    fun anAppGetsLoginsSavedFromItFirstThenOnesItsPackageNames() {
        val ranked = AutofillIndex.rank(listOf(google, instagram, instagramApp), null, "com.instagram.android")
        assertEquals(listOf(instagramApp, instagram), ranked)
        assertTrue(AutofillIndex.rank(listOf(google), null, null).isEmpty())
    }

    @Test
    fun aDamagedListReadsAsEmpty() {
        assertTrue(AutofillIndex.decode("not json").isEmpty())
        assertTrue(AutofillIndex.decode(null).isEmpty())
        assertEquals(listOf(instagram), AutofillIndex.decode(AutofillIndex.encode(listOf(instagram))))
    }

    @Test
    fun aSuggestionShowsTheUsernameOrTheTitle() {
        assertEquals("ali", instagram.displayUser)
        assertEquals("Gmail", mail.displayUser)
    }
}
