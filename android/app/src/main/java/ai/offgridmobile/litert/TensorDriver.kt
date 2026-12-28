package ai.offgridmobile.litert

import android.util.Log

/** Reads the version of the Pixel's NPU driver, which only its vendor library knows. */
internal object TensorDriver {
    /** "0.14.0", or null when the library or its version call is missing. Call only once the vendor library loads. */
    fun version(): String? = try {
        System.loadLibrary("offgrid_tensor")
        nativeVersion()
    } catch (e: Throwable) {
        Log.w("TensorDriver", "NPU driver version not read: ${e.message}")
        null
    }

    @JvmStatic
    private external fun nativeVersion(): String?
}
