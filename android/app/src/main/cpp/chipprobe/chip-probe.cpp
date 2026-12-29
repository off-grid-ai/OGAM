// Runs one model on one chip and says how fast it was and what it computed, in a process of its own
// (ChipProbeService): a GPU or NPU driver that crashes takes this process down, not the app.
//
// It talks to the engine's core library directly, the one the app itself loaded, so the chip runs the same code
// as in a chat. The core needs no React Native.
// The engine's current calls (llama_process) are newer than the packs a phone may hold, so the older pair stays.
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
#include <jni.h>
#include <dlfcn.h>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "ggml-backend.h"
#include "ggml-cpu.h"
#include "llama.h"
#include "rn-gpu-policy.h"

namespace {

using Clock = std::chrono::steady_clock;
double seconds_since(Clock::time_point start) { return std::chrono::duration<double>(Clock::now() - start).count(); }

void * g_core = nullptr;
template <typename F> F find(const char * name) {
    void * found = dlsym(g_core, name);
    if (found == nullptr) throw std::runtime_error(std::string("the engine has no ") + name);
    return reinterpret_cast<F>(found);
}
#define ENGINE(name) find<decltype(&name)>(#name)

std::string text_of(JNIEnv * env, jstring value) {
    const char * chars = env->GetStringUTFChars(value, nullptr);
    std::string text(chars == nullptr ? "" : chars);
    if (chars != nullptr) env->ReleaseStringUTFChars(value, chars);
    return text;
}

std::vector<std::string> texts_of(JNIEnv * env, jobjectArray values) {
    std::vector<std::string> texts;
    for (jsize i = 0; i < env->GetArrayLength(values); i++) {
        auto value = static_cast<jstring>(env->GetObjectArrayElement(values, i));
        texts.push_back(text_of(env, value));
        env->DeleteLocalRef(value);
    }
    return texts;
}

std::string quoted(const std::string & text) {
    std::string out = "\"";
    for (unsigned char c : text) {
        if (c == '"' || c == '\\') { out += '\\'; out += static_cast<char>(c); }
        else if (c < 0x20) out += ' ';
        else out += static_cast<char>(c);
    }
    return out + "\"";
}

/** The likeliest next words as [[id, probability], ...]: the softmax of the raw scores, as llama.rn's n_probs gives them. */
std::string top_words(const float * logits, int n_vocab, int count) {
    float highest = -INFINITY;
    for (int i = 0; i < n_vocab; i++) highest = std::max(highest, logits[i]);
    double sum = 0;
    for (int i = 0; i < n_vocab; i++) sum += std::exp(static_cast<double>(logits[i] - highest));
    std::vector<int> ids(n_vocab);
    for (int i = 0; i < n_vocab; i++) ids[i] = i;
    count = std::min(count, n_vocab);
    std::partial_sort(ids.begin(), ids.begin() + count, ids.end(), [&](int a, int b) { return logits[a] > logits[b]; });
    std::string out = "[";
    for (int i = 0; i < count; i++) {
        char item[64];
        const double prob = std::exp(static_cast<double>(logits[ids[i]] - highest)) / sum;
        std::snprintf(item, sizeof(item), "%s[%d,%.8g]", i == 0 ? "" : ",", ids[i], std::isfinite(prob) ? prob : -1.0);
        out += item;
    }
    return out + "]";
}

/** The fastest cores, one thread on each, as llama.rn does for a chat (set_best_cores): what the chip hands back to the CPU runs there. */
ggml_threadpool * best_cores(int n_threads) {
    std::vector<std::pair<int, int>> cores;
    for (int i = 0; i < static_cast<int>(std::thread::hardware_concurrency()); i++) {
        std::ifstream file("/sys/devices/system/cpu/cpu" + std::to_string(i) + "/cpufreq/cpuinfo_max_freq");
        int speed;
        if (file >> speed) cores.emplace_back(speed, i);
    }
    std::sort(cores.rbegin(), cores.rend());
    ggml_threadpool_params pool = ENGINE(ggml_threadpool_params_default)(n_threads);
    std::fill(std::begin(pool.cpumask), std::end(pool.cpumask), false);
    for (int i = 0; i < n_threads && i < static_cast<int>(cores.size()); i++) pool.cpumask[cores[i].second] = true;
    pool.strict_cpu = true;
    return ENGINE(ggml_threadpool_new)(&pool);
}

struct Settings {
    std::vector<std::string> devices;
    std::vector<std::string> prompts;
    int fresh_reads, top, n_ctx, n_batch, n_ubatch, n_threads;
    bool use_mmap;
};

std::string run(const std::string & core, const std::string & model_path, const Settings & s) {
    g_core = dlopen(core.c_str(), RTLD_NOW | RTLD_GLOBAL);
    if (g_core == nullptr) throw std::runtime_error(dlerror());
    ENGINE(llama_backend_init)();

    std::vector<ggml_backend_dev_t> devices;
    for (const auto & name : s.devices) {
        ggml_backend_dev_t device = ENGINE(ggml_backend_dev_by_name)(name.c_str());
        if (device == nullptr) throw std::runtime_error("the engine lists no " + name);
        // As llama.rn does: listed as a device, the CPU would get part of the model's layers, in its slowest form.
        if (ENGINE(ggml_backend_dev_type)(device) != GGML_BACKEND_DEVICE_TYPE_CPU) devices.push_back(device);
    }
    if (devices.empty()) throw std::runtime_error("no chip was named");
    const std::string chip = ENGINE(ggml_backend_dev_description)(devices.at(0));
    devices.push_back(nullptr);

    llama_model_params mp = ENGINE(llama_model_default_params)();
    mp.devices = devices.data();
    mp.n_gpu_layers = 99;
    mp.load_mode = s.use_mmap ? LLAMA_LOAD_MODE_MMAP : LLAMA_LOAD_MODE_NONE;
    llama_model * model = ENGINE(llama_model_load_from_file)(model_path.c_str(), mp);
    if (model == nullptr) throw std::runtime_error("the model did not load on this chip");

    // The engine moves these models off the chip itself (rn-gpu-policy.h), so they would never run there.
    if (ENGINE(llama_model_is_hybrid)(model) || ENGINE(llama_model_is_recurrent)(model)) {
        char arch[64] = "";
        ENGINE(llama_model_meta_val_str)(model, "general.architecture", arch, sizeof(arch));
        std::string refusal;
        if (s.devices[0].rfind("GPUOpenCL", 0) == 0) refusal = rnllama::opencl_hybrid_refusal(chip.c_str(), arch);
        if (s.devices[0].rfind("HTP", 0) == 0) {
            auto mode = reinterpret_cast<const char * (*)()>(dlsym(g_core, "ggml_backend_hexagon_hmx_mode"));
            auto fixed = reinterpret_cast<bool (*)()>(dlsym(g_core, "ggml_backend_hexagon_hvx_q8_scale_f32"));
            refusal = rnllama::npu_hybrid_refusal(arch, rnllama::npu_hmx_off(mode ? mode() : nullptr), fixed && fixed());
        }
        if (!refusal.empty()) throw std::runtime_error(refusal);
    }

    llama_context_params cp = ENGINE(llama_context_default_params)();
    cp.n_ctx = s.n_ctx;
    cp.n_batch = s.n_batch;
    cp.n_ubatch = s.n_ubatch;
    cp.n_threads = s.n_threads;
    cp.n_threads_batch = s.n_threads;
    cp.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_DISABLED;
    cp.type_k = GGML_TYPE_F16;
    cp.type_v = GGML_TYPE_F16;
    llama_context * ctx = ENGINE(llama_init_from_model)(model, cp);
    if (ctx == nullptr) throw std::runtime_error("the chip has no room for the chat memory");

    const llama_vocab * vocab = ENGINE(llama_model_get_vocab)(model);
    const int n_vocab = ENGINE(llama_vocab_n_tokens)(vocab);
    auto tokenize = ENGINE(llama_tokenize);
    auto decode = ENGINE(llama_decode);
    auto one = ENGINE(llama_batch_get_one);
    auto scores = ENGINE(llama_get_logits_ith);
    llama_memory_t memory = ENGINE(llama_get_memory)(ctx);

    ggml_threadpool * pool = best_cores(s.n_threads);
    if (pool != nullptr) ENGINE(llama_attach_threadpool)(ctx, pool, nullptr);

    // One run before the clock starts, as every model load does: the first one sets the chip up.
    llama_token first = 0;
    decode(ctx, one(&first, 1));
    ENGINE(llama_synchronize)(ctx);
    ENGINE(llama_memory_clear)(memory, true);

    std::vector<llama_token> held;
    double read_speed = 0;
    std::string steps = "[";
    for (size_t i = 0; i < s.prompts.size(); i++) {
        const std::string & prompt = s.prompts[i];
        std::vector<llama_token> tokens(prompt.size() + 8);
        const int n = tokenize(vocab, prompt.c_str(), static_cast<int>(prompt.size()), tokens.data(), static_cast<int>(tokens.size()), true, true);
        if (n <= 0 || n >= s.n_ctx) throw std::runtime_error("the text does not fit");
        tokens.resize(n);
        // What is already held stays, as when a chat goes on; a fresh read starts from nothing.
        size_t keep = 0;
        if (static_cast<int>(i) >= s.fresh_reads) while (keep < held.size() && keep + 1 < tokens.size() && held[keep] == tokens[keep]) keep++;
        if (keep == 0 || !ENGINE(llama_memory_seq_rm)(memory, 0, static_cast<llama_pos>(keep), -1)) {
            ENGINE(llama_memory_clear)(memory, false);
            keep = 0;
        }
        const auto start = Clock::now();
        for (size_t at = keep; at < tokens.size(); at += s.n_batch) {
            const int count = static_cast<int>(std::min(tokens.size() - at, static_cast<size_t>(s.n_batch)));
            if (decode(ctx, one(tokens.data() + at, count)) != 0) throw std::runtime_error("the chip stopped while reading");
        }
        const float * logits = scores(ctx, -1);
        if (logits == nullptr) throw std::runtime_error("the chip gave no scores");
        if (i == 0) read_speed = static_cast<double>(tokens.size()) / seconds_since(start);
        steps += (i == 0 ? "" : ",") + top_words(logits, n_vocab, s.top);
        held = tokens;
    }

    // Writing speed: words one after the other, each one computed before the next is asked for.
    const int written = 16;
    llama_token next = held.back();
    const auto start = Clock::now();
    for (int i = 0; i < written; i++) {
        if (decode(ctx, one(&next, 1)) != 0) throw std::runtime_error("the chip stopped while writing");
        const float * logits = scores(ctx, -1);
        if (logits == nullptr) throw std::runtime_error("the chip gave no scores");
        next = static_cast<llama_token>(std::max_element(logits, logits + n_vocab) - logits);
    }
    char speeds[96];
    std::snprintf(speeds, sizeof(speeds), "\"tokensPerSecond\":%.3f,\"readTokensPerSecond\":%.3f", written / seconds_since(start), read_speed);
    // Nothing is freed: the process ends here, and the system takes everything back at once.
    return std::string("{") + speeds + ",\"chip\":" + quoted(chip) + ",\"steps\":" + steps + "]}";
}

} // namespace

extern "C" JNIEXPORT jstring JNICALL
Java_ai_offgridmobile_chipprobe_ChipProbeNative_run(
    JNIEnv * env, jobject, jstring core, jstring model, jobjectArray devices, jobjectArray prompts,
    jint fresh_reads, jint top, jint n_ctx, jint n_batch, jint n_ubatch, jint n_threads, jboolean use_mmap) {
    try {
        const Settings settings{texts_of(env, devices), texts_of(env, prompts), fresh_reads, top, n_ctx, n_batch, n_ubatch, n_threads, use_mmap == JNI_TRUE};
        return env->NewStringUTF(run(text_of(env, core), text_of(env, model), settings).c_str());
    } catch (const std::exception & error) {
        return env->NewStringUTF(("{\"error\":" + quoted(error.what()) + "}").c_str());
    }
}
