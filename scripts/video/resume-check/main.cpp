// Off Grid: a clip stopped after N denoise steps and resumed from its checkpoint must match a clip made
// in one go, byte for byte (video-step-resume.patch). Built against stable-diffusion.cpp at
// scripts/video/revision with the iOS patches applied; runs on the CPU.
//
//   copy this folder to <sd.cpp>/examples/resume-check, add `add_subdirectory(resume-check)` to
//   <sd.cpp>/examples/CMakeLists.txt, then:
//   cmake -S <sd.cpp> -B build -DSD_BUILD_EXAMPLES=ON -DSD_WEBP=OFF -DSD_WEBM=OFF
//   cmake --build build --target sd-resume-check
//   build/bin/sd-resume-check Wan2_2-TI2V-5B-Turbo-Q4_K_S.gguf wan2.2_vae.safetensors umt5-xxl-encoder-Q4_K_M.gguf <workdir>
//                             [sampler: euler | lcm] [steps] [steps to stop after, comma-separated]
//
// Exit 0: for each stop, the checkpoint is at that step and the resumed frames are identical to the reference.
// Defaults: euler, 8 steps, stop after 3. 27 Dec 2026, linux-box: reference 114 s, stopped 28 s,
// resumed 93 s, 0 of 1,769,472 bytes differ. LCM re-noises every step, so its resume also skips the
// noise the finished steps drew: lcm 4 1,2,3 checks that.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>
#include <vector>
#include "stable-diffusion.h"

static sd_ctx_t* ctx = nullptr;
static int stop_after = -1;
static sample_method_t method = EULER_SAMPLE_METHOD;
static int steps = 8;

static double now() {
    return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

static std::vector<uint8_t> run(const char* dir, double* seconds) {
    sd_set_video_checkpoint_dir(dir);
    sd_vid_gen_params_t p;
    sd_vid_gen_params_init(&p);
    p.prompt = "a red fox walking through snow, cinematic";
    p.negative_prompt = "";
    p.width = 256; p.height = 256; p.video_frames = 9; p.fps = 16; p.seed = 42;
    p.sample_params.sample_steps = steps;
    p.sample_params.guidance.txt_cfg = 1.0f;
    p.sample_params.flow_shift = 5.0f;
    p.sample_params.sample_method = method;
    p.sample_params.scheduler = sd_get_default_scheduler(ctx, method);
    sd_video_generation_result_t* r = nullptr;
    double start = now();
    bool ok = generate_video(ctx, &p, &r);
    *seconds = now() - start;
    std::vector<uint8_t> bytes;
    if (ok && r && r->frames)
        for (int i = 0; i < r->frame_count; i++)
            bytes.insert(bytes.end(), r->frames[i].data, r->frames[i].data + r->frames[i].width * r->frames[i].height * r->frames[i].channel);
    free_sd_video_generation_result(r);
    sd_set_video_checkpoint_dir(nullptr);
    return bytes;
}

int main(int argc, char** argv) {
    if (argc < 5) { fprintf(stderr, "usage: %s model vae t5 workdir\n", argv[0]); return 2; }
    sd_ctx_params_t c;
    sd_ctx_params_init(&c);
    c.diffusion_model_path = argv[1]; c.vae_path = argv[2]; c.t5xxl_path = argv[3];
    c.n_threads = 24;
    ctx = new_sd_ctx(&c);
    if (!ctx) { fprintf(stderr, "load failed\n"); return 1; }
    sd_set_progress_callback([](int step, int total, float, void*) {
        fprintf(stderr, "[resume-check] step %d/%d\n", step, total);
        if (stop_after > 0 && step == stop_after) sd_cancel_generation(ctx, SD_CANCEL_ALL);
    }, nullptr);
    std::string dir = std::string(argv[4]) + "/checkpoint";
    std::filesystem::remove_all(dir);
    std::filesystem::create_directories(dir);

    if (argc > 5) method = str_to_sample_method(argv[5]);
    if (method == SAMPLE_METHOD_COUNT) { fprintf(stderr, "unknown sampler %s\n", argv[5]); return 2; }
    if (argc > 6) steps = atoi(argv[6]);
    std::vector<int> stops;
    for (const char* q = argc > 7 ? argv[7] : "3"; *q;) {
        stops.push_back(atoi(q));
        while (*q && *q != ',') q++;
        if (*q == ',') q++;
    }

    double t_ref = 0;
    auto reference = run(nullptr, &t_ref);
    printf("%s, %d steps: reference %zu bytes %.1fs\n", sd_sample_method_name(method), steps, reference.size(), t_ref);
    bool pass = !reference.empty();
    for (int stop : stops) {
        std::filesystem::remove_all(dir);
        std::filesystem::create_directories(dir);
        double t_stop = 0, t_resume = 0;
        stop_after = stop;
        auto stopped = run(dir.c_str(), &t_stop);
        stop_after = -1;
        int saved = sd_video_checkpoint_step(dir.c_str());
        auto resumed = run(dir.c_str(), &t_resume);
        size_t diff = 0;
        for (size_t i = 0; i < reference.size() && i < resumed.size(); i++) diff += reference[i] != resumed[i];
        printf("stop after %d: stopped %zu bytes %.1fs, checkpoint step %d | resumed %zu bytes %.1fs | differing bytes %zu\n",
               stop, stopped.size(), t_stop, saved, resumed.size(), t_resume, diff);
        pass = pass && stopped.empty() && saved == stop && resumed.size() == reference.size() && diff == 0;
    }
    free_sd_ctx(ctx);
    return pass ? 0 : 1;
}
