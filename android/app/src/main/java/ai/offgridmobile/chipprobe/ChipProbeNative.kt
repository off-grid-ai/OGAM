package ai.offgridmobile.chipprobe

/** chipprobe/chip-probe.cpp. Loaded only in the probe's own process. */
internal object ChipProbeNative {
    init { System.loadLibrary("offgrid_chipprobe") }

    @Suppress("LongParameterList")
    external fun run(
        core: String, model: String, devices: Array<out String>, prompts: Array<out String>,
        freshReads: Int, top: Int, contextSize: Int, batch: Int, microBatch: Int, threads: Int, useMmap: Boolean,
    ): String
}
