#pragma once
// Whether Wan may run on the Adreno GPU through OpenCL. Pure (no ggml calls) so it can be tested on its
// own: native/video/common/tests/WanOpenClTest.cpp.
#include <string>

// ggml's OpenCL backend aborts the app on Adreno 830 (Galaxy S25 family, SM8750): the first Wan DiT
// step fails clEnqueueNDRangeKernel with -54, CL_INVALID_WORK_GROUP_SIZE, and CL_CHECK calls abort()
// (Test Lab S25 Ultra, Wan 2.1 Light, 2026-12-27). An abort ends the process before any fallback can
// run, so these GPUs draw Wan on the CPU until a fixed ggml pin lands.
// A phone whose OpenCL clip once aborted is treated the same, so a GPU not yet known to fail does not
// crash the app twice.
// Returns why OpenCL is not used, or "" when it may be.
inline std::string wanOpenClBlockReason(const std::string &gpuDescription, bool openClAborted) {
  if (gpuDescription.find("Adreno") != std::string::npos && gpuDescription.find(" 830") != std::string::npos)
    return "Adreno 830: ggml OpenCL aborts in the Wan DiT (CL_INVALID_WORK_GROUP_SIZE); drawing on the CPU";
  if (openClAborted) return "an earlier OpenCL clip aborted the app; drawing on the CPU";
  return "";
}

// The file an OpenCL abort leaves, beside the clip's checkpoint folder.
inline std::string wanOpenClMarker(const std::string &checkpointDir) {
  return checkpointDir.empty() ? "" : checkpointDir + "-opencl-aborted";
}
