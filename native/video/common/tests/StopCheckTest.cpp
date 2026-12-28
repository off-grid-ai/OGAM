// g++ -std=c++17 -o /tmp/t native/video/common/tests/StopCheckTest.cpp && /tmp/t
#include "../StopCheck.hpp"
#include <cstdio>

static int failures = 0;
static void expect(bool ok, const char *what) {
  if (!ok) { std::printf("FAIL %s\n", what); ++failures; }
}

// Runs a graph the way ggml_backend_sched does with an eval callback; returns the operations it computed.
static int run(StopCheck &check, std::atomic_bool &cancelled, int operations, int stopAt) {
  int computed = 0;
  for (int i = 0; i < operations; ++i) {
    bool pause = check(true);
    while (!pause && i < operations - 1) { ++i; pause = check(true); }
    computed = i + 1;
    if (computed > stopAt) cancelled.store(true);
    if (pause && !check(false)) break;
  }
  return computed;
}

int main() {
  std::atomic_bool cancelled{false};
  StopCheck going{cancelled};
  expect(run(going, cancelled, 2500, 1 << 30) == 2500, "a clip nobody stops runs every operation");
  StopCheck stopped{cancelled};
  const int computed = run(stopped, cancelled, 2500, 1000);
  expect(computed > 1000 && computed <= 1000 + 2 * StopCheck::operationsBetweenPauses, "a stop lands within a few operations");
  StopCheck late{cancelled};
  expect(run(late, cancelled, 2500, 1 << 30) == 1, "a clip that is already stopped does not run on");
  if (failures) return 1;
  std::printf("StopCheckTest: all passed\n");
  return 0;
}
