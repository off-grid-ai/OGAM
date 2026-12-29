// When a picture is decoded in one piece. Run: scripts/test-native-video.sh
#include "../ImageDecode.hpp"
#include <cstdio>

static int failures = 0;
static void expect(bool actual, bool expected, const char *what) {
  if (actual == expected) return;
  std::fprintf(stderr, "FAIL %s\n", what);
  ++failures;
}

int main() {
  const long gibKb = 1024L * 1024;
  expect(decodePictureWhole(true, 512, 512, 4 * gibKb), true, "a 512 picture on the CPU with free RAM is decoded whole");
  expect(decodePictureWhole(true, 512, 512, gibKb), false, "a phone short of RAM keeps the tiles");
  expect(decodePictureWhole(true, 512, 512, 0), false, "unreadable free RAM keeps the tiles");
  expect(decodePictureWhole(true, 768, 768, 8 * gibKb), false, "a larger picture keeps the tiles");
  expect(decodePictureWhole(false, 512, 512, 8 * gibKb), false, "a model without direct convolutions keeps the tiles");
  struct { bool vae_conv_direct = false; } config;
  useDirectConvolutions(config, false, true);
  expect(config.vae_conv_direct, false, "a video model on the CPU loads as before");
  useDirectConvolutions(config, true, false);
  expect(config.vae_conv_direct, false, "a picture model on the GPU loads as before");
  useDirectConvolutions(config, true, true);
  expect(config.vae_conv_direct, true, "a picture model on the CPU loads with direct convolutions");
  if (failures) return 1;
  std::puts("ImageDecodeTest: ok");
  return 0;
}
