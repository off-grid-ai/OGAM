// Which Adreno phones draw Wan through OpenCL. Run: scripts/test-native-video.sh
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
  // The Vulkan description ggml reported on the S25 Ultra.
  expect(!wanOpenClBlockReason("Adreno (TM) 830", false).empty(), "Adreno 830 does not use OpenCL");
  expect(wanOpenClBlockReason("Adreno (TM) 830", false).find("830") != std::string::npos,
         "the reason names the GPU");
  // The OnePlus Nord 5 (Adreno 735) drew a clip through OpenCL in 11m 43s (2026-10-30).
  expect(wanOpenClBlockReason("Adreno (TM) 735", false).empty(), "Adreno 735 keeps OpenCL");
  expect(wanOpenClBlockReason("Adreno (TM) 750", false).empty(), "Adreno 750 keeps OpenCL");
  // A GPU whose OpenCL clip once aborted does not try again.
  expect(!wanOpenClBlockReason("Adreno (TM) 750", true).empty(), "an aborted OpenCL clip moves the next one off OpenCL");

  expect(wanOpenClMarker("/data/cache/video-checkpoint") == "/data/cache/video-checkpoint-opencl-aborted",
         "the marker sits beside the checkpoint");
  expect(wanOpenClMarker("").empty(), "no checkpoint folder, no marker");
  if (failures) return 1;
  std::printf("WanOpenClTest: all passed\n");
  return 0;
}
