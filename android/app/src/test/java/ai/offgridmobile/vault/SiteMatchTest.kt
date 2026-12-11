package ai.offgridmobile.vault

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import android.app.Application
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** The site rule both phones share: the cases in match-cases.json, which the iOS tests run too. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class SiteMatchTest {
    private val cases = File("../../ios/VaultAutofillCore/Tests/VaultAutofillCoreTests/Fixtures/match-cases.json")

    @Test
    fun everySharedCase() {
        val list = JSONObject(cases.readText()).getJSONArray("cases")
        assertTrue(list.length() > 0)
        for (i in 0 until list.length()) {
            val c = list.getJSONObject(i)
            val expected = if (c.isNull("match")) null else c.getString("match")
            val got = when (SiteMatch.match(c.getString("saved"), c.getString("requested"))) {
                SiteMatch.Kind.EXACT -> "exact"
                SiteMatch.Kind.RELATED -> "related"
                null -> null
            }
            assertEquals("${c.getString("saved")} vs ${c.getString("requested")}", expected, got)
        }
    }

    @Test
    fun bestPicksTheClosestOfEveryUrlAndSite() {
        assertEquals(
            SiteMatch.Kind.EXACT,
            SiteMatch.best(listOf("google.com", "https://accounts.google.com"), listOf("accounts.google.com")),
        )
        assertEquals(SiteMatch.Kind.RELATED, SiteMatch.best(listOf("google.com"), listOf("mail.google.com")))
        assertNull(SiteMatch.best(listOf("bank.com"), listOf("google.com")))
        assertNull(SiteMatch.best(emptyList(), listOf("google.com")))
    }

    @Test
    fun anAppMatchesTheSiteItsPackageNames() {
        assertTrue(SiteMatch.matchesApp("https://www.instagram.com/", "com.instagram.android"))
        assertTrue(SiteMatch.matchesApp("https://login.bbc.co.uk", "uk.co.bbc.iplayer"))
        assertTrue(SiteMatch.matchesApp("netflix.com", "com.netflix.mediaclient"))
    }

    @Test
    fun anAppNeverMatchesOnAGenericPartOrAnotherName() {
        assertFalse(SiteMatch.matchesApp("https://android.com", "com.instagram.android"))
        assertFalse(SiteMatch.matchesApp("https://app.com", "com.example.app"))
        assertFalse(SiteMatch.matchesApp("https://instagram.com", "com.instagramm.android"))
        assertFalse(SiteMatch.matchesApp("192.168.1.1", "com.router.app"))
        assertFalse(SiteMatch.matchesApp("not a url", "com.instagram.android"))
    }

    @Test
    fun aLoginSavedFromAnAppIsAnExactMatchForThatAppOnly() {
        assertEquals(SiteMatch.Kind.EXACT, SiteMatch.matchApp("androidapp://com.instagram.android", "com.instagram.android"))
        assertEquals(SiteMatch.Kind.EXACT, SiteMatch.matchApp(SiteMatch.appUrl("Com.Instagram.Android"), "com.instagram.android"))
        assertEquals(SiteMatch.Kind.RELATED, SiteMatch.matchApp("https://instagram.com", "com.instagram.android"))
        assertNull(SiteMatch.matchApp("androidapp://com.instagram.android", "com.instagram.lite"))
        assertNull(SiteMatch.match("androidapp://com.instagram.android", "instagram.com"))
        assertEquals(
            SiteMatch.Kind.EXACT,
            SiteMatch.bestForApp(listOf("https://instagram.com", "androidapp://com.instagram.android"), "com.instagram.android"),
        )
    }

    @Test
    fun siteNameSkipsTwoPartSuffixes() {
        assertEquals("instagram", SiteMatch.siteName("instagram.com"))
        assertEquals("bbc", SiteMatch.siteName("bbc.co.uk"))
        assertEquals("google", SiteMatch.siteName("mail.google.com"))
        assertNull(SiteMatch.siteName("localhost"))
    }
}
