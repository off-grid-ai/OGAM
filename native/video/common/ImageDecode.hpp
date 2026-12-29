#pragma once
// Whether a finished picture is decoded in one piece or in tiles. Pure, so it can be tested on its own:
// native/video/common/tests/ImageDecodeTest.cpp.

// Tiles overlap by half, so a 512x512 picture is decoded as nine 256x256 tiles, more than twice its own area. On an
// S25 (28 Dec 2026, SD Turbo) that took 147 s and a 416 MB buffer; in one piece with direct convolutions it took 59 s
// and 704 MB. Without them it needed 1.3 GB more than the tiles on a PC, so free RAM must cover that: a full phone
// keeps the tiles. Larger pictures always do. One piece needs a model that really loaded with direct convolutions:
// without them the same picture takes about 1.7 GB, and Android ends the app.
inline bool decodePictureWhole(bool directConvolutions, int width, int height, long availableKb) {
  constexpr long neededKb = 1536L * 1024;
  return directConvolutions && static_cast<long>(width) * height <= 512L * 512 && availableKb >= neededKb;
}
// Every load of a picture model on the CPU sets them: the planned one, and the last resort after a GPU load failed.
template <typename Config>
void useDirectConvolutions(Config &config, bool image, bool onCpu) {
  if (image && onCpu) config.vae_conv_direct = true;
}
