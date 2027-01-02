package ai.offgridmobile.playupdate

import android.app.Application
import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Who installed the app, as Android records it: before and after Android 11 changed how to ask. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 33], application = Application::class)
class PlayInstallTest {
    private fun installedBy(installer: String?): Boolean {
        val app = RuntimeEnvironment.getApplication()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            shadowOf(app.packageManager).setInstallSourceInfo(app.packageName, installer, installer)
        } else {
            app.packageManager.setInstallerPackageName(app.packageName, installer)
        }
        return PlayInstall.isFromPlay(app)
    }

    @Test fun `only Google Play counts as a Play install`() {
        assertEquals(true, installedBy("com.android.vending"))
        for (other in listOf("com.google.android.packageinstaller", "com.sec.android.app.samsungapps", null)) {
            assertEquals("$other", false, installedBy(other))
        }
    }
}
