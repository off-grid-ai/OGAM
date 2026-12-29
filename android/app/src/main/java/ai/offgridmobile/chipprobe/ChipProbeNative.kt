package ai.offgridmobile.chipprobe

/** chipprobe/chip-probe.cpp. Loaded only in the probe's own process. */
internal object ChipProbeNative {
    init { System.loadLibrary("offgrid_chipprobe") }

    external fun run(
        core: String, params: String, prompts: Array<out String>, freshReads: Int, top: Int,
    ): String
}
