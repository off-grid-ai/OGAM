package ai.offgridmobile.appupdate

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ApkCheckTest {
    private val ours = setOf("2a882a68ours")
    private val good = ApkCheck.Apk("ai.offgridmobile", 200, ours, "abc123")

    private fun refusal(apk: ApkCheck.Apk, installedSigners: Set<String> = ours) =
        ApkCheck.refusal(apk, "ABC123", "ai.offgridmobile", 100, installedSigners)

    @Test fun aNewerApkOfThisAppSignedWithOurKeyMayInstall() = assertNull(refusal(good))

    @Test fun aChangedFileIsRefused() =
        assertEquals("sha256 does not match the manifest", refusal(good.copy(sha256 = "def456")))

    @Test fun anotherAppIsRefused() =
        assertEquals("package co.getoffgridai is not ai.offgridmobile", refusal(good.copy(packageName = "co.getoffgridai")))

    @Test fun anUnreadableApkIsRefused() =
        assertEquals("package null is not ai.offgridmobile", refusal(good.copy(packageName = null)))

    @Test fun theSameOrAnOlderVersionIsRefused() =
        assertEquals("version 100 is not newer than 100", refusal(good.copy(versionCode = 100)))

    @Test fun anotherKeyIsRefused() =
        assertEquals("signed with a different key", refusal(good.copy(signerSha256 = setOf("someone-else"))))

    @Test fun noKnownSignerIsRefused() =
        assertEquals("signed with a different key", refusal(good, installedSigners = emptySet()))
}
