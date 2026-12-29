package ai.offgridmobile.devicememory

import android.app.ActivityManager
import java.io.File

/**
 * The kernel's own `MemAvailable`: how much memory the phone can still hand out.
 *
 * Before Android 16, `ActivityManager.availMem` is roughly free pages plus the file cache. On Android 14 and
 * 15 that read 0.7 to 1.9 GB too low after an NPU picture (freed graphics buffers wait in a kernel pool it
 * leaves out), so the app refused pictures the phone then drew. On a fresh start it read up to 0.6 GB too
 * high, and a Galaxy S21 was let into a picture that closed the app (Test Lab, 29 Dec 2026).
 */
internal object AvailableMemory {
    private val LINE = Regex("""^MemAvailable:\s+(\d+)\s+kB\s*$""", RegexOption.MULTILINE)

    fun bytes(info: ActivityManager.MemoryInfo): Long =
        fromMeminfo(readMeminfo(), info.totalMem) ?: info.availMem

    /** null when the line is missing, cannot be read, or is not between zero and the phone's memory. */
    fun fromMeminfo(meminfo: String?, totalBytes: Long): Long? {
        val kb = meminfo?.let { LINE.find(it) }?.groupValues?.get(1)?.toLongOrNull() ?: return null
        return if (kb in 1..totalBytes / 1024) kb * 1024 else null
    }

    private fun readMeminfo(): String? = try {
        File("/proc/meminfo").readText()
    } catch (_: Exception) {
        null
    }
}
