package ai.offgridmobile.sync

import org.junit.Assert.assertThrows
import org.junit.Test

/** The QR scanner reads codes inside the app, so no Google library that could report a scan comes with it. */
class QrScannerPrivacyTest {
    @Test
    fun `neither ML Kit nor the event uploader of Google is in the app`() {
        for (name in listOf(
            "com.google.mlkit.vision.barcode.BarcodeScanning",
            "com.google.android.datatransport.runtime.TransportRuntime",
            "com.google.firebase.components.ComponentRegistrar",
        )) {
            assertThrows(name, ClassNotFoundException::class.java) { Class.forName(name) }
        }
    }
}
