/**
 * nativeBoundary — the ONE shared "outside-our-system" boundary for UI-level integration tests.
 *
 * Taxonomy (per the team standard): an INTEGRATION test mocks ONLY what is outside our system —
 * native modules, the RAM sensor, the network/MCP transport, the clock. Everything we own — screens,
 * hooks, stores, services, the residency manager, parsing, the tool loop — runs FOR REAL on top.
 *
 * This module seeds that boundary once. The fakes are honest DATA SOURCES + ARG RECORDERS: they return
 * plain data (a token, a transcript, an image path, a RAM number) and record what they received. They
 * NEVER decide `fits` / parse / finalize — so a red test fails because OUR logic is wrong, not because a
 * mock was told to fail.
 *
 * Injection: RN captures `const { X } = NativeModules` at import and services are construct-time
 * singletons, so a fake must be on `NativeModules` BEFORE the service is required. We `jest.resetModules()`,
 * MUTATE the real `require('react-native').NativeModules` (not `jest.doMock('react-native')` wholesale — a
 * full screen must still mount without the DevMenu/TurboModule crash), THEN `require()` the services so
 * their module-scope destructure captures the fake. Proven in-tree by litertSamplerRedflow.test.ts.
 *
 * npm native packages (llama.rn, whisper.rn, react-native-fs, react-native-device-info,
 * react-native-zip-archive) are already `jest.mock`-ed in jest.setup.ts — we augment those handles here,
 * we do NOT add __mocks__/ files.
 *
 * Coexists with deviceMemory.ts: that harness spies `hardwareService.get*MemoryGB` for the PURE
 * modelResidencyManager budget tests. This harness seeds the leaf BELOW that (DeviceMemoryModule +
 * device-info) so the real budget math runs end-to-end from a mounted screen. Do not use both on one test.
 */

import {
  createNativeFileSystemBoundary,
  type NativeFileSystemBoundary,
} from './nativeFileSystem';

// The hosted serial coverage gate loads more than 600 suites into one process. Near the end of that
// run, instrumentation and garbage collection can delay any real native-boundary journey beyond the
// normal ceiling even when it finishes in seconds alone. Keep every behavior wait strict, but give
// the CI process one shared outer budget instead of adding per-suite exceptions as random suites
// cross the default under load.
jest.setTimeout(process.env.CI === 'true' ? 90_000 : 30_000);

// ---------------------------------------------------------------------------
// Fake: OgaiLiteRt, the LiteRT and MLX module of OGAI-E (@ogai/react-native).
// A driveable event emitter + arg-recording methods. Native events: litert_token/thinking/complete/
// error/tool_call. loadModel resolves { backend, maxNumTokens }.
// ---------------------------------------------------------------------------

type Listener = (payload: unknown) => void;

/**
 * Require @testing-library/react-native AFTER installNativeBoundary()'s jest.resetModules() (so React +
 * RNTL + the component share one module graph). RNTL's index registers afterEach cleanup ON REQUIRE;
 * requiring it mid-run would throw "add a hook after tests started". We set RNTL_SKIP_AUTO_CLEANUP ONLY
 * for the duration of this synchronous require (restored immediately) so it never leaks to other suites
 * sharing this worker's process.env. Render tests use this instead of require('@testing-library/...').
 */
export function requireRTL(): typeof import('@testing-library/react-native') {
  const prev = process.env.RNTL_SKIP_AUTO_CLEANUP;
  process.env.RNTL_SKIP_AUTO_CLEANUP = 'true';
  try {
    const rtl = require('@testing-library/react-native');
    // Register THIS instance's cleanup on a global so jest.setup's afterEach can unmount the tree WITHOUT
    // requiring RTL fresh (requiring it fresh after a test's resetModules corrupts the module graph and
    // breaks the next test — a real regression). Only tests that render (call requireRTL) get cleaned up.
    (
      globalThis as unknown as { __RTL_CLEANUP__?: () => void }
    ).__RTL_CLEANUP__ = rtl.cleanup;
    // These tests render the whole app; under a full parallel run a sheet closing or a row leaving can take
    // longer than RNTL's 1s default. Use the 4s the integration suite already passes to its waits.
    rtl.configure({ asyncUtilTimeout: 4000 });
    return rtl;
  } finally {
    if (prev === undefined) delete process.env.RNTL_SKIP_AUTO_CLEANUP;
    else process.env.RNTL_SKIP_AUTO_CLEANUP = prev;
  }
}

/** An in-JS stand-in for a native module's NativeEventEmitter surface. Drive events from the test. */
export interface FakeEmitterHandle {
  emit(event: string, payload?: unknown): void;
  listenerCount(event: string): number;
}

function makeEmitterRegistry() {
  const listeners = new Map<string, Set<Listener>>();
  const add = (event: string, cb: Listener) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(cb);
    return { remove: () => listeners.get(event)?.delete(cb) };
  };
  const handle: FakeEmitterHandle = {
    emit: (event, payload) => listeners.get(event)?.forEach(cb => cb(payload)),
    listenerCount: event => listeners.get(event)?.size ?? 0,
  };
  return { add, handle };
}

/** One scripted native turn: optional tool calls the model "emits", then the final content/reasoning. */
export interface LiteRTTurn {
  /** Tool calls the native model emits (litert_tool_call). The REAL service runs them + respondToToolCall. */
  toolCalls?: Array<{
    id?: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  /** Reasoning tokens emitted on the litert_thinking channel before completion. */
  reasoning?: string;
  /** Final content tokens emitted on litert_token before litert_complete. Empty ⇒ the model said nothing. */
  content?: string;
  /** What the engine's getBenchmarkInfo reports with litert_complete (native buildBenchmarkJson). */
  benchmark?: Record<string, number>;
}

export interface LiteRTFake {
  module: Record<string, jest.Mock>;
  events: FakeEmitterHandle;
  calls: {
    loadModel: unknown[][];
    resetConversation: unknown[][];
    /** Every message the model was sent: its words, its pictures and its sound files. */
    sent: Array<[text: string, images: string[], audio: string[]]>;
  };
  /**
   * Script the native side of the NEXT turn: when our code sends a message, emit the tool calls
   * (which the real service dispatches to the real tool loop, then calls respondToToolCall), then on the
   * last respondToToolCall (or immediately if no tools) emit reasoning + content tokens + litert_complete.
   * Honest: the fake only emits device-shaped events; OUR loop decides what the user sees.
   */
  scriptTurn(turn: LiteRTTurn): void;
  /**
   * Script a QUEUE of turns consumed one per message — for flows with more than one native round
   * trip (e.g. the LiteRT tool-router does a separate generateToolSelection pass, THEN the main turn).
   */
  scriptTurns(turns: LiteRTTurn[]): void;
  /**
   * Make the NEXT send/generate emit a device-shaped litert_error (the native runtime failing to invoke —
   * e.g. B23 "Status 13 Failed to invoke the compiled model" on a CPU backend), so the REAL error path runs
   * (litertService.onError → generation error surface). One-shot: cleared after it fires.
   */
  scriptError(message: string): void;
  /**
   * Make the NEXT send HANG (native accepted the prompt but never emits complete/error) so generation
   * stays in-flight — for asserting in-generation UI state (e.g. the mic must become a STOP button).
   * One-shot: cleared after it fires.
   */
  scriptHang(): void;
  /**
   * Emit a PARTIAL content token then HANG (never emit litert_complete) — the mid-stream state where a
   * partial answer is ALREADY on screen but generation is still in-flight, so a STOP lands on shown output.
   * Used to prove Stop keeps the partial (doesn't discard it). One-shot.
   */
  scriptPartialThenHang(content: string): void;
  /**
   * Emit a partial REASONING token (litert_thinking) then HANG — the model is mid-THINKING with reasoning on
   * screen but no content yet, still in-flight. Proves Stop keeps a reasoning-only partial. One-shot.
   */
  scriptThinkingThenHang(reasoning: string): void;
}

/** Run fn on a macrotask so it lands after the current async chain (native call → awaited resolve). */
const defer = (fn: () => void) => {
  setTimeout(fn, 0);
};

function makeLiteRTFake(handle: FakeEmitterHandle): LiteRTFake {
  const calls: LiteRTFake['calls'] = {
    loadModel: [],
    resetConversation: [],
    sent: [],
  };

  // Scripted turn state — set by scriptTurn()/scriptTurns(), consumed by the send/respond methods below.
  let pending: LiteRTTurn | null = null;
  const queue: LiteRTTurn[] = [];
  let currentTurn: LiteRTTurn | null = null; // the turn onSend picked (for respondToToolCall completion)
  let toolCallsRemaining = 0;
  let pendingError: string | null = null; // one-shot: next send emits litert_error instead of completing
  let pendingHang = false; // one-shot: next send never completes (generation stays in-flight)
  let pendingPartialHang: { content?: string; reasoning?: string } | null =
    null; // one-shot: emit a partial token/reasoning then never complete

  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
  // The call a reply answers settles right after its last event, whoever emits it.
  const emit = handle.emit.bind(handle);
  handle.emit = (event, payload) => {
    emit(event, payload);
    if (event !== 'litert_complete' && event !== 'litert_error') return;
    if (event === 'litert_complete') settle?.resolve();
    else settle?.reject(new Error(String(payload)));
    settle = null;
  };

  const emitCompletion = (turn: LiteRTTurn) => {
    if (turn.reasoning) handle.emit('litert_thinking', turn.reasoning);
    if (turn.content) handle.emit('litert_token', turn.content);
    handle.emit('litert_complete', turn.benchmark ? JSON.stringify(turn.benchmark) : '{}');
  };

  let warmUpDue = false; // a load just finished: the engine may send itself "Hi" before any real message

  const onSend = (text: string) => {
    // The engine's warm-up is not a turn of the script.
    const warmUp = warmUpDue && text === 'Hi';
    warmUpDue = false;
    if (warmUp) {
      defer(() => handle.emit('litert_complete', '{}'));
      return;
    }
    if (pendingPartialHang !== null) {
      const p = pendingPartialHang;
      pendingPartialHang = null;
      defer(() => {
        if (p.reasoning) handle.emit('litert_thinking', p.reasoning);
        if (p.content) handle.emit('litert_token', p.content);
      });
      return;
    } // partial (content and/or reasoning) shown, then in-flight
    if (pendingHang) {
      pendingHang = false;
      return;
    } // accepted, never completes → generation in-flight
    if (pendingError) {
      const m = pendingError;
      pendingError = null;
      defer(() => handle.emit('litert_error', m));
      return;
    }
    const turn = queue.length ? queue.shift()! : pending;
    currentTurn = turn;
    if (!turn) {
      defer(() => handle.emit('litert_complete', '{}'));
      return;
    }
    const tcs = turn.toolCalls ?? [];
    toolCallsRemaining = tcs.length;
    if (tcs.length === 0) {
      defer(() => emitCompletion(turn));
      return;
    }
    // Emit each tool call; the REAL service dispatches it and calls respondToToolCall.
    defer(() =>
      tcs.forEach((tc, i) =>
        handle.emit(
          'litert_tool_call',
          JSON.stringify({
            id: tc.id ?? `tc-${i}`,
            name: tc.name,
            arguments: tc.arguments,
          }),
        ),
      ),
    );
  };

  const module: Record<string, jest.Mock> = {
    // The kinds an iPhone's MLX runs, of those asked about.
    supportedMLXTypes: jest.fn(async (types: string[]) => types.filter(type => /^(?:qwen|gemma|lfm|llama)/.test(type))),
    loadModel: jest.fn((...args: unknown[]) => {
      calls.loadModel.push(args);
      warmUpDue = true;
      // As native does, it names the chip it came up on: the one asked for, unless a test says otherwise.
      return Promise.resolve({ backend: args[1], maxNumTokens: 4096, vision: args[2], audio: args[3] });
    }),
    resetConversation: jest.fn((...args: unknown[]) => {
      calls.resetConversation.push(args);
      return Promise.resolve();
    }),
    // As native does, the call settles once the reply is over: written, failed or stopped.
    sendMessageWithMedia: jest.fn((text: string, images: string[], audio: string[]) => {
      calls.sent.push([text, images, audio]);
      return new Promise<void>((resolve, reject) => {
        settle = { resolve, reject };
        onSend(text);
      });
    }),
    respondToToolCall: jest.fn(() => {
      // After the LAST tool result is delivered, the native model continues and completes.
      if (currentTurn && --toolCallsRemaining <= 0) {
        const turn = currentTurn;
        defer(() => emitCompletion(turn));
      }
      return Promise.resolve();
    }),
    stopGeneration: jest.fn(async () => {
      settle?.resolve();
      settle = null;
    }),
    unloadModel: jest.fn().mockResolvedValue(undefined),
    // Not a Google Tensor phone unless a test says otherwise (e.g. a Pixel 10: supported, generation 5).
    getNpuSupport: jest.fn().mockResolvedValue({ supported: false, tensorGeneration: null, reason: 'not_tensor' }),
    getMemoryInfo: jest.fn().mockResolvedValue({
      totalRamMb: 12000,
      usedRamMb: 4000,
      availRamMb: 8000,
      gpuPrivateMb: 0,
      lowMemory: false,
    }),
    // RN's NativeEventEmitter constructor calls addListener/removeListeners on the module on iOS.
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };

  return {
    module,
    events: handle,
    calls,
    scriptTurn: (turn: LiteRTTurn) => {
      pending = turn;
    },
    scriptTurns: (turns: LiteRTTurn[]) => {
      queue.length = 0;
      queue.push(...turns);
    },
    scriptError: (message: string) => {
      pendingError = message;
    },
    scriptHang: () => {
      pendingHang = true;
    },
    scriptPartialThenHang: (content: string) => {
      pendingPartialHang = { content };
    },
    scriptThinkingThenHang: (reasoning: string) => {
      pendingPartialHang = { reasoning };
    },
  };
}

// ---------------------------------------------------------------------------
// Fake: llama.rn (the GGUF text engine, an npm native package globally jest.mock-ed in jest.setup).
// A scriptable llama context whose completion returns the exact model text (and/or structured
// tool_calls) the test wants, so the REAL llmService + generationToolLoop parse it. Tool-calling is
// enabled via a jinja caps stub so the loop keeps the tools.
// ---------------------------------------------------------------------------

/** Completion-result metadata a real llama.rn NativeCompletionResult carries (verified against
 *  llama.rn types). Lets a test script a TRUNCATED turn (hit the n_predict cap without EOS) so the
 *  cutoff is device-shaped, not hand-asserted. Defaults model a normal complete turn. */
export interface CompletionMeta {
  context_full?: boolean; // native completed with no room for this request
  stopped_eos?: boolean; // false = did NOT stop on an end-of-sequence token
  stopped_limit?: number; // 1 = hit the n_predict cap (B15's condition)
  truncated?: boolean; // llama.rn's own truncation flag
  tokens_predicted?: number; // == n_predict at the cap (device saw 1024)
  tokens_evaluated?: number; // native prompt tokens, including offered tools
}

export interface LlamaCompletionScript {
  text?: string;
  toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>;
  throwMessage?: string;
  throwAfter?: string;
  pauseAfter?: string;
  /** Tokens llama.cpp already decoded and queued to JS when Stop landed: they still arrive after it. */
  tokensAfterStop?: number;
  holdBeforeStream?: boolean;
  thinkingText?: string;
  reasoning?: string;
  completionMeta?: CompletionMeta;
  /** Model the n_predict cap: the output stops after n_predict × charsPerToken characters, without
   *  EOS, as a device does when the budget runs out. Unset: the whole text comes back. */
  charsPerToken?: number;
}

/** The backend a context was initialised on, read off the initLlama params as llama.rn reads them:
 *  `devices: ['HTP0']` is the Hexagon NPU, GPU layers without a device list is OpenCL (Android) or
 *  Metal (iOS), no GPU layers is the CPU. */
export type LlamaBenchBackend = 'cpu' | 'htp' | 'opencl' | 'metal';

/** What a backend's `context.bench()` does: report this generation speed (tok/s), throw (a backend
 *  that fails mid-run), hang (never answers), or run on the CPU while asked for an accelerator (llama.rn
 *  reports nGpuLayers 0 when the offload silently fell back). */
export type LlamaBenchOutcome = number | 'fail' | 'hang' | { cpuFallback: number };

export interface LlamaFake {
  /** Errors the app's token callback threw: uncaught on a phone, never a rejected completion. */
  tokenCallbackErrors: unknown[];
  /** Set the result the NEXT context.completion() resolves with (text drives the text tool-call parser).
   *  Pass { throwMessage } to make completion REJECT (e.g. a native context-overflow error).
   *  Pass { thinkingText } to model a reasoning-capable model: when the request carries
   *  enable_thinking===true the completion emits `thinkingText` (the model's reasoning-style output, as
   *  device B30 showed) instead of `text` — so a caller that fails to disable thinking gets the reasoning
   *  dump, EMERGENT from its own enable_thinking decision. With enable_thinking!==true it emits `text`. */
  scriptCompletion(result: LlamaCompletionScript): void;
  /** Queue one scripted result per native completion for a multi-round tool turn. */
  scriptCompletions(results: LlamaCompletionScript[]): void;
  /** Release a stream held via scriptCompletion({ pauseAfter }). No-op if not paused. */
  releaseStream(): void;
  /** How many tokens the engine counts in any text from now on (default 3), e.g. a nearly full chat. */
  scriptTokenCount(count: number): void;
  /** No GPU driver opened but the NPU did: a load that names no device goes to the NPU, and hangs. */
  scriptNoGpuDriver(): void;
  /** Make every GPU/HTP context init (initLlama with n_gpu_layers > 0) REJECT, as a real hung/timed-out
   *  accelerator init does — so initContextWithFallback falls back to the CPU attempt (n_gpu_layers:0).
   *  Models B24 (GPU init timeout → CPU/partial fallback). Persistent until cleared. */
  scriptGpuInitFailure(fail?: boolean): void;
  /** The Hexagon session did not open, so llama.rn's registry has no HTP0 (ggml-hexagon drops a device
   *  whose session probe fails). A device list naming HTP0 then resolves as llama.rn resolves it: to the
   *  other names on the list, or — when none of them is registered either — to the Android default,
   *  the Adreno OpenCL GPU. Persistent until cleared. */
  scriptHtpUnavailable(unavailable?: boolean): void;
  /** Make EVERY init attempt fail (a model that can't load on any backend) — the real load path throws. */
  scriptInitFailure(fail?: boolean, message?: string, nativeLogLine?: string): void;
  /** HOLD the next post-init multimodal-support check (context.getMultimodalSupport) open until
   *  releaseMultimodalHold() — the device-shaped load window between context init and capability
   *  detection (the 2026-07-13 18:50 device log shows ~3.4s there for gemma-4-E2B: init succeeded
   *  18:50:26.905, capabilities logged 18:50:30.409, and a send raced in between). One-shot. */
  scriptMultimodalHold(): void;
  /** Release a load held via scriptMultimodalHold(). No-op if not held. */
  releaseMultimodalHold(): void;
  /** True while a held load is parked INSIDE the multimodal check (the window is open). */
  multimodalHoldActive(): boolean;
  /** react-native module object to inject for 'llama.rn'. */
  module: Record<string, jest.Mock>;
  calls: {
    completion: unknown[][];
    clearCache: boolean[];
    /** Every context.tokenize(text): the engine counting a text, which on a phone takes real time. */
    tokenize: string[];
    /** What happened to the engine's one chat memory, in order: a prompt was run over it, it was
     *  copied aside, put back, or wiped. */
    memory: Array<'run' | 'hold' | 'restore' | 'clear'>;
    /** Every initLlama params object, in order. */
    initLlama: Array<Record<string, unknown>>;
    /** Every context.bench() run, with the backend its context was loaded on. */
    bench: Array<{ backend: LlamaBenchBackend; args: unknown[] }>;
    /** Every context.saveSession(path) / loadSession(path) path. */
    saveSession: string[];
    loadSession: string[];
  };
  /** How many parameters the engine counts in the next model it loads. Default: it does not say. */
  scriptParameterCount(count: number): void;
  /** Files saveSession also writes beside the state: 'meta' for a chat with pictures, 'ckpt' for a hybrid model. */
  sessionSidecars: string[];
  /** The OS changed the app's state. iOS forbids Metal command buffers in background: a completion in
   *  flight on a Metal context when the app goes to 'background' ends where it is (llama.rn sets
   *  has_next_token=false: no EOS, no stop word, no cap, not interrupted), and the backend error STICKS
   *  to the context (ggml-metal has_error) — every later completion on it returns empty with
   *  stopped_eos:false, until the context is released and initLlama runs again. 'inactive' does nothing.
   *  Called by the boundary's emitAppStateChange before the app's own listeners hear the change. */
  osAppStateChanged(state: 'active' | 'background' | 'inactive'): void;
  /** Script what context.bench() reports per backend (default: 10 tok/s on every backend). */
  scriptBench(outcomes: Partial<Record<LlamaBenchBackend, LlamaBenchOutcome>>): void;
  /** The chips that compute something else than the CPU: from the first word, only at one prompt length, or only
   *  once they carry on from what they already hold (Qwen3.5 on an Adreno 830). Default: every chip is right. */
  scriptWrongChips(chips: Partial<Record<LlamaBenchBackend, 'always' | 'one length' | 'carrying on'>>): void;
  /** Script how fast each backend reads the fixed text of "Use fastest settings", in tokens a second (default: ten times its bench speed). */
  scriptBenchReads(reads: Partial<Record<LlamaBenchBackend, number>>): void;
  /** Release every bench() held by a 'hang' outcome (it then reports 1 tok/s). */
  releaseBench(): void;
}

function makeLlamaFake(
  onRelease?: () => void,
  chatTemplate?: string,
  modelInfo?: Record<string, unknown>,
  fs?: NativeFileSystemBoundary,
  vision = false,
  audio = false,
  socModel?: string,
): LlamaFake {
  const calls: LlamaFake['calls'] = {
    completion: [],
    clearCache: [],
    tokenize: [],
    memory: [],
    initLlama: [],
    bench: [],
    saveSession: [],
    loadSession: [],
  };
  const sessionSidecars: string[] = [];
  // bench(): the backend the context was last initialised on decides what it reports.
  let benchOutcomes: Partial<Record<LlamaBenchBackend, LlamaBenchOutcome>> = {};
  let wrongChips: Partial<Record<LlamaBenchBackend, 'always' | 'one length' | 'carrying on'>> = {};
  let cacheHolds = false; // whether a prompt was read since the last clearCache
  const fixedTokens = Array.from({ length: 560 }, (_, i) => i); // a tokenizer's count of the fixed text
  let benchReads: Partial<Record<LlamaBenchBackend, number>> = {};
  let initBackend: LlamaBenchBackend = 'cpu';
  const heldBenches: Array<() => void> = [];
  const backendOf = (params?: Record<string, unknown>): LlamaBenchBackend => {
    const gpuLayers = Number((params?.n_gpu_layers as number) ?? 0);
    const devices = Array.isArray(params?.devices) ? (params!.devices as string[]) : [];
    if (devices.some(d => d.startsWith('HTP'))) return 'htp';
    if (gpuLayers <= 0) return 'cpu';
    return require('react-native').Platform.OS === 'ios' ? 'metal' : 'opencl';
  };
  // A saved KV session is a file the native side writes; restoring needs it on disk.
  let sessionTokens = 0;
  type PreparedCompletion = Omit<LlamaCompletionScript, 'text'> & {
    text: string;
  };
  const prepareCompletion = (
    result: LlamaCompletionScript,
  ): PreparedCompletion => ({
    ...result,
    text: result.text ?? '',
  });
  let pending: PreparedCompletion = { text: '' };
  const completionQueue: PreparedCompletion[] = [];
  let releaseFn: (() => void) | null = null; // resolves a mid-stream pause
  // Faithful llama.rn stop semantics: stopCompletion() aborts the IN-FLIGHT completion — it stops
  // streaming further tokens, releases a held pause, and the completion RESOLVES with
  // `interrupted: true` (the exact device wire shape: predicted stops, stopped_eos=false). The flag
  // is per-completion (a fresh completion starts un-stopped), matching the native abort behavior.
  let stopRequested = false;
  const tokenCallbackErrors: unknown[] = [];
  let htpUnavailable = false; // when true, the registry has no HTP device (session probe failed)
  let noGpuDriver = false; // when true, the phone's OpenCL did not open but its NPU did
  // What llama.rn's registry holds: the Hexagon session opens only on a Snapdragon that has one.
  const listedDevices = () => [
    ...(noGpuDriver ? [] : [{ deviceName: 'GPUOpenCL', type: 'gpu' }]),
    ...(require('@ogai/react-native').hexagonArch(socModel) && !htpUnavailable ? [{ deviceName: 'HTP0', type: 'gpu' }] : []),
    { deviceName: 'CPU', type: 'cpu' },
  ];
  let gpuInitFails = false; // when true, initLlama with n_gpu_layers>0 rejects (GPU/HTP init timeout → CPU fallback)
  let initFails = false; // when true, EVERY initLlama attempt rejects (a model that fails to load on any backend)
  let initFailMessage = 'Failed to load model: unsupported architecture'; // what llama.cpp says when it does
  // What llama.cpp writes to its own log as it refuses the file, while rnllama throws only initFailMessage.
  let initFailNativeLog: string | undefined;
  // Sticky Metal backend error (ggml-metal-context has_error): set when the app goes to background with a
  // completion in flight on Metal; cleared only by a fresh initLlama (a new native context).
  let backendFault = false;
  // llama.cpp's own log (llama.rn toggleNativeLog / addNativeLogListener). While a lazy tool grammar
  // waits for its trigger, llama.cpp logs every sampled token, with the token's text, at info level.
  let nativeLogOn = false;
  const nativeLogListeners: Array<(level: string, text: string) => void> = [];
  const nativeLog = (level: string, text: string) => {
    if (nativeLogOn) for (const listener of nativeLogListeners) listener(level, text);
  };
  let completionInFlight = false;
  // The device shape of a completion that the backend fault ended: what streamed so far, no EOS, no stop
  // word, no cap, NOT interrupted (rn-completion.cpp just sets has_next_token=false on the failed decode).
  const backendFaultResult = (streamed: string) => ({
    text: streamed,
    content: streamed,
    tool_calls: undefined,
    interrupted: false,
    tokens_predicted: [...streamed].length,
    tokens_evaluated: 4,
    stopped_eos: false,
    stopped_word: false,
    stopped_limit: 0,
    truncated: false,
    context_full: false,
    timings: { predicted_per_token_ms: 50, predicted_per_second: 20 },
  });
  // Multimodal-check hold: opens the post-init capability window a real slow device has.
  let mmHoldPending = false;
  let mmHoldEngaged = false;
  let mmHoldRelease: (() => void) | null = null;

  // The native completion body (streaming, stop, scripted faults); `completion` wraps it to track in-flight.
  const runCompletion = async (
        params: unknown,
        onToken?: (data: {
          token: string;
          content?: string;
          reasoning_content?: string;
        }) => void,
      ) => {
        // The question a LiteRT build and its GGUF twin are both asked; not a chat turn either.
        if (/^The secret word is Lisbon\..*The secret word is$/.test(String((params as { prompt?: unknown })?.prompt)))
          return { text: ' Lisbon. In the morning', timings: { prompt_per_second: 100 } };
        // The fixed text "Use fastest settings" reads for its scores; not a chat turn, so it takes no scripted reply.
        const asked = params as { prompt?: unknown; n_probs?: number; post_sampling_probs?: boolean };
        const fixedLength = /^fixed text to (\d+)$/.exec(String(asked?.prompt))?.[1];
        if (fixedLength) {
          const carriesOn = cacheHolds;
          cacheHolds = true;
          const how = wrongChips[initBackend];
          const wrong = how === 'always' || (how === 'one length' && fixedLength === '460') || (how === 'carrying on' && carriesOn);
          // The model's own scores for the next word, a little different on each chip because each rounds its own way.
          const rounding = initBackend === 'cpu' ? 0 : 0.01;
          const word = Number(fixedLength) % 7;
          const probs = wrong
            ? [{ tok_id: 99, tok_str: '!', prob: 1 }]
            : [{ tok_id: word, tok_str: 'a', prob: 0.7 - rounding }, { tok_id: word + 10, tok_str: 'b', prob: 0.2 + rounding }];
          return {
            text: 'a',
            completion_probabilities: asked.n_probs && asked.post_sampling_probs === false ? [{ content: 'a', probs }] : undefined,
            timings: { prompt_per_second: benchReads[initBackend] ?? 10 * (Number(benchOutcomes[initBackend] ?? 10) || 1) },
          };
        }
        calls.completion.push([params]);
        calls.memory.push('run');
        const scripted = completionQueue.shift() ?? pending;
        if (completionQueue.length === 0) pending = { text: '' };
        stopRequested = false; // per-completion abort flag — a fresh completion starts un-stopped
        // A context whose backend already failed decodes nothing: the prefill fails, the completion ends.
        if (backendFault) return backendFaultResult('');
        if (scripted.throwMessage) throw new Error(scripted.throwMessage);
        // holdBeforeStream models PREFILL-in-progress: the completion is in flight but has emitted ZERO
        // tokens. llama cannot honor a stop mid-prefill; on release-by-stop it resolves interrupted with
        // nothing streamed — the exact device state whose empty result the tool loop mistook for a
        // normal empty reply (firing the no-tools fallback zombie).
        if (scripted.holdBeforeStream) {
          await new Promise<void>(res => {
            releaseFn = res;
          });
        }
        const wantsThinking = !!(params as { enable_thinking?: boolean })
          ?.enable_thinking;
        // Device-faithful native reasoning (reasoning_format=auto): when the runtime reasons, it emits the
        // reasoning on the reasoning_content channel and the CLEAN answer on content — separated, exactly as
        // the on-device log showed (content:"Hello…", reasoning_content:"The user said…", text: raw <|channel>).
        // The final `text` carries the raw combined markers, which the app must NOT surface as the answer.
        if (
          wantsThinking &&
          scripted.reasoning != null &&
          typeof onToken === 'function'
        ) {
          let accR = '';
          for (const c of [...scripted.reasoning]) {
            if (stopRequested || backendFault) break;
            accR += c;
            onToken({ token: c, reasoning_content: accR });
          }
          let accC = '';
          for (const c of [...scripted.text]) {
            if (stopRequested || backendFault) break;
            accC += c;
            onToken({ token: c, content: accC, reasoning_content: accR });
          }
          if (!stopRequested && backendFault) return backendFaultResult(accC);
          if (!stopRequested) {
            const metaR = scripted.completionMeta ?? {};
            return {
              text: `<|channel>thought\n${scripted.reasoning}<channel|>${scripted.text}`,
              content: scripted.text,
              reasoning_content: scripted.reasoning,
              tool_calls: scripted.toolCalls,
              tokens_predicted: metaR.tokens_predicted ?? 8,
              tokens_evaluated: metaR.tokens_evaluated ?? 4,
              stopped_eos: metaR.stopped_eos ?? true,
              stopped_limit: metaR.stopped_limit ?? 0,
              truncated: metaR.truncated ?? false,
              context_full: metaR.context_full ?? false,
              timings: { predicted_per_token_ms: 50, predicted_per_second: 20 },
            };
          }
        }
        // Device-faithful: a reasoning model emits its reasoning-style output when thinking is on. If the
        // caller left enable_thinking on for a request that shouldn't reason (B30 enhancement), it gets the
        // reasoning dump; disabling thinking yields the clean text. Emergent from the caller's own decision.
        const fullText =
          wantsThinking && scripted.thinkingText != null
            ? scripted.thinkingText
            : scripted.text;
        const nPredict = (params as { n_predict?: number })?.n_predict;
        const cap = scripted.charsPerToken && nPredict ? nPredict * scripted.charsPerToken : Infinity;
        const hitCap = !!fullText && [...fullText].length > cap;
        const outText = hitCap ? [...fullText!].slice(0, cap).join('') : fullText;
        let streamed = '';
        if (outText && typeof onToken === 'function') {
          // Char-by-char streaming so a pauseAfter lands EXACTLY (never spanning a delimiter like </think>).
          const chars = [...outText];
          let acc = '';
          let paused = false;
          let lateTokens = scripted.tokensAfterStop ?? 0;
          for (const c of chars) {
            // Native abort: no further decode after stopCompletion(), only tokens already queued to JS.
            if (stopRequested && lateTokens-- <= 0) break;
            if (backendFault) break; // the GPU refused the next decode (app went to background)
            acc += c;
            streamed = acc;
            // A real token is about a word: log the word this character ends.
            const word = /(\S+)$/.exec(acc.slice(0, -1))?.[1];
            if (/\s/.test(c) && word) {
              nativeLog('info', `Grammar still awaiting trigger after token ${acc.length} (\` ${word}\`)`);
            }
            onToken({ token: c, content: acc });
            if (
              scripted.pauseAfter &&
              !paused &&
              acc.endsWith(scripted.pauseAfter)
            ) {
              paused = true;
              await new Promise<void>(res => {
                releaseFn = res;
              }); // HOLD until releaseStream() or stopCompletion()
            }
          }
        }
        // Device-faithful mid/end-stream fatal decode failure: llama_decode fails AFTER some tokens
        // streamed (B13 wire: tokens flow, then `llama_decode: failed to decode, ret = -1` →
        // "Failed to evaluate chunks"). Distinct from throwMessage (fails at the very start): throwAfter
        // reproduces the case where the spinner is already up + streaming when the runtime dies.
        if (!stopRequested && backendFault) return backendFaultResult(streamed);
        if (scripted.throwAfter) throw new Error(scripted.throwAfter);
        // Defaults model a NORMAL complete turn (stopped on EOS, under the cap); a scripted completionMeta
        // overrides them to model a truncated turn (B15: stopped_eos=false, stopped_limit=1 at n_predict).
        const meta: CompletionMeta = hitCap
          ? { stopped_eos: false, stopped_limit: 1, truncated: true, tokens_predicted: nPredict, ...scripted.completionMeta }
          : scripted.completionMeta ?? {};
        // An aborted completion carries the device wire shape: interrupted=true, no EOS, and only
        // what streamed before the stop (tool_calls are dropped — the turn never finished them).
        if (stopRequested) {
          return {
            text: '',
            content: '',
            tool_calls: undefined,
            interrupted: true,
            tokens_predicted: 0,
            tokens_evaluated: 4,
            stopped_eos: false,
            stopped_limit: 0,
            truncated: false,
            timings: { predicted_per_token_ms: 50, predicted_per_second: 20 },
          };
        }
        return {
          text: outText,
          content: outText,
          tool_calls: scripted.toolCalls,
          tokens_predicted: meta.tokens_predicted ?? 8,
          tokens_evaluated: meta.tokens_evaluated ?? 4,
          stopped_eos: meta.stopped_eos ?? true,
          stopped_limit: meta.stopped_limit ?? 0,
          truncated: meta.truncated ?? false,
          context_full: meta.context_full ?? false,
          timings: { prompt_ms: 50, prompt_per_second: (meta.tokens_evaluated ?? 4) / 0.05, predicted_per_token_ms: 50, predicted_per_second: 20 },
        };
      };
  let tokenCount = 3;
  const context: Record<string, jest.Mock> = {
    // Faithful to llama.rn: completion(params, onToken) STREAMS token-by-token through the callback
    // (each call carries the delta `token` + the cumulative `content`, as the native lib does) BEFORE
    // resolving with the final result. This drives the REAL streaming render path (getStreamingDelta →
    // streamingMessage), not a single-shot final text. onToken stops being fed once isGenerating flips
    // false (a real stop), because the service's own callback guards on `data.token` + isGenerating.
    completion: jest.fn(
      async (
        params: unknown,
        onToken?: (data: { token: string; content?: string; reasoning_content?: string }) => void,
      ) => {
        completionInFlight = true;
        // llama.rn's JSI calls the token callback from native: a throw there never rejects the
        // completion, it is an uncaught error on the JS thread (a red screen in a dev build).
        const fromNative = onToken && ((data: { token: string; content?: string; reasoning_content?: string }) => {
          try {
            onToken(data);
          } catch (error) {
            tokenCallbackErrors.push(error);
          }
        });
        try {
          return await runCompletion(params, fromNative);
        } finally {
          completionInFlight = false;
        }
      },
    ),
    // llama.rn types stopCompletion() as a Promise, but its JSI (llamaStopCompletion) sets the
    // interrupt flag and returns undefined, synchronously. The fake does the same.
    stopCompletion: jest.fn(() => {
      stopRequested = true;
      const f = releaseFn;
      releaseFn = null;
      f?.(); // release a held mid-stream pause so the abort lands
    }),
    clearCache: jest.fn(async (clearData: boolean = false) => {
      calls.clearCache.push(clearData);
      cacheHolds = false;
      calls.memory.push('clear');
    }),
    holdState: jest.fn(async () => {
      calls.memory.push('hold');
      return true;
    }),
    restoreHeldState: jest.fn(async () => {
      calls.memory.push('restore');
      return true;
    }),
    // llama.rn bench(pp, tg, pl, nr): loads nothing new, runs on the context's own backend and reports
    // its speeds plus how many layers actually ran off the CPU.
    bench: jest.fn(async (...args: unknown[]) => {
      const backend = initBackend;
      calls.bench.push({ backend, args });
      const outcome = benchOutcomes[backend] ?? 10;
      if (outcome === 'fail') throw new Error(`${backend} bench failed`);
      if (outcome === 'hang') {
        await new Promise<void>(res => heldBenches.push(res));
        return { modelDesc: 'fake', modelSize: 0, modelNParams: 0, speedPp: 1, speedTg: 1, nGpuLayers: backend === 'cpu' ? 0 : 99 };
      }
      const cpuFallback = typeof outcome === 'object';
      const speedTg = cpuFallback ? outcome.cpuFallback : outcome;
      return {
        modelDesc: 'fake',
        modelSize: 0,
        modelNParams: 0,
        speedPp: speedTg * 10,
        speedTg,
        nGpuLayers: backend === 'cpu' || cpuFallback ? 0 : 99,
      };
    }),
    // Session state: the native side writes the KV state to `path` and reports the tokens saved; a
    // restore reads it back. With the in-memory disk installed the file really appears there.
    saveSession: jest.fn(async (path: string) => {
      calls.saveSession.push(path);
      sessionTokens += 16;
      fs?.seedFile(path, 4 * 1024 * 1024);
      for (const sidecar of sessionSidecars) fs?.seedFile(`${path}.${sidecar}`, 1024);
      return sessionTokens;
    }),
    loadSession: jest.fn(async (path: string) => {
      calls.loadSession.push(path);
      if (fs && !(await fs.exists(path))) throw new Error(`session file not found: ${path}`);
      return { tokens_loaded: sessionTokens, prompt: '' };
    }),
    // Releasing the native context frees its memory — but the OS reclaims it SHORTLY AFTER release()
    // returns (device-faithful), not synchronously. Defer the free so the reclaim barrier captures the
    // still-high footprint as its baseline and then observes the drop on a later poll (as on device).
    release: jest.fn(async () => {
      setTimeout(() => onRelease?.(), 50);
    }),
    tokenize: jest.fn(async (text: string) => {
      if (text === require('@offgrid/models').AGREEMENT_TEXT) return { tokens: fixedTokens };
      calls.tokenize.push(text);
      return { tokens: new Array(tokenCount).fill(1) };
    }),
    // Only the fixed text's tokens come back through here: named by their count, which is all the fake needs.
    detokenize: jest.fn(async (tokens: number[]) => `fixed text to ${tokens.length}`),
    initMultimodal: jest.fn().mockResolvedValue(vision || audio),
    // llama.rn renders the chat with the model's template; each media part becomes its marker and
    // its path joins media_paths, in order.
    getFormattedChat: jest.fn(async (messages: Array<{ role: string; content?: unknown }>) => {
      const mediaPaths: string[] = [];
      const turns = messages.map(message => {
        const parts = Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }];
        const body = parts.map((part: { type: string; text?: string; input_audio?: { url?: string }; image_url?: { url?: string } }) => {
          if (part.type === 'input_audio' || part.type === 'image_url') {
            mediaPaths.push(String(part.input_audio?.url ?? part.image_url?.url ?? '').replace(/^file:\/\//, ''));
            return '<__media__>';
          }
          return part.text ?? '';
        }).join('');
        return `<|im_start|>${message.role}\n${body}<|im_end|>\n`;
      }).join('');
      const prompt = `${turns}<|im_start|>assistant\n`;
      return { type: 'jinja', prompt, has_media: mediaPaths.length > 0, media_paths: mediaPaths };
    }),
    // The post-init multimodal probe. A scripted hold parks the caller here — the real device's
    // window between context init and capability detection — until releaseMultimodalHold().
    getMultimodalSupport: jest.fn(async () => {
      if (mmHoldPending) {
        mmHoldPending = false;
        mmHoldEngaged = true;
        await new Promise<void>(res => {
          mmHoldRelease = res;
        });
        mmHoldEngaged = false;
      }
      return { vision, audio };
    }),
    // Embedding boundary (embedding-model contexts, initLlama({embedding:true})): return a device-shaped
    // 384-dim vector derived from the text so RAG cosine ranking is real. Matches all-MiniLM-L6-v2 (384).
    embedding: jest.fn(async (text: string) => ({
      embedding: Array.from({ length: 384 }, (_v, i) =>
        Math.sin(i + String(text).length * 0.1),
      ),
    })),
  };
  // The service reads context.model.chatTemplates.jinja to decide tool-calling support.
  // No nParams: a made-up count would make every model here look tiny. A test about size sets its own.
  (context as Record<string, unknown>).model = {
    chatTemplates: {
      jinja: {
        defaultCaps: { toolCalls: true },
        toolUse: true,
        toolUseCaps: { toolCalls: true },
      },
    },
    // Device-faithful: a real llama.rn context exposes the GGUF chat_template in model.metadata.
    // supportsNativeThinking derives the Thinking capability from the reasoning delimiters in THIS
    // template — NOT from Jinja support. Default carries a <think> marker (reasoning-capable, matching
    // the prior harness default); a test passes a plain template (e.g. Mistral's tool-use template,
    // no markers) to assert the Thinking toggle stays hidden.
    metadata: {
      'tokenizer.chat_template':
        chatTemplate ?? '{{bos}}<think>\n{{reasoning}}\n</think>{{content}}',
    },
  };

  const module: Record<string, jest.Mock> = {
    // The native libraries load here on device; nothing to load in node.
    installJsi: jest.fn(async () => {}),
    loadLlamaModelInfo: jest.fn(async () => modelInfo ?? {}),
    getBackendDevicesInfo: jest.fn(async () => listedDevices()),
    toggleNativeLog: jest.fn(async (enabled: boolean) => {
      nativeLogOn = enabled;
    }),
    addNativeLogListener: jest.fn((listener: (level: string, text: string) => void) => {
      nativeLogListeners.push(listener);
      return { remove: () => nativeLogListeners.splice(nativeLogListeners.indexOf(listener), 1) };
    }),
    // Faithful to llama.rn/llama.cpp: the native loader reports gpu=true (+ the offload device
    // list) when it actually offloaded layers (n_gpu_layers > 0), and gpu=false for a pure-CPU
    // init. Echo that from the requested load params so the REAL captureGpuInfo → GenerationMeta
    // path surfaces the true backend — EMERGENT from the settings→load flow, never programmed.
    initLlama: jest.fn(async (params?: Record<string, unknown>) => {
      calls.initLlama.push({ ...(params ?? {}) });
      backendFault = false; // a new native context starts without the old one's backend error
      const n = Number((params?.n_gpu_layers as number) ?? 0);
      // A model that fails to load on EVERY backend (corrupt file / unsupported arch) — all 3 attempts reject.
      if (initFails) {
        if (initFailNativeLog) nativeLog('error', initFailNativeLog);
        throw new Error(initFailMessage);
      }
      // Device-faithful GPU/HTP init failure: a hung/timed-out accelerator init rejects, so the real
      // initContextWithFallback falls back to the CPU attempt (which requests n_gpu_layers:0 and succeeds).
      if (gpuInitFails && n > 0)
        throw new Error('GPU context init timed out after 8000ms');
      const requested = Array.isArray(params?.devices)
        ? (params!.devices as string[])
        : [];
      // llama.rn's device resolution (cpp/jsi/RNLlamaJSI.cpp buildDeviceOverrides): the requested
      // names that are registered, minus 'CPU' (always the fallback, never an offload target). An
      // empty result counts as a CPU-only list only when 'CPU' was named; otherwise the request is
      // treated as absent and the platform default applies (Android: the OpenCL GPU).
      // With no device named llama.rn offers every GPU but the NPU; with no GPU either, llama.cpp picks the
      // NPU by itself, whatever n_gpu_layers says. 0.0.136, OnePlus 10T: it crashed and the load hung.
      if (noGpuDriver && requested.length === 0) throw new Error('Text model loading timed out after 120s.');
      const registered = (d: string) => d === 'CPU' || (d.startsWith('HTP') ? !htpUnavailable : !noGpuDriver);
      const selected = requested.filter(d => d !== 'CPU' && registered(d));
      const cpuOnlyList = requested.length > 0 && selected.length === 0 && requested.includes('CPU');
      const usedDefault = requested.length > 0 && selected.length === 0 && !cpuOnlyList;
      const onDevice = n > 0 && !cpuOnlyList;
      (context as Record<string, unknown>).gpu = onDevice;
      // Built without the Hexagon SDK, llama.rn's own choice on Android holds the NPU too (Galaxy S23, 26 Dec 2026).
      const unnamed = requested.length === 0 && require('react-native').Platform.OS === 'android' ? ['GPUOpenCL', 'HTP0'] : [];
      (context as Record<string, unknown>).devices = !onDevice || usedDefault ? [] : [...selected, ...unnamed];
      (context as Record<string, unknown>).reasonNoGPU =
        onDevice ? '' : 'gpu layers not requested';
      initBackend = cpuOnlyList ? 'cpu' : backendOf(usedDefault ? { n_gpu_layers: n } : params);
      return context;
    }),
    releaseContext: jest.fn().mockResolvedValue(undefined),
    completion: jest.fn().mockResolvedValue({ text: '' }),
    stopCompletion: jest.fn(() => undefined),
    tokenize: jest.fn().mockResolvedValue({ tokens: [1, 2, 3] }),
    detokenize: jest.fn().mockResolvedValue({ text: '' }),
  };

  return {
    module,
    calls,
    sessionSidecars,
    tokenCallbackErrors,
    osAppStateChanged: state => {
      // iOS refuses Metal command buffers once the app is in background; 'inactive' keeps the GPU.
      if (state !== 'background' || !completionInFlight || initBackend !== 'metal') return;
      backendFault = true;
      const f = releaseFn;
      releaseFn = null;
      f?.(); // a stream held mid-reply resumes into the failed decode
    },
    scriptCompletion: r => {
      completionQueue.length = 0;
      pending = prepareCompletion(r);
    },
    scriptCompletions: results => {
      completionQueue.length = 0;
      completionQueue.push(...results.map(prepareCompletion));
      pending = { text: '' };
    },
    scriptTokenCount: count => {
      tokenCount = count;
    },
    releaseStream: () => {
      const f = releaseFn;
      releaseFn = null;
      f?.();
    },
    scriptHtpUnavailable: (unavailable = true) => {
      htpUnavailable = unavailable;
    },
    scriptNoGpuDriver: () => {
      noGpuDriver = true;
    },
    scriptGpuInitFailure: (fail = true) => {
      gpuInitFails = fail;
    },
    /**
     * Every load fails, with llama.cpp's message: an unsupported file by default, or e.g. an allocation failure.
     * `nativeLog` is the line llama.cpp logs as it refuses the file, for rnllama's bare "Failed to load model".
     */
    scriptInitFailure: (fail = true, message = 'Failed to load model: unsupported architecture', nativeLogLine?: string) => {
      initFails = fail;
      initFailMessage = message;
      initFailNativeLog = nativeLogLine;
    },
    scriptMultimodalHold: () => {
      mmHoldPending = true;
    },
    releaseMultimodalHold: () => {
      const f = mmHoldRelease;
      mmHoldRelease = null;
      f?.();
    },
    multimodalHoldActive: () => mmHoldEngaged,
    scriptBench: outcomes => {
      benchOutcomes = { ...outcomes };
    },
    scriptBenchReads: reads => {
      benchReads = { ...reads };
    },
    scriptParameterCount: count => {
      ((context as Record<string, unknown>).model as Record<string, unknown>).nParams = count;
    },
    scriptWrongChips: chips => {
      wrongChips = { ...chips };
    },
    releaseBench: () => {
      heldBenches.splice(0).forEach(release => release());
    },
  };
}

// ---------------------------------------------------------------------------
// Fake: diffusion native (NativeModules.LocalDreamModule / CoreMLDiffusionModule). Destructured at
// import in src/services/localDreamGenerator.ts (DiffusionModule = Platform.select). generateImage
// ECHOES the width/height/seed it was called with (native renders at the requested size), so the REAL
// imageGenerationService's size/guidance flooring surfaces in the rendered generation-meta.
// ---------------------------------------------------------------------------

export interface DiffusionFake {
  module: Record<string, jest.Mock>;
  /** Every generateImage nativeParams, for arg-level cross-checks if needed. */
  calls: { generateImage: Array<Record<string, unknown>> };
  /** Hold the NEXT generateImage open (it stays in flight) until releaseGeneration(). Diffusion takes many
   *  seconds on a device, and everything the user can do DURING it — press STOP, watch progress, tap send
   *  again — is unreachable against a generate that resolves in the same tick. One-shot. */
  holdNextGeneration(): void;
  /** Release a generation held by holdNextGeneration(). No-op if nothing is held. */
  releaseGeneration(): void;
  /** True while a generation is parked inside native generateImage. */
  generationHeld(): boolean;
  /** How many times native cancelGeneration was asked for — the far side of the user's STOP. */
  cancelCount(): number;
  /** Images returned by the native gallery scan. Their stored path may name an older iOS container. */
  seedGeneratedImages(images: Array<Record<string, unknown>>): void;
}

function makeDiffusionFake(
  fs?: NativeFileSystemBoundary,
): DiffusionFake {
  const calls: DiffusionFake['calls'] = { generateImage: [] };
  let seedCounter = 0;
  let holdNext = false;
  let held: (() => void) | null = null;
  let cancels = 0;
  let generatedImages: Array<Record<string, unknown>> = [];
  const module: Record<string, jest.Mock> = {
    isModelLoaded: jest.fn().mockResolvedValue(true),
    getLoadedModelPath: jest.fn().mockResolvedValue(null),
    loadModel: jest.fn().mockResolvedValue(true),
    unloadModel: jest.fn().mockResolvedValue(true),
    // Faithful to native: cancel RELEASES an in-flight generation rather than rejecting it. The held
    // promise then settles, which is how the app's own cancel path unwinds on a device.
    cancelGeneration: jest.fn(() => {
      cancels++;
      held?.();
      held = null;
      return Promise.resolve(true);
    }),
    getGeneratedImages: jest.fn(async () => generatedImages),
    deleteGeneratedImage: jest.fn(async (imageId: string) => {
      if (!fs) return true;
      const path = `${fs.DocumentDirectoryPath}/generated_images/${imageId}.png`;
      if (!(await fs.exists(path))) return false;
      await fs.module.unlink(path);
      generatedImages = generatedImages.filter(image => image.id !== imageId);
      return true;
    }),
    hasOpenCLCache: jest.fn().mockResolvedValue(true),
    clearOpenCLCache: jest.fn().mockResolvedValue(0),
    getConstants: jest.fn().mockReturnValue({
      DEFAULT_STEPS: 8,
      DEFAULT_GUIDANCE_SCALE: 7.5,
      DEFAULT_WIDTH: 512,
      DEFAULT_HEIGHT: 512,
      SUPPORTED_WIDTHS: [256, 512],
      SUPPORTED_HEIGHTS: [256, 512],
    }),
    generateImage: jest.fn(async (nativeParams: Record<string, unknown>) => {
      calls.generateImage.push(nativeParams);
      if (holdNext) {
        holdNext = false;
        await new Promise<void>(resolve => {
          held = resolve;
        });
      }
      seedCounter += 1;
      // Where the real native modules save it: <documents>/generated_images/<id>.png (LocalDreamModule.kt,
      // CoreMLDiffusionModule.swift). The app's delete checks that exact path, so a fake elsewhere would
      // make every local image look undeletable.
      const imagePath = fs
        ? `${fs.DocumentDirectoryPath}/generated_images/img-${seedCounter}.png`
        : `/generated/img-${seedCounter}.png`;
      // The real native module writes the rendered PNG to disk — mirror that so the app's
      // downstream file reads (save-to-gallery, thumbnails) find a real file.
      fs?.seedFile(imagePath, 1024);
      // Native renders at exactly the requested size — echo it back so the meta reflects reality.
      return Promise.resolve({
        id: `img-${seedCounter}`,
        imagePath,
        width: nativeParams.width,
        height: nativeParams.height,
        seed: nativeParams.seed ?? seedCounter,
      });
    }),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
  return {
    module,
    calls,
    holdNextGeneration: () => {
      holdNext = true;
    },
    releaseGeneration: () => {
      held?.();
      held = null;
    },
    generationHeld: () => held !== null,
    cancelCount: () => cancels,
    seedGeneratedImages: images => {
      generatedImages = [...images];
    },
  };
}

// ---------------------------------------------------------------------------
// Fake: background-download native (NativeModules.DownloadManagerModule). Destructured at import in
// backgroundDownloadService. A stateful active-download set + a driveable event emitter
// (DownloadProgress/Complete/Error). simulateRelaunch() drops the in-memory rows to model an app-kill
// (Android WorkManager survives some; iOS URLSession loses them) so hydrate/reconcile runs against reality.
// ---------------------------------------------------------------------------

export interface DownloadRow {
  downloadId: string;
  fileName?: string;
  modelId?: string;
  modelType?: string;
  status?: string;
  bytesDownloaded?: number;
  totalBytes?: number;
  reason?: string;
  modelKey?: string;
  combinedTotalBytes?: number;
  createdAt?: number;
  /** The native row's v3 columns the app stores with a download. */
  quantization?: string;
  mmProjDownloadId?: string;
}

export interface DownloadFake {
  module: Record<string, jest.Mock>;
  events: FakeEmitterHandle;
  /** Put a row into the native active set (as if a download were in flight). */
  seedActive(row: DownloadRow): void;
  /** Currently-active native rows. */
  active(): DownloadRow[];
  /** Model an app-kill: iOS URLSession loses its rows; pass {survive} for Android WorkManager rows. */
  simulateRelaunch(opts?: { survive?: string[] }): void;
}

function makeDownloadFake(handle: FakeEmitterHandle): DownloadFake {
  const rows = new Map<string, DownloadRow>();
  // A new id no row has, seeded ones included (a row kept across a restart may hold "dl-2").
  const nextDownloadId = () => {
    let n = rows.size + 1;
    while (rows.has(`dl-${n}`)) n += 1;
    return `dl-${n}`;
  };
  const module: Record<string, jest.Mock> = {
    startDownload: jest.fn(async (params: DownloadRow) => {
      const row: DownloadRow = {
        status: 'running',
        bytesDownloaded: 0,
        totalBytes: 0,
        ...params,
        downloadId: params.downloadId ?? nextDownloadId(),
      };
      rows.set(row.downloadId, row);
      return row;
    }),
    cancelDownload: jest.fn(async (id: string) => {
      rows.delete(id);
    }),
    pauseDownload: jest.fn(async (id: string) => {
      const row = rows.get(id);
      if (!row) throw new Error('Download not found');
      rows.set(id, { ...row, status: 'paused' });
    }),
    resumeDownload: jest.fn(async (id: string) => {
      const row = rows.get(id);
      if (!row || row.status !== 'paused') throw new Error('Download is not paused');
      rows.set(id, { ...row, status: 'running' });
    }),
    // As Android's downloader answers: it resumes only a failed download it still has a record of.
    retryDownload: jest.fn(async (id: string) => {
      const row = rows.get(id);
      if (!row) throw new Error('Download not found');
      if (row.status !== 'failed') throw new Error('Download is not in a failed state');
      rows.set(id, { ...row, status: 'running' });
    }),
    getActiveDownloads: jest.fn(async () => [...rows.values()]),
    moveCompletedDownload: jest.fn(
      async (_id: string, target: string) => target,
    ),
    startProgressPolling: jest.fn(),
    stopProgressPolling: jest.fn(),
    requestNotificationPermission: jest.fn(),
    isBatteryOptimizationIgnored: jest.fn(async () => true),
    requestBatteryOptimizationIgnore: jest.fn(),
    excludePathFromBackup: jest.fn(async () => true),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  };
  // The phone records a failure before it announces it (WorkerDownload), which is what lets a retry resume it.
  const events: FakeEmitterHandle = {
    ...handle,
    emit: (event, payload) => {
      const row = event === 'DownloadError' ? rows.get((payload as DownloadRow | undefined)?.downloadId ?? '') : undefined;
      if (row) rows.set(row.downloadId, { ...row, status: 'failed' });
      handle.emit(event, payload);
    },
  };
  return {
    module,
    events,
    seedActive: row => rows.set(row.downloadId, { status: 'running', ...row }),
    active: () => [...rows.values()],
    simulateRelaunch: opts => {
      const survive = new Set(opts?.survive ?? []);
      [...rows.keys()].forEach(k => {
        if (!survive.has(k)) rows.delete(k);
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Fake: whisper.rn (STT). initWhisper returns a driveable CONTEXT. Realtime is the chat-mode
// hold-to-talk path: whisper.rn's RealtimeTranscriber (faked in jest.setup) delivers the live preview a
// slice at a time, and on stop the recording is transcribed (context.transcribe) for the final text, so
// the REAL whisperService → useWhisperTranscription → onTranscript → input wiring runs on top. The file
// pass is also the voice-mode path. Opt-in ({ whisper: true }); overrides the dumb global whisper.rn mock.
// ---------------------------------------------------------------------------

export interface WhisperFake {
  module: Record<string, jest.Mock>;
  /** The live realtime session decodes a slice: the preview the person sees while speaking. The final
   *  text comes from the recording on stop (setFileTranscript). Pass { noData: true } for a slice that
   *  decoded nothing. */
  emitRealtime(opts: {
    text?: string;
    sliceIndex?: number;
    recordingTime?: number;
    noData?: boolean;
  }): void;
  /** Set what the NEXT file transcription resolves with: a stopped recording, or the voice-mode path. */
  setFileTranscript(text: string): void;
  /** True once whisperService has started a realtime session (subscribe wired). */
  hasRealtimeSubscriber(): boolean;
  /** True while the realtime session is CAPTURING — from its start() until its stop(). Capture continues
   *  until explicitly stopped, so a leaked session (never stopped on navigate-away) reads true. The
   *  device-boundary residue for B11. */
  realtimeActive(): boolean;
  /** HOLD the next model load (initWhisper) open until releaseLoad() — the device-shaped load window a
   *  real ggml init has (seconds on device), so an in-flight tap-triggered load is observable. One-shot. */
  holdNextLoad(): void;
  /** Release a load held via holdNextLoad(). No-op if not held. */
  releaseLoad(): void;
  /** HOLD the next file transcription (the voice-mode path) open until releaseTranscription() - the
   *  seconds a real whisper pass over a recording takes on device. One-shot. */
  holdNextTranscription(): void;
  /** Release a transcription held via holdNextTranscription(). No-op if not held. */
  releaseTranscription(): void;
}

function makeWhisperFake(): WhisperFake {
  // whisper.rn's realtime sessions, from the jest.setup fake, in the registry whisperService runs in.
  const lastSession = () => {
    const sessions: any[] = require('whisper.rn/realtime-transcription/RealtimeTranscriber').__sessions;
    return sessions[sessions.length - 1];
  };
  let fileTranscript = 'Transcribed text';
  // Load hold: opens the in-flight model-load window a real (seconds-long) ggml init has.
  let loadHoldPending = false;
  let loadHoldRelease: (() => void) | null = null;
  // Transcription hold: the in-flight window of a real whisper pass over a recorded file.
  let transcriptionHoldPending = false;
  let transcriptionHoldRelease: (() => void) | null = null;
  const context: Record<string, jest.Mock> = {
    // Faithful to whisper.rn: transcribe(path, opts) returns { stop, promise }, the promise resolving to
    // { result, segments } — this is the method whisperService.transcribeFile (the voice-mode file path) drives.
    transcribe: jest.fn((_path: string) => {
      const text = fileTranscript;
      const held = transcriptionHoldPending
        ? new Promise<void>(res => { transcriptionHoldRelease = res; })
        : Promise.resolve();
      transcriptionHoldPending = false;
      return {
        stop: jest.fn(async () => {}),
        promise: held.then(() => ({
          result: text,
          segments: [{ text, t0: 0, t1: 100 }],
        })),
      };
    }),
    transcribeFile: jest.fn(async () => ({
      result: fileTranscript,
      segments: [{ text: fileTranscript, t0: 0, t1: 100 }],
    })),
    // whisper.rn's realtime transcriber decodes PCM slices through this.
    transcribeData: jest.fn(() => ({
      stop: jest.fn(async () => {}),
      promise: Promise.resolve({ result: '', segments: [] }),
    })),
    release: jest.fn(async () => {}),
    bench: jest.fn(async () => ''),
  };
  const module: Record<string, jest.Mock> = {
    initWhisper: jest.fn(async () => {
      // A scripted hold parks the caller INSIDE the native load — the real device's
      // in-flight window between the load intent and readiness — until releaseLoad().
      if (loadHoldPending) {
        loadHoldPending = false;
        await new Promise<void>(res => {
          loadHoldRelease = res;
        });
      }
      return context;
    }),
    releaseAllWhisper: jest.fn(async () => {}),
    // Some call sites read module-level too; mirror the context.
    transcribeFile: context.transcribeFile,
  };
  return {
    module,
    emitRealtime: ({ text, sliceIndex, recordingTime, noData }) => {
      const session = lastSession();
      if (!session?.active) return;
      session.emitSlice(noData ? undefined : text ?? '', sliceIndex ?? 0, recordingTime ?? 500);
    },
    setFileTranscript: t => {
      fileTranscript = t;
    },
    hasRealtimeSubscriber: () => !!lastSession()?.active,
    realtimeActive: () => !!lastSession()?.active,
    holdNextLoad: () => {
      loadHoldPending = true;
    },
    releaseLoad: () => {
      const f = loadHoldRelease;
      loadHoldRelease = null;
      f?.();
    },
    holdNextTranscription: () => {
      transcriptionHoldPending = true;
    },
    releaseTranscription: () => {
      const f = transcriptionHoldRelease;
      transcriptionHoldRelease = null;
      f?.();
    },
  };
}

// ---------------------------------------------------------------------------
// Fake: RAM sensor. DeviceMemoryModule.getMemoryInfo() (dynamic access in hardware.ts) +
// react-native-device-info.getTotalMemory. Seed exact device numbers; the REAL memoryBudget runs.
// ---------------------------------------------------------------------------

export interface RamProfile {
  platform: 'ios' | 'android';
  /** Total physical RAM in bytes. */
  totalBytes: number;
  /** Truly-free RAM right now, in bytes (os_proc_available). */
  availBytes: number;
  /** iOS only: pages the whole phone can still hand out (free + inactive + purgeable). Unset: not reported. */
  systemAvailBytes?: number;
}

export const GB = 1024 * 1024 * 1024;
export const MB = 1024 * 1024;

// ---------------------------------------------------------------------------
// Fake: react-native-fs — a stateful in-memory filesystem (the REAL device leaf we can't run in node).
// Replaces the dumb global jest.setup stub (exists→false / readDir→[]) so the real listing/scan/
// integrity/finalize logic runs against a true disk the test seeds. Opt-in (installNativeBoundary({fs}))
// so it never perturbs tests that don't touch the filesystem.
// ---------------------------------------------------------------------------

export type FsFake = NativeFileSystemBoundary;

// ---------------------------------------------------------------------------
// installNativeBoundary — seed the set, then freshly require services/stores on top.
// ---------------------------------------------------------------------------

export interface InstallOpts {
  /** RAM profile seeded at the DeviceMemoryModule + device-info leaf. */
  ram?: RamProfile;
  /** Replace the dumb global react-native-fs stub with a stateful in-memory filesystem. */
  fs?: boolean;
  /** Replace the global llama.rn stub with a scriptable context (boundary.llama.scriptCompletion). */
  llama?: boolean;
  /** GGUF chat_template exposed on the llama context's model.metadata — drives the REAL
   *  supportsNativeThinking (reasoning-delimiter detection). Omit for the reasoning-capable default;
   *  pass a marker-free template (e.g. Mistral's) to model a non-thinking model. */
  llamaChatTemplate?: string;
  /** GGUF header fields returned by the native metadata reader. */
  llamaModelInfo?: Record<string, unknown>;
  /** The projector starts: initMultimodal resolves true and the context reports vision support. */
  llamaVision?: boolean;
  /** An audio projector starts: initMultimodal resolves true and the context reports audio support. */
  llamaAudio?: boolean;
  /** Seed a stateful background-download native module (boundary.download). */
  download?: boolean;
  /** Replace the global whisper.rn stub with a driveable STT context (boundary.whisper). */
  whisper?: boolean;
  /** What react-native-device-info's getHardware() reports, e.g. 'qcom' for a Snapdragon (Adreno
   *  GPU), 'mt6989' for a MediaTek (Mali). Default: the global stub's 'unknown'. */
  deviceHardware?: string;
  /** The SoC model the native module reports (LocalDreamModule.getSoCModel), e.g. 'SM8650' for a
   *  Snapdragon 8 Gen 3, which carries a Hexagon NPU. Default: none. */
  socModel?: string;
}

export interface NativeBoundary {
  litert: LiteRTFake;
  /** Drive LiteRT native events (litert_token, litert_tool_call, litert_complete, …). */
  litertEvents: FakeEmitterHandle;
  /** Image diffusion native (LocalDream / CoreMLDiffusion). generateImage echoes the requested size. */
  diffusion: DiffusionFake;
  /** Stateful in-memory filesystem — present only when installed with { fs: true }. */
  fs?: FsFake;
  /** Scriptable llama.rn text engine — present only when installed with { llama: true }. */
  llama?: LlamaFake;
  /** Stateful background-download native — present only when installed with { download: true }. */
  download?: DownloadFake;
  /** Driveable whisper STT context — present only when installed with { whisper: true }. */
  whisper?: WhisperFake;
  /** Re-read RAM at the leaf mid-test (e.g. simulate OS pressure between a pre-check and the load). */
  setRam(profile: RamProfile): void;
  /** Fire the OS 'memoryWarning' AppState event the app's residency manager listens to (auto-eviction). */
  emitMemoryWarning(): void;
  /** Fire an OS AppState 'change' (e.g. 'active' when the person comes back from Settings). */
  emitAppStateChange(state: 'active' | 'background' | 'inactive'): void;
  /** What the OS answers when the app reads the microphone permission (no prompt). Default 'Granted'.
   *  'Unreadable' makes the read fail, as a native module error would. */
  setMicPermission(status: 'Granted' | 'Denied' | 'Undetermined' | 'Unreadable'): void;
  /** How many times the app asked the OS to open its Settings page. */
  settingsOpenedCount(): number;
}

/**
 * Seed NativeModules + npm-package handles for the given profile, BEFORE requiring services.
 * Call at the very top of a test body (after jest.resetModules is safe — this calls it), then
 * `require()` the screen/services you need so they capture the fakes.
 */
export function installNativeBoundary(opts: InstallOpts = {}): NativeBoundary {
  const ram: RamProfile = opts.ram ?? {
    platform: 'android',
    totalBytes: 12 * GB,
    availBytes: 8 * GB,
  };

  jest.resetModules();

  // A single emitter registry shared by every NativeEventEmitter built over our fake modules.
  const { add, handle } = makeEmitterRegistry();

  // LIVE process-memory state the RAM sensor reports from. Faithful to the device: releasing a model
  // context FREES memory (footprint drops, available rises), so the post-unload reclaim barrier
  // (memoryBudget.awaitMemoryReclaim) observes the drop and resolves — instead of timing out on a
  // frozen snapshot. A released llama context frees roughly a heavy model's worth (~3GB).
  const memState: { availBytes: number; footprintBytes: number; systemAvailBytes?: number } = {
    systemAvailBytes: ram.systemAvailBytes,
    availBytes: ram.availBytes,
    footprintBytes: ram.totalBytes - ram.availBytes,
  };
  const freeModelMemory = () => {
    const freed = Math.min(memState.footprintBytes, 3 * GB);
    memState.footprintBytes -= freed;
    memState.availBytes += freed;
    if (memState.systemAvailBytes !== undefined) memState.systemAvailBytes += freed;
  };

  const litert = makeLiteRTFake(handle);
  const downloadFake = opts.download ? makeDownloadFake(handle) : undefined;

  // Stateful FS: override the dumb global react-native-fs stub BEFORE any service requires it.
  const fsFake = opts.fs ? createNativeFileSystemBoundary() : undefined;
  if (fsFake) jest.doMock('react-native-fs', () => fsFake.module);

  // Diffusion writes its rendered PNG to the (memfs) disk when fs is present, like the native module.
  const diffusion = makeDiffusionFake(fsFake);

  // Scriptable llama.rn: override the global stub so completion output is under test control.
  const llamaFake = opts.llama
    ? makeLlamaFake(freeModelMemory, opts.llamaChatTemplate, opts.llamaModelInfo, fsFake, opts.llamaVision, opts.llamaAudio, opts.socModel)
    : undefined;
  if (llamaFake) jest.doMock('llama.rn', () => llamaFake.module);

  // Driveable whisper.rn: override the global stub so realtime/file transcription is under test control.
  const whisperFake = opts.whisper ? makeWhisperFake() : undefined;
  if (whisperFake) jest.doMock('whisper.rn', () => whisperFake.module);

  const RN = require('react-native');
  RN.NativeModules.OgaiLiteRt = litert.module;
  // Both platform names point at the same fake; localDreamGenerator's Platform.select picks one.
  RN.NativeModules.LocalDreamModule = diffusion.module;
  RN.NativeModules.CoreMLDiffusionModule = diffusion.module;
  // The video player's commands (seek, pause, volume) go to the native player: they resolve, and the
  // player's props (paused, muted) stay observable.
  RN.NativeModules.VideoManager = new Proxy({}, { get: () => jest.fn(() => Promise.resolve()) });
  // The system share sheet: what was handed to it (a file path and its type).
  RN.NativeModules.MediaShareModule = { shareFile: jest.fn(async () => true) };
  // The film module (pro/native/film: OffgridFilm) ships in every build. A test that installs the full
  // engine fake (nativeVideoEngine) replaces this one. Here, as on the device, frameAt (the content
  // safety check's sampler) reads a frame only from a clip on the disk; there is no film joining, and
  // lastFrame finds nothing, so thumbnails stay as they were.
  const filmError = (code: string, message: string) => Object.assign(new Error(message), { code });
  RN.NativeModules.OffgridFilm = {
    addListener: () => undefined,
    removeListeners: () => undefined,
    beginSession: async () => null,
    updateSession: async () => null,
    endSession: async () => null,
    cancel: async () => null,
    notifyReady: async () => null,
    askToNotify: async () => true,
    compose: async () => {
      throw filmError('FILM_FAILED', 'This build cannot join films yet.');
    },
    lastFrame: async () => {
      throw filmError('FILM_FRAME', 'The operation could not be completed.');
    },
    frameAt: async (videoPath: string, _fraction: number, outputPath: string) => {
      if (!(await require('react-native-fs').exists(videoPath)))
        throw filmError('FILM_FRAME', 'The operation could not be completed.');
      fsFake?.seedFile(outputPath, 4096);
      return outputPath;
    },
  };
  // OGAI-E's own native module: what the OS says about the phone, for its chip rules. One phone, one chip: a test
  // that gives LiteRT a Pixel's NPU has a Pixel here too.
  const soc = async () => {
    const socModel: string = opts.socModel ?? (await litert.module.getNpuSupport()).soc ?? '';
    const maker = Object.entries({ QTI: /^SM/, Google: /^Tensor/ }).find(([, named]) => named.test(socModel))?.[0];
    return { socModel, socManufacturer: maker ?? '' };
  };
  RN.NativeModules.OgaiDevice = {
    identity: async () => ({
      os: ram.platform,
      ...(ram.platform === 'android'
        ? { ...(await soc()), hardware: await require('react-native-device-info').getHardware() }
        : {}),
      totalMemoryBytes: ram.totalBytes,
    }),
  };
  if (opts.socModel) {
    const socModel = opts.socModel;
    diffusion.module.getSoCModel = jest.fn(async () => socModel);
  }
  if (downloadFake)
    RN.NativeModules.DownloadManagerModule = downloadFake.module;
  let micPermission: 'Granted' | 'Denied' | 'Undetermined' | 'Unreadable' = 'Granted';
  // Mic permission is a device boundary: whisper STT refuses to start recording without RECORD_AUDIO
  // granted (whisperService.requestPermissions → PermissionsAndroid.request). Grant it when whisper is
  // installed so the real STT flow runs; the default jest PermissionsAndroid returns undefined (= denied).
  // The answer follows the permission the test set (setMicPermission): granted stays granted, and
  // anything else answers as a "Don't ask again" denial, the case Android reads back as Undetermined.
  if (whisperFake && RN.PermissionsAndroid) {
    RN.PermissionsAndroid.request = () =>
      Promise.resolve(
        micPermission === 'Granted'
          ? RN.PermissionsAndroid.RESULTS?.GRANTED ?? 'granted'
          : RN.PermissionsAndroid.RESULTS?.NEVER_ASK_AGAIN ?? 'never_ask_again',
      );
    RN.PermissionsAndroid.check = () => Promise.resolve(micPermission === 'Granted');
  }
  RN.NativeModules.DeviceMemoryModule = {
    // Live read from memState so a context release (freeModelMemory) is reflected — the reclaim barrier
    // must be able to SEE the footprint drop, exactly as it does on device.
    getMemoryInfo: jest.fn(async () => ({
      processAvailableBytes: memState.availBytes,
      ...(memState.systemAvailBytes === undefined ? {} : { systemAvailableBytes: memState.systemAvailBytes }),
      footprintBytes: memState.footprintBytes,
    })),
  };
  Object.defineProperty(RN.Platform, 'OS', {
    value: ram.platform,
    configurable: true,
  });
  // OS version leaf: a supported device (Android API 34 / iOS 17). Engines gate feature support on
  // Platform.Version (e.g. Kokoro TTS requires Android >= 26 / iOS >= 17); default undefined reads as
  // unsupported, so seed a real supported version.
  Object.defineProperty(RN.Platform, 'Version', {
    value: ram.platform === 'android' ? 34 : '17.0',
    configurable: true,
  });

  // NativeEventEmitter is constructed over the fake module; route its listeners through our registry
  // so the test can drive native events. Use defineProperty (a plain assignment can silently no-op —
  // the react-native namespace export is read-only), the same override trick used for Platform.OS.
  Object.defineProperty(RN, 'NativeEventEmitter', {
    configurable: true,
    value: function FakeNativeEventEmitter() {
      return {
        addListener: (event: string, cb: Listener) => add(event, cb),
        removeAllListeners: () => {},
      };
    },
  });

  // AppState capture: modelResidencyManager's constructor registers a REAL
  // AppState.addEventListener('memoryWarning', …) to reclaim idle sidecars on OS memory pressure. The RN jest
  // mock swallows the callback, so replace AppState with a capturing emitter and expose emitMemoryWarning()
  // to fire the OS memory-warning faithfully (OS event → the app's real listener → real handleMemoryWarning).
  const appState = makeEmitterRegistry();

  // Microphone permission leaf: react-native-audio-api reads the OS record permission without a
  // prompt. Stateful so a test can deny it, then grant it as if from Settings.
  require('react-native-audio-api').AudioManager.checkRecordingPermissions = () =>
    micPermission === 'Unreadable'
      ? Promise.reject(new Error('record permission unavailable'))
      : Promise.resolve(micPermission);
  // Settings leaf: Linking.openSettings hands off to the OS; count the hand-offs.
  let settingsOpened = 0;
  RN.Linking.openSettings = () => {
    settingsOpened += 1;
    return Promise.resolve();
  };

  Object.defineProperty(RN, 'AppState', {
    configurable: true,
    value: {
      addEventListener: (event: string, cb: Listener) =>
        appState.add(event, cb),
      removeEventListener: () => {},
      currentState: 'active',
    },
  });

  // react-native-device-info total-memory leaf (npm package, already jest.mock-ed in jest.setup).

  const DeviceInfo = require('react-native-device-info');
  (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(ram.totalBytes);
  (DeviceInfo.getUsedMemory as jest.Mock).mockResolvedValue(
    ram.totalBytes - ram.availBytes,
  );
  if (opts.deviceHardware)
    (DeviceInfo.getHardware as jest.Mock).mockResolvedValue(opts.deviceHardware);

  const setRam = (profile: RamProfile) => {
    memState.availBytes = profile.availBytes;
    memState.systemAvailBytes = profile.systemAvailBytes;
    memState.footprintBytes = profile.totalBytes - profile.availBytes;
    (DeviceInfo.getTotalMemory as jest.Mock).mockResolvedValue(
      profile.totalBytes,
    );
    Object.defineProperty(RN.Platform, 'OS', {
      value: profile.platform,
      configurable: true,
    });
    Object.defineProperty(RN.Platform, 'Version', {
      value: profile.platform === 'android' ? 34 : '17.0',
      configurable: true,
    });
  };

  return {
    litert,
    litertEvents: handle,
    diffusion,
    fs: fsFake,
    llama: llamaFake,
    download: downloadFake,
    whisper: whisperFake,
    setRam,
    emitMemoryWarning: () => appState.handle.emit('memoryWarning'),
    emitAppStateChange: state => {
      // The native engine meets the OS change first (the GPU refuses work at once); JS hears it after.
      llamaFake?.osAppStateChanged(state);
      RN.AppState.currentState = state; // React Native updates it before its listeners hear the change.
      appState.handle.emit('change', state);
    },
    setMicPermission: status => {
      micPermission = status;
    },
    settingsOpenedCount: () => settingsOpened,
  };
}
