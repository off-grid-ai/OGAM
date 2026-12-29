package ai.offgridmobile.devicememory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AvailableMemoryTest {
    private val total = 7_213_056L * 1024

    /** The lines a Galaxy S22 gave after a picture: free pages plus the file cache are 1.8 GB, but 3.6 GB is available. */
    private fun meminfo(available: String) =
        "MemTotal:        7213056 kB\nMemFree:          412340 kB\n$available\nBuffers:            4312 kB\nCached:          1496224 kB\n"

    private fun read(available: String) = AvailableMemory.fromMeminfo(meminfo(available), total)

    @Test fun `reads MemAvailable, not the lines around it`() {
        assertEquals(3_816_448L * 1024, read("MemAvailable:    3816448 kB"))
    }

    @Test fun `a file without the line gives no answer`() {
        assertNull(read("Shmem: 9 kB"))
        assertNull(AvailableMemory.fromMeminfo("", total))
        assertNull(AvailableMemory.fromMeminfo(null, total))
    }

    @Test fun `a line that is not a plain kB number gives no answer`() {
        for (line in listOf("MemAvailable: kB", "MemAvailable: lots kB", "MemAvailable: -5 kB", "MemAvailable: 3816448 MB",
            "MemAvailable: 99999999999999999999 kB", "NotMemAvailable: 3816448 kB")) assertNull(line, read(line))
    }

    @Test fun `an impossible amount gives no answer`() {
        assertNull(read("MemAvailable: 0 kB"))
        assertNull(read("MemAvailable: 7213057 kB"))
    }
}
