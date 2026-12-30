package ai.offgridmobile.sync

import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The QR scanner's Google library brings an uploader for its own usage events. The app gives it nowhere to send them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class QrScannerPrivacyTest {
    @Test
    fun `the uploader of Google has no place to send to in the finished manifest`() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val discovery = ComponentName(
            context,
            "com.google.android.datatransport.runtime.backends.TransportBackendDiscovery",
        )
        val service = context.packageManager.getServiceInfo(discovery, PackageManager.GET_META_DATA)
        val backends = service.metaData?.keySet().orEmpty().filter { it.startsWith("backend:") }
        assertEquals(emptyList<String>(), backends)
    }
}
