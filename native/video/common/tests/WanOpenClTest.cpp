// When Wan stops using OpenCL on Adreno. Run: scripts/test-native-video.sh
// A Galaxy S25 Ultra (Adreno 830) aborted on the first Wan step in ggml's OpenCL backend
// (CL_INVALID_WORK_GROUP_SIZE), which ended the app (Test Lab, 2026-12-27).
#include "../WanOpenCl.hpp"
#include <cstdio>
#include <string>

static int failures = 0;
static void expect(bool ok, const char *what) {
  if (ok) return;
  std::fprintf(stderr, "FAIL %s\n", what);
  ++failures;
}

int main() {
  // With the mrow workgroup patch the Adreno 830 keeps OpenCL, as the 735 and 750 do.
  expect(wanOpenClBlockReason(false).empty(), "a phone keeps OpenCL until a clip aborts");
  // A GPU whose OpenCL clip once aborted does not try again, and the log says why.
  expect(!wanOpenClBlockReason(true).empty(), "an aborted OpenCL clip moves the next one off OpenCL");

  expect(wanOpenClMarker("/data/cache/video-checkpoint") == "/data/cache/video-checkpoint-opencl-aborted",
         "the marker sits beside the checkpoint");
  expect(wanOpenClMarker("").empty(), "no checkpoint folder, no marker");

  // The diffusion model runs as downloaded; only Wan 2.1 on the Adreno 735 is converted.
  expect(wanOpenClTypeRules("Adreno (TM) 740", false, false).empty(), "the diffusion model is not converted");
  expect(wanOpenClTypeRules("Adreno (TM) 830", false, true) == "text_encoders=q4_0", "an encoder on the GPU is still converted");
  expect(wanOpenClTypeRules("Adreno (TM) 735", false, false) == "diffusion_model=q4_0", "the Adreno 735 converts Wan 2.1");
  expect(wanOpenClTypeRules("Adreno (TM) 735", true, false).empty(), "and runs Wan 2.2 Turbo as downloaded");
  expect(wanOpenClTypeRules("Adreno (TM) 735", false, true) == "diffusion_model=q4_0,text_encoders=q4_0", "and its encoder on the GPU");

  // Vulkan draws Wan only where it was faster than the CPU.
  expect(wanOnVulkan("Samsung Xclipse 530"), "an Xclipse draws Wan through Vulkan");
  for (const char *gpu : {"Mali-G77", "Mali-G715", "Immortalis-G720", "PowerVR D-Series DXT-48-1536", "Adreno (TM) 750", ""})
    expect(!wanOnVulkan(gpu), "every other GPU leaves Vulkan alone");

  // A clip on the CPU leaves two cores for the phone.
  expect(wanCpuThreads(8) == 6, "an 8-core phone draws on 6 threads");
  expect(wanCpuThreads(6) == 4 && wanCpuThreads(4) == 4 && wanCpuThreads(0) == 4, "fewer or unknown cores keep the engine's 4");
  if (failures) return 1;
  std::printf("WanOpenClTest: all passed\n");
  return 0;
}
