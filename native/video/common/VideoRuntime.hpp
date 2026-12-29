#pragma once
#ifdef __APPLE__
#include <OffgridVideoRuntime/stable-diffusion.h>
#else
#include "stable-diffusion.h"
#include "ggml-backend.h"
#endif
#include "BlankImage.hpp"
#include "EngineErrorLog.hpp"
#include "GpuBudgets.hpp"
#include "ImageDecode.hpp"
#include "StopCheck.hpp"
#include "WanOpenCl.hpp"
#include <atomic>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <sys/stat.h>
#include <limits>
#include <functional>
#include <thread>
#include <mutex>
#ifdef __ANDROID__
#include <android/log.h>
#include <csignal>
#include <cstring>
#include <fcntl.h>
#include <unistd.h>
#endif
#include <set>
#include <stdexcept>
#include <string>
#include <vector>

namespace offgrid {
#ifdef __ANDROID__
// Phone GPUs share the phone's RAM, yet drivers report it as free GPU memory: Adreno Vulkan said 15 GB on
// a 12 GB OnePlus Nord 5 with 4.4 GB free, auto-fit kept the 3.5 GB Wan text encoder there, and Android
// killed the app for low memory (2026-10-30). Only the device that runs the model gets a budget, capped
// at the RAM the phone really has available; auto-fit streams from disk whatever fits neither.
inline long availableRamKb() {
  long availableKb = 0;
  if (FILE *meminfo = fopen("/proc/meminfo", "r")) {
    char line[128];
    while (fgets(line, sizeof line, meminfo)) {
      if (sscanf(line, "MemAvailable: %ld kB", &availableKb) == 1) break;
    }
    fclose(meminfo);
  }
  return availableKb;
}
inline double fileGib(const std::string &path) {
  struct stat info {};
  return stat(path.c_str(), &info) == 0 ? info.st_size / (1024.0 * 1024.0 * 1024.0) : 0;
}
// Where the Wan text encoder runs beside an OpenCL DiT. On the GPU it read the prompt in 43 s, not 195 s,
// but a GPU copy of an encoder that does not fit is streamed in pieces: the Nord 5 (4.3 GB free) swapped
// 1.6 GB and Android killed the app (2026-10-30). It runs on the GPU only when the encoder, the DiT and
// their 2 GB working space fit in free RAM with 1.5 GB to spare; otherwise on the CPU, memory-mapped.
inline bool wanEncoderFitsGpu(const std::string &weight, const std::string &encoder) {
  const double availableGib = availableRamKb() / (1024.0 * 1024.0);
  return fileGib(encoder) + fileGib(weight) + 2 + 1.5 <= availableGib;
}
inline std::string phoneGpuBudgets(const std::string &computeDevice) {
  // A positive budget is capped at what the driver reports; -1024 GiB leaves a device none.
  std::vector<BudgetDevice> devices;
  for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
    auto device = ggml_backend_dev_get(i);
    const auto type = ggml_backend_dev_type(device);
    devices.push_back({ggml_backend_dev_name(device),
                       type == GGML_BACKEND_DEVICE_TYPE_GPU || type == GGML_BACKEND_DEVICE_TYPE_IGPU});
  }
  return gpuBudgets(devices, computeDevice, availableRamKb());
}
// While a Wan clip runs on OpenCL, an abort (ggml's CL_CHECK) writes the marker WanOpenCl.hpp reads, then
// hands the signal on. Only an abort marks the phone: a clip the user or Android ends leaves no marker.
inline char openClAbortMarker[512] = {};
inline struct sigaction openClPreviousAbort {};
inline void onOpenClAbort(int signal, siginfo_t *info, void *context) {
  if (openClAbortMarker[0]) {
    const int file = open(openClAbortMarker, O_CREAT | O_WRONLY | O_TRUNC, 0600);
    if (file >= 0) close(file);
  }
  sigaction(SIGABRT, &openClPreviousAbort, nullptr);
  if (openClPreviousAbort.sa_flags & SA_SIGINFO) {
    if (openClPreviousAbort.sa_sigaction) openClPreviousAbort.sa_sigaction(signal, info, context);
  } else if (openClPreviousAbort.sa_handler != SIG_IGN && openClPreviousAbort.sa_handler != SIG_DFL) {
    openClPreviousAbort.sa_handler(signal);
  }
  raise(SIGABRT);
}
// Arms the handler for a marker path; an empty path disarms it.
inline void markOpenClAbort(const std::string &path) {
  static bool armed = false;
  if (path.empty() || path.size() >= sizeof openClAbortMarker) {
    openClAbortMarker[0] = 0;
    if (armed) sigaction(SIGABRT, &openClPreviousAbort, nullptr);
    armed = false;
    return;
  }
  std::strcpy(openClAbortMarker, path.c_str());
  if (armed) return;
  struct sigaction handler {};
  handler.sa_sigaction = onOpenClAbort;
  handler.sa_flags = SA_SIGINFO;
  sigemptyset(&handler.sa_mask);
  armed = sigaction(SIGABRT, &handler, &openClPreviousAbort) == 0;
}
#endif
struct VideoRequest {
  std::string weight, vae, encoder, prompt, negative;
  int width, height, frames, fps, steps;
  float guidance;
  int64_t seed;
  std::string llm, embeddings, audioVae;
  // The model's tiny decoder (taew2_1 / taew2_2), when it is on disk: frames in seconds, no tiling.
  std::string taesd;
  float flowShift = 0;
  // The model's sampler from the catalog's cited defaults ("lcm" for Wan 2.2 Turbo); empty means euler.
  std::string sampler;
  bool cpuOnly = false;
  bool skipNpu = false;
  int threads = 4;
  std::string imageFamily, imageSampler, imageScheduler;
  // Optional start image (Animate this photo, Continue): RGB, width x height x 3 of this request.
  std::vector<uint8_t> initImage;
  // Where the clip's last finished denoise step is kept, and whether to go on from it. A new
  // clip starts clean; a retry of an interrupted one samples on from its saved step.
  std::string checkpointDir;
  bool resume = false;
};
// One instance per process. Both host bridges use the same native lifecycle.
class VideoRuntime {
  std::mutex contextMutex;
  std::mutex executionMutex;
  sd_ctx_t *context = nullptr;
  sd_ctx_t *imageContext = nullptr;
  std::string imagePath;
  // What the image context was loaded from and on, so a generation that fails on an accelerated
  // backend can reload one step down and try once more.
  VideoRequest imageLoad;
  enum class ImagePlace { npu, gpu, cpu } imagePlace = ImagePlace::gpu;
  // Whether the last loadContext placed the model on the CPU (by request, by rule or as its fallback).
  bool lastLoadOnCpu = false;
  // Whether it loaded with direct convolutions, and whether the picture model in memory did (ImageDecode.hpp).
  bool lastLoadDirect = false, imageDirect = false;
  sample_method_t imageSampler = EULER_SAMPLE_METHOD;
  scheduler_t imageScheduler = SCHEDULER_COUNT;
  sd_ctx_t *loadContext(const VideoRequest &request, std::string &preferred, bool image = false) {
      sd_ctx_params_t config;
      sd_ctx_params_init(&config);
      lastLoadOnCpu = false;
      if (request.imageFamily == "checkpoint") config.model_path = request.weight.c_str();
      else config.diffusion_model_path = request.weight.c_str();
      config.vae_path = request.vae.c_str();
      config.t5xxl_path = request.encoder.c_str();
      config.llm_path = request.llm.c_str();
      config.embeddings_connectors_path = request.embeddings.c_str();
      config.audio_vae_path = request.audioVae.c_str();
      config.taesd_path = request.taesd.c_str();
      config.enable_mmap = true;
      config.diffusion_flash_attn = true;
      config.auto_fit = true;
      config.eager_load = false;
#ifdef __ANDROID__
      // Probe the NPU before choosing it. Devices without a usable Hexagon
      // runtime retain Vulkan diffusion and the CPU conditioning fallback.
      sd_list_devices(nullptr, 0);
      const auto gpuDevice = ggml_backend_dev_by_name("Vulkan0");
      const std::string gpuDescription = gpuDevice ? ggml_backend_dev_description(gpuDevice) : "";
      const std::string vaeName = request.vae.substr(request.vae.find_last_of("/\\") + 1);
      const bool wanVae = vaeName == "wan_2.1_vae.safetensors" || vaeName == "wan2.2_vae.safetensors";
      const bool adrenoWan = wanVae && gpuDescription.find("Adreno") != std::string::npos;
      // The Hexagon backend returns a constant Wan DiT output: it ignores the
      // latent, timestep and prompt, so sampling leaves the start noise intact.
      // Adreno Vulkan crashes in the same DiT graph, and Mali and PowerVR are slower than the CPU or crash.
      const bool wanCpu = wanVae && !wanOnVulkan(gpuDescription);
      // Adreno Vulkan also crashes in the SD/SDXL UNet graph (SIGSEGV in ggml_vk_build_graph,
      // ggml-vulkan.cpp:12252; OnePlus SM8635, RealVisXL Lightning Q4, 2026-10-27), and a crash ends the
      // process before any fallback can run. SD images on Adreno run on the CPU, as Wan diffusion does.
      const bool imageCpu = image && gpuDescription.find("Adreno") != std::string::npos;
      // Qualcomm's OpenCL backend runs Wan on Adreno, where Vulkan crashes. The decoder stays on the CPU.
      // A load that fails falls back to the CPU below.
      // A phone whose OpenCL clip once aborted draws on the CPU instead (WanOpenCl.hpp), and the log says why.
      const std::string markerPath = wanOpenClMarker(request.checkpointDir);
      const std::string openClBlock = adrenoWan && !image
          ? wanOpenClBlockReason(!markerPath.empty() && std::filesystem::exists(markerPath)) : "";
      if (!openClBlock.empty()) __android_log_print(ANDROID_LOG_WARN, "OffgridVideo", "Wan OpenCL off: %s", openClBlock.c_str());
      const bool wanOpenCl = adrenoWan && openClBlock.empty() && !request.cpuOnly && ggml_backend_dev_by_name("GPUOpenCL");
      // An abort while this clip runs on OpenCL leaves the marker, so the next clip does not try again.
      if (wanOpenCl) markOpenClAbort(markerPath);
      else markOpenClAbort("");
      // An SD/SDXL image UNet does not fit the HTP0 cap, so the scheduler splits it across HTP0 and
      // Vulkan0, and Hexagon cannot compute on a view Vulkan holds ("HTP0 cannot execute MUL: tensor
      // (view) uses Vulkan0 buffer"; OnePlus SM8635, RealVisXL Lightning Q4, 2026-10-27). No sd.cpp
      // image has generated on HTP0, so images skip the NPU, as Wan does.
      const bool skipNpu = request.skipNpu || wanVae || image;

      for (size_t i = 0; i < ggml_backend_dev_count(); ++i) {
        auto device = ggml_backend_dev_get(i);
        const char *name = ggml_backend_dev_name(device);
        if (request.cpuOnly || skipNpu || std::string(name).rfind("HTP", 0) != 0) continue;
        try {
          auto probe = ggml_backend_dev_init(device, nullptr);
          if (!probe) continue;
          preferred = name;
          ggml_backend_free(probe);
          break;
        } catch (const std::exception &) {
          // An installed driver can still reject the DSP session.
        }
      }
      // Wan decode still loses the Adreno device between spatial tiles after
      // the matvec compiler workaround. Route this decoder to CPU before it can
      // invalidate the GPU context.
      const std::string vaeBackend = gpuDevice && !adrenoWan ? ",vae=Vulkan0" : ",vae=cpu";
      const std::string npuBackend = preferred + vaeBackend;
      const std::string gpuBackend = "Vulkan0,te=cpu" + vaeBackend;
      config.backend = preferred.empty() ? gpuBackend.c_str() : npuBackend.c_str();
      // Stream NPU weights from disk per graph segment. Keeping a second
      // complete copy on Vulkan retains the text encoder during diffusion and
      // can trigger Android's low-memory killer. The graph cap still controls
      // staging even though explicit disk placement disables auto-fit.
      if (!preferred.empty()) {
        config.params_backend = "disk";
        config.auto_fit = false;
      }
      // The NPU path places weights itself (auto-fit off); GPU paths let auto-fit place them within budgets.
      const std::string gpuBudgets = preferred.empty() ? phoneGpuBudgets(wanOpenCl ? "GPUOpenCL" : "Vulkan0") : "HTP0=1.5";
      config.max_vram = gpuBudgets.c_str();
      config.disable_prefetch = true;
#else
      // A Metal budget for the managed weights. Without one the Wan text encoder's 3.5 GB buffer
      // stayed resident through sampling and the VAE decode: on an iPhone 17 Pro Max (6 GB limit)
      // the decode ran under critical memory warnings, two clips ended with no frames and a third
      // took 798 s to decode. Within the budget the model manager releases it once it is used.
      if (!image) config.max_vram = "MTL0=4";
      // The tiny decoder (taew2_2) decodes on the CPU; the diffusion model stays on Metal. On Metal it
      // decoded Wan 2.2 Turbo into colour noise (iPhone 17 Pro Max, sd.cpp master-1024); on the CPU the
      // same clip is correct and decodes in about 30 s, where the full VAE at 832x480 takes over an hour.
      if (!image && !request.taesd.empty()) config.backend = "MTL0,vae=cpu";
#endif
      config.n_threads = request.threads;
#ifdef __ANDROID__
      std::string openClTypeRules;  // the engine reads it while it loads
      if (wanOpenCl) {
        const bool encoderOnGpu = wanEncoderFitsGpu(request.weight, request.encoder);
        config.backend = encoderOnGpu ? "GPUOpenCL,vae=cpu" : "GPUOpenCL,te=cpu,vae=cpu";
        openClTypeRules = wanOpenClTypeRules(gpuDescription, vaeName == "wan2.2_vae.safetensors", encoderOnGpu);
        config.tensor_type_rules = openClTypeRules.empty() ? nullptr : openClTypeRules.c_str();
      }
      if (request.cpuOnly || (wanCpu && !wanOpenCl) || imageCpu) {
#else
      if (request.cpuOnly) {
#endif
        config.backend = "cpu"; config.params_backend = nullptr; config.auto_fit = true;
        lastLoadOnCpu = true;
#ifdef __ANDROID__
        if (wanCpu) config.n_threads = wanCpuThreads(static_cast<int>(std::thread::hardware_concurrency()));
        preferred.clear();
#endif
      }
#ifdef __ANDROID__
      // Direct convolutions keep a picture decoded in one piece small (ImageDecode.hpp).
      useDirectConvolutions(config, image, lastLoadOnCpu);
#endif
      sd_ctx_t *loaded = nullptr;
      // Each attempt starts with an empty error log: a failed load names what its LAST attempt hit.
#ifdef __ANDROID__
      engineErrors.clear(); try { loaded = new_sd_ctx(&config); }
      catch (const std::exception &) {
        if (request.cpuOnly || cancelled.load()) throw;
      }
      if (!loaded && !preferred.empty() && !cancelled.load()) {
        preferred.clear();
        config.params_backend = nullptr;
        config.auto_fit = true;
        config.backend = gpuBackend.c_str();
        engineErrors.clear(); try { loaded = new_sd_ctx(&config); }
        catch (const std::exception &) {
          if (cancelled.load()) throw;
        }
      }
      if (!loaded && !cancelled.load()) {
        config.backend = "cpu";
        lastLoadOnCpu = true;
        useDirectConvolutions(config, image, lastLoadOnCpu);
        engineErrors.clear(); loaded = new_sd_ctx(&config);
      }
#else
      engineErrors.clear(); loaded = new_sd_ctx(&config);
#endif
      lastLoadDirect = config.vae_conv_direct;
      return loaded;
  }
public:
  ~VideoRuntime() {
    if (context) free_sd_ctx(context);
    if (imageContext) free_sd_ctx(imageContext);
  }
  std::atomic_bool cancelled{false};
  /** Fed by the bindings' sd.cpp log callback; a failed video load names its last error. */
  EngineErrorLog engineErrors;
  void cancel() {
    cancelled.store(true);
    std::lock_guard<std::mutex> guard(contextMutex);
    if (context) sd_cancel_generation(context, SD_CANCEL_ALL);
    if (imageContext) sd_cancel_generation(imageContext, SD_CANCEL_ALL);
  }
  void loadImage(const VideoRequest &request, const std::string &path) {
    std::unique_lock<std::mutex> execution(executionMutex, std::try_to_lock);
    if (!execution.owns_lock()) throw std::runtime_error("Image or video generation is running.");
    // Packs (a diffusion transformer, its LLM text encoder and VAE) load the same way; FLUX 3
    // Klein needs a newer engine than this one (stable-diffusion.cpp 8cd731e).
    static const std::set<std::string> families{"checkpoint", "qwen-image-2.1", "z-image", "flux2-klein"};
    if (!request.imageFamily.empty() && !families.count(request.imageFamily))
      throw std::runtime_error("This image model family is not supported.");
    const auto sampler = request.imageSampler.empty() ? EULER_SAMPLE_METHOD : str_to_sample_method(request.imageSampler.c_str());
    const auto scheduler = request.imageScheduler.empty() ? SCHEDULER_COUNT : str_to_scheduler(request.imageScheduler.c_str());
    if (sampler == SAMPLE_METHOD_COUNT || (!request.imageScheduler.empty() && scheduler == SCHEDULER_COUNT))
      throw std::runtime_error("The image sampler or scheduler is not supported.");
    {
      std::lock_guard<std::mutex> guard(contextMutex);
      if (imageContext) free_sd_ctx(imageContext);
      imageContext = nullptr; imagePath.clear();
    }
    std::string preferred;
    auto loaded = loadContext(request, preferred, true);
    if (!loaded) throw std::runtime_error("Could not load the image model pack.");
    std::lock_guard<std::mutex> guard(contextMutex);
    if (cancelled.load()) { free_sd_ctx(loaded); throw std::runtime_error("Image loading stopped."); }
    imageContext = loaded; imagePath = path;
    imageLoad = request;
    imagePlace = !preferred.empty() ? ImagePlace::npu : lastLoadOnCpu ? ImagePlace::cpu : ImagePlace::gpu;
    imageDirect = lastLoadDirect;
    imageSampler = sampler;
    imageScheduler = scheduler == SCHEDULER_COUNT ? sd_get_default_scheduler(loaded, sampler) : scheduler;
  }
  void unloadImage() {
    std::unique_lock<std::mutex> execution(executionMutex, std::try_to_lock);
    if (!execution.owns_lock()) throw std::runtime_error("Image or video generation is running.");
    std::lock_guard<std::mutex> guard(contextMutex);
    if (imageContext) free_sd_ctx(imageContext);
    imageContext = nullptr; imagePath.clear();
  }
  // The chip the image model is on, after any fallback: read it once image() has returned.
  std::string imageDevice() {
    std::lock_guard<std::mutex> guard(contextMutex);
    if (!imageContext) return "";
    if (imagePlace == ImagePlace::npu) return "hexagon";
    if (imagePlace == ImagePlace::cpu) return "cpu";
#ifdef __ANDROID__
    return "vulkan";
#else
    // The Apple build has no ggml headers; the engine lists its devices by the same names.
    char devices[1024] = {};
    sd_list_devices(devices, sizeof devices);
    return std::string(devices).find("MTL0") != std::string::npos ? "metal" : "cpu";
#endif
  }
  std::string loadedImagePath() {
    std::lock_guard<std::mutex> guard(contextMutex);
    return imageContext ? imagePath : "";
  }
  void image(const VideoRequest &request,
             const std::function<void(int, int)> &progress,
             const std::function<void(const sd_image_t &)> &save,
             int previewInterval = 0,
             const std::function<void(int, const sd_image_t &)> &preview = {}) {
    std::unique_lock<std::mutex> execution(executionMutex, std::try_to_lock);
    if (!execution.owns_lock()) throw std::runtime_error("Image or video generation is running.");
    if (!imageContext) throw std::runtime_error("Image model is unloaded.");
    // The engine owns the result; free it whole, never its parts.
    sd_image_generation_result_t *result = nullptr;
    // A one-colour frame is a graph that failed numerically: it takes the fallback below like any failure.
    auto produced = [&] {
      if (!result || result->count != 1) return false;
      const sd_image_t &image = result->items[0].image;
      return !isBlankImage(image.data, image.width, image.height, image.channel);
    };
    auto cleanup = [&] {
      sd_set_progress_callback(nullptr, nullptr);
      sd_set_preview_callback(nullptr, PREVIEW_NONE, 0, false, false, nullptr);
      free_sd_image_generation_result(result);
      result = nullptr;
    };
    try {
      if (cancelled.load()) throw std::runtime_error("Image generation stopped.");
      sd_set_progress_callback([](int step, int total, float, void *data) {
        (*static_cast<const std::function<void(int, int)> *>(data))(step, total);
      }, const_cast<void *>(static_cast<const void *>(&progress)));
      if (preview && previewInterval > 0) {
        // Project the existing latent tensor. Do not run an extra VAE decode.
        sd_set_preview_callback([](int step, int count, sd_image_t* frames, bool, void* data) {
          if (count < 1 || !frames || !frames[0].data) return;
          try { (*static_cast<const std::function<void(int, const sd_image_t &)>*>(data))(step, frames[0]); }
          catch (...) { /* Optional previews must not fail generation. */ }
        }, PREVIEW_PROJ, previewInterval, true, false,
           const_cast<void*>(static_cast<const void*>(&preview)));
      }
      sd_img_gen_params_t params; sd_img_gen_params_init(&params);
      params.prompt = request.prompt.c_str(); params.negative_prompt = request.negative.c_str();
      params.width = request.width; params.height = request.height; params.seed = request.seed;
      params.batch_count = 1;
      params.sample_params.sample_steps = request.steps;
      params.sample_params.guidance.txt_cfg = request.guidance;
      params.sample_params.sample_method = imageSampler;
      params.sample_params.scheduler = imageScheduler;
      params.vae_tiling_params.enabled = true;
#ifdef __ANDROID__
      params.vae_tiling_params.enabled = !decodePictureWhole(imageDirect, request.width, request.height, availableRamKb());
#endif
      bool made = generate_image(imageContext, &params, &result) && produced();
      // A graph that fails on an accelerated backend gets one more try one step down (NPU -> GPU,
      // GPU -> CPU), as loading falls back: the person gets an image, not an error.
      if (!made && imagePlace != ImagePlace::cpu && !cancelled.load()) {
        free_sd_image_generation_result(result); result = nullptr;
        VideoRequest retry = imageLoad;
        if (imagePlace == ImagePlace::npu) retry.skipNpu = true; else retry.cpuOnly = true;
        std::string preferred;
        sd_ctx_t *reloaded = loadContext(retry, preferred, true);
        if (reloaded) {
          std::lock_guard<std::mutex> guard(contextMutex);
          free_sd_ctx(imageContext);
          imageContext = reloaded;
          imageLoad = retry;
          imagePlace = lastLoadOnCpu ? ImagePlace::cpu : ImagePlace::gpu;
          imageDirect = lastLoadDirect;
          made = generate_image(imageContext, &params, &result) && produced();
        }
      }
      if (!made) throw std::runtime_error("The image engine produced no image.");
      if (cancelled.load()) throw std::runtime_error("Image generation stopped.");
      save(result->items[0].image);
    } catch (...) { cleanup(); throw; }
    cleanup();
  }
  void run(const VideoRequest &request,
           const std::function<void(int, int)> &progress,
           const std::function<void(sd_image_t *, int, int)> &encode,
           const std::function<void(const char *)> &conditioning,
           const std::function<void(int, int)> &decodeProgress,
           const std::function<void(const sd_image_t &)> &preview) {
    std::unique_lock<std::mutex> execution(executionMutex, std::try_to_lock);
    if (!execution.owns_lock()) throw std::runtime_error("Video generation is already running.");
    sd_video_generation_result_t *result = nullptr;
    struct DecodeObserver {
      const std::function<void(int, int)> &progress;
      const std::function<void(const sd_image_t &)> &frame;
    } observer{decodeProgress, preview};
    StopCheck stopCheck{cancelled};
    auto cleanup = [&] {
      free_sd_video_generation_result(result);
      result = nullptr;
      sd_set_video_decode_callback(nullptr, nullptr, nullptr);
      sd_set_progress_callback(nullptr, nullptr);
      sd_set_backend_eval_callback(nullptr, nullptr);
      sd_set_video_checkpoint_dir(nullptr);
#ifdef __ANDROID__
      markOpenClAbort("");
#endif
      std::lock_guard<std::mutex> guard(contextMutex);
      if (context) free_sd_ctx(context);
      context = nullptr;
    };
    try {
      if (cancelled.load()) throw std::runtime_error("Video generation stopped.");
      std::string preferred;
      sd_ctx_t *loaded = loadContext(request, preferred);
      {
        std::lock_guard<std::mutex> guard(contextMutex);
        context = loaded;
      }
      if (!loaded) throw std::runtime_error(engineErrors.takeLoadFailure());
      if (cancelled.load()) throw std::runtime_error("Video generation stopped.");
      sd_set_progress_callback([](int step, int total, float, void *data) {
        (*static_cast<const std::function<void(int, int)> *>(data))(step, total);
      }, const_cast<void *>(static_cast<const void *>(&progress)));
      sd_set_video_decode_callback([](int completed, int total, void *data) {
        static_cast<DecodeObserver *>(data)->progress(completed, total);
      }, [](const sd_image_t *image, void *data) {
        try { static_cast<DecodeObserver *>(data)->frame(*image); }
        catch (...) { /* The optional preview must not fail generation. */ }
      }, &observer);
#ifdef __ANDROID__
      // Not on the NPU, which runs its own plan of the whole graph. An iPhone's step takes about 14 s.
      // Keep this with android-opencl-low-priority.patch (c5948535a): it hands the GPU 32 operations at a time.
      // Low priority without it drew 35% slower on an S25 Ultra (320 and 327 s, against 236 to 244 s; 28 Dec 2026).
      if (preferred.empty())
        sd_set_backend_eval_callback([](struct ggml_tensor *, bool ask, void *data) {
          return (*static_cast<StopCheck *>(data))(ask);
        }, &stopCheck);
#endif
      sd_vid_gen_params_t params;
      sd_vid_gen_params_init(&params);
      params.prompt = request.prompt.c_str(); params.negative_prompt = request.negative.c_str();
      params.width = request.width; params.height = request.height;
      params.video_frames = request.frames; params.fps = request.fps; params.seed = request.seed;
      params.sample_params.sample_steps = request.steps;
      params.sample_params.guidance.txt_cfg = request.guidance;
      params.sample_params.flow_shift = request.flowShift > 0 ? request.flowShift : std::numeric_limits<float>::infinity();
      sample_method_t method = request.sampler.empty() ? EULER_SAMPLE_METHOD : str_to_sample_method(request.sampler.c_str());
      if (method == SAMPLE_METHOD_COUNT) method = EULER_SAMPLE_METHOD;
      params.sample_params.sample_method = method;
      params.sample_params.scheduler = sd_get_default_scheduler(loaded, method);
      // The tiny decoder needs no spatial tiles, but in one graph it holds about 660 MB per latent frame
      // at 832x480: +3.2 GB for 17 frames on an iPhone 17 Pro Max, and 49 frames were ended by iOS at
      // decode (27 Dec 2026). Temporal tiles of 4 latent frames (its default, overlap 1) hold decode flat:
      // 49 frames peaked at 4.79 GB for the whole clip, decode ~3.8 GB. 2-frame tiles flickered more.
      const bool tiny = !request.taesd.empty();
      params.vae_tiling_params.enabled = !tiny;
      if (tiny) params.vae_tiling_params.temporal_tiling = true;
      if (request.initImage.size() == static_cast<size_t>(request.width) * request.height * 3)
        params.init_image = {static_cast<uint32_t>(request.width), static_cast<uint32_t>(request.height), 3,
                             const_cast<uint8_t *>(request.initImage.data())};
#ifdef __ANDROID__
      // Mobile Vulkan drivers can lose the device on a full temporal decode.
      // Keep each decode graph small instead of waiting for allocation failure:
      // a lost GPU cannot recover through the allocator's tiling retry.
      if (!tiny) {
        params.vae_tiling_params.temporal_tiling = true;
        params.vae_tiling_params.tile_size_w = 128;
        params.vae_tiling_params.tile_size_h = 128;
        params.vae_tiling_params.extra_tiling_args = "temporal_tile_frames=1";
      }
      // Where the clip is drawn, not where its prompt is read: Wan on Adreno draws on the GPU with its
      // text encoder on the CPU, and was reported as "cpu".
      conditioning(lastLoadOnCpu ? "cpu" : preferred.empty() ? "gpu" : "npu");
#else
      // Wan's stateful decoder retains causal feature caches between temporal
      // chunks. Bound the graph without dropping frames or changing resolution.
      const std::string vaeName = request.vae.substr(request.vae.find_last_of("/\\") + 1);
      if (!tiny && (vaeName == "wan_2.1_vae.safetensors" || vaeName == "wan2.2_vae.safetensors")) {
        params.vae_tiling_params.temporal_tiling = true;
        params.vae_tiling_params.extra_tiling_args = "temporal_tile_frames=1";
      }
      conditioning("");
#endif
      if (!request.checkpointDir.empty()) {
        // The engine matches a checkpoint to its prompt, size, seed and steps, not to the model: a saved
        // step made by another or an updated model is dropped, so the clip starts from the first step.
        std::error_code ignored;
        const std::string stampPath = request.checkpointDir + "/model";
        std::ostringstream stamp;
        for (const std::string *file : {&request.weight, &request.encoder})
          stamp << *file << ' ' << std::filesystem::file_size(*file, ignored) << '\n';
        std::ostringstream saved;
        saved << std::ifstream(stampPath).rdbuf();
        if (!request.resume || saved.str() != stamp.str()) std::filesystem::remove_all(request.checkpointDir, ignored);
        std::filesystem::create_directories(request.checkpointDir, ignored);
        std::ofstream(stampPath) << stamp.str();
        sd_set_video_checkpoint_dir(request.checkpointDir.c_str());
      }
      if (!generate_video(loaded, &params, &result) || !result || !result->frames || result->frame_count == 0)
        throw std::runtime_error(cancelled.load() ? "Video generation stopped." : "The video engine produced no frames.");
      if (cancelled.load()) throw std::runtime_error("Video generation stopped.");
      encode(result->frames, result->frame_count, result->fps > 0 ? result->fps : request.fps);
      // The clip is saved: nothing is left to resume.
      if (!request.checkpointDir.empty()) {
        std::error_code ignored;
        std::filesystem::remove_all(request.checkpointDir, ignored);
      }
    } catch (...) { cleanup(); throw; }
    cleanup();
  }
};
}
