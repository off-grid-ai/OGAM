#pragma once
// Whether Wan may run on the Adreno GPU through OpenCL. Pure (no ggml calls) so it can be tested on its
// own: native/video/common/tests/WanOpenClTest.cpp.
#include <string>

// ggml's OpenCL backend aborted the app on Adreno 830 (Galaxy S25 family, SM8750): its f16 "mrow" matmul
// launched 64 x 16 work-items where the driver allows that kernel 640, clEnqueueNDRangeKernel failed with
// -54 (CL_INVALID_WORK_GROUP_SIZE) and CL_CHECK called abort() (Test Lab S25 Ultra, 2026-12-27).
// android-opencl-mrow-workgroup.patch drops those kernels on such GPUs. A phone whose OpenCL clip still
// aborts draws Wan on the CPU from then on, so a GPU not yet known to fail does not crash the app twice.
// Returns why OpenCL is not used, or "" when it may be.
inline std::string wanOpenClBlockReason(bool openClAborted) {
  if (openClAborted) return "an earlier OpenCL clip aborted the app; drawing on the CPU";
  return "";
}

// The file an OpenCL abort leaves, beside the clip's checkpoint folder.
inline std::string wanOpenClMarker(const std::string &checkpointDir) {
  return checkpointDir.empty() ? "" : checkpointDir + "-opencl-aborted";
}
