#pragma once
// Which processor draws Wan on Android. Pure (no ggml calls) so it can be tested on its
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

// Whether Wan draws on this GPU through Vulkan. Only Samsung's Xclipse was faster there than on the CPU (Exynos
// 1480: 1003 s a Turbo clip against 1327 s). Mali took over 42 minutes, or crashed, where the CPU took 21 to 33;
// the Pixel 10's PowerVR crashed at 837 s where the CPU took 24 minutes (Test Lab, 2026-12-28).
inline bool wanOnVulkan(const std::string &gpuDescription) {
  return gpuDescription.find("Xclipse") != std::string::npos;
}

// How many threads draw a Wan clip on the CPU: all but two cores, so the phone still answers a touch. The
// engine's 4 left cores idle: Turbo at 960x544 took 1763 s on 4 threads, 1188 on 6 and 1170 on 8 on a Tensor
// G4, and 1413, 848 and 784 on a Tensor G5 (Test Lab, 2026-12-28).
inline int wanCpuThreads(int cores) { return cores > 6 ? cores - 2 : 4; }

// The file an OpenCL abort leaves, beside the clip's checkpoint folder.
inline std::string wanOpenClMarker(const std::string &checkpointDir) {
  return checkpointDir.empty() ? "" : checkpointDir + "-opencl-aborted";
}

// Which weights are converted as they load for a clip on OpenCL, as sd.cpp tensor type rules ("" = none).
// The Wan diffusion model runs as downloaded, in Q4_K: converting it to Q4_0 on the phone drew yellow and cyan
// blocks into Wan 2.1 clips, and on Linux the same conversion draws the same blocks. Unconverted, Wan 2.2 Turbo
// at 960x544 is clean on Adreno 710, 740, 750 and 830 at the same speed (Test Lab, 2026-12-28).
// Turbo is clean unconverted on the Adreno 735 too. Wan 2.1 keeps the conversion there: unconverted, Android
// killed it while OpenCL compiled its attention kernels (razr plus 2024, Test Lab, 2026-12-28).
// A text encoder on the GPU is still converted: it was only run unconverted on the CPU.
inline std::string wanOpenClTypeRules(const std::string &gpuDescription, bool wan22, bool encoderOnGpu) {
  std::string rules = !wan22 && gpuDescription.find("735") != std::string::npos ? "diffusion_model=q4_0" : "";
  if (encoderOnGpu) rules += rules.empty() ? "text_encoders=q4_0" : ",text_encoders=q4_0";
  return rules;
}
