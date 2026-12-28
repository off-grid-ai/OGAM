// The version of the Pixel's NPU driver (Google's SouthBound API), from the vendor library LiteRT's
// dispatch library opens. thrGetVendorApiVersion returns a static string such as "0.14.0"
// (LiteRT litert/vendors/google_tensor/dispatch/sb_api.h).
#include <dlfcn.h>
#include <jni.h>

JNIEXPORT jstring JNICALL Java_ai_offgridmobile_litert_TensorDriver_nativeVersion(JNIEnv *env, jclass type) {
  (void)type;
  void *library = dlopen("libedgetpu_litert.so", RTLD_NOW | RTLD_LOCAL);
  if (!library) return NULL;
  const char *(*version)(void) = (const char *(*)(void))dlsym(library, "thrGetVendorApiVersion");
  const char *text = version ? version() : NULL;
  // The library stays open: LiteRT uses it for the life of the app.
  return text ? (*env)->NewStringUTF(env, text) : NULL;
}
