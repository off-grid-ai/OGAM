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
  if (failures) return 1;
  std::printf("WanOpenClTest: all passed\n");
  return 0;
}
