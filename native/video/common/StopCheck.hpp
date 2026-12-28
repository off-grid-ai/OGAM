#pragma once
// Lets Stop end a clip in the middle of a step. Pure (no ggml calls) so it can be tested on its own:
// native/video/common/tests/StopCheckTest.cpp.
#include <atomic>

// The engine looked at Stop only between steps. A step of a phone clip takes 90 seconds or more, and 24 minutes
// at 121 frames on a OnePlus Nord 5 (28 Dec 2026), so a stopped clip kept the phone busy that long. The engine
// asks this before each operation whether to pause there (`ask`), and after a pause whether to go on. A clip
// halted this way fails its step, so no half-made step is saved for a resume.
struct StopCheck {
  // Few enough operations that a stop lands in seconds, enough that the pauses cost no speed.
  static constexpr int operationsBetweenPauses = 32;
  const std::atomic_bool &cancelled;
  int operations = 0;

  bool operator()(bool ask) {
    if (!ask) return !cancelled.load();
    return cancelled.load() || ++operations % operationsBetweenPauses == 0;
  }
};
