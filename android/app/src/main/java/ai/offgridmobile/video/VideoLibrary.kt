package ai.offgridmobile.video

import java.io.File

/**
 * Which of the two video engines this phone's processor can run (CMakeLists.txt). The fast one computes with
 * the dot-product and half-float instructions; on a processor without them the first one ends the app.
 */
object VideoLibrary {
    const val FAST = "offgrid_video"
    const val COMPAT = "offgrid_video_compat"

    /** [cpuInfo] is /proc/cpuinfo: one Features line for each core, and a clip may run on any of them. */
    fun forProcessor(cpuInfo: String): String {
        val cores = cpuInfo.lineSequence().filter { it.startsWith("Features") }.map { it.substringAfter(':').trim().split(' ') }.toList()
        return if (cores.isNotEmpty() && cores.all { "asimddp" in it && "asimdhp" in it }) FAST else COMPAT
    }

    /** A 32-bit or x86 build has only the one engine, and its processor lists other features. */
    fun load() {
        val name = if (android.os.Process.is64Bit() && android.os.Build.SUPPORTED_64_BIT_ABIS.firstOrNull() == "arm64-v8a")
            forProcessor(runCatching { File("/proc/cpuinfo").readText() }.getOrDefault("")) else FAST
        System.loadLibrary(name)
        android.util.Log.i("OffgridVideo", "video engine: $name")
    }
}
