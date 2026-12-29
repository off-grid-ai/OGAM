/**
 * UI integration GUARDS — memory OOM-avoidance via the image-gen path + ModelFailureCard.
 *
 * You can't test a SIGKILL; you test that the app AVOIDS it. These drive the REAL imageGenerationService
 * with an image model that cannot fit the seeded RAM — the REAL modelResidencyManager + memoryBudget
 * decide — and assert the user sees the graceful "Not enough memory" card (with a "Load Anyway"
 * affordance), never a silent proceed-to-crash. Only native leaves are faked (diffusion + RAM); a CoreML
 * model skips the mnn/qnn integrity gate so no filesystem is needed.
 *
 * These are GREEN regression guards, not red bugs: they lock in the correct avoidance so a future change
 * can't silently drop the guard or admit an unfittable load. (The RED over-admit/over-refuse edge cases
 * M3/M4/M5 are text-model gate-verdict bugs, reproduced in budgetRedflow.test.ts.)
 */
import { installNativeBoundary, GB, MB, requireRTL } from '../../harness/nativeBoundary';
import { createONNXImageModel } from '../../utils/factories';

async function setup(ram: { platform: 'ios' | 'android'; totalBytes: number; availBytes: number }, modelSizeBytes: number) {
  const boundary = installNativeBoundary({ ram });
  void boundary;
   
  const React = require('react');
  const { render } = requireRTL();
  const { imageGenerationService } = require('../../../src/services/imageGenerationService');
  const { hardwareService } = require('../../../src/services/hardware');
  const { useAppStore } = require('../../../src/stores');
  const { ModelFailureCard } = require('../../../src/components/ModelFailureCard');
   

  // CoreML backend → activeModelService skips the mnn/qnn integrity (FS) gate, straight to the memory gate.
  const model = createONNXImageModel({ id: 'sd', name: 'Big SD', modelPath: '/models/big', backend: 'coreml' as never, size: modelSizeBytes });
  useAppStore.setState({ downloadedImageModels: [model], activeImageModelId: 'sd' });
  useAppStore.getState().updateSettings({ imageThreads: 4, imageUseOpenCL: false, enhanceImagePrompts: false });

  await hardwareService.refreshMemoryInfo(); // pull seeded RAM into the cache the real gate reads
  return { React, render, imageGenerationService, ModelFailureCard };
}

describe('memory OOM-avoidance — image gen + ModelFailureCard (guards)', () => {
  it('does not use the 1GB minimum budget to admit a small dirty model at critically low RAM', async () => {
    const t = await setup({ platform: 'android', totalBytes: 12 * GB, availBytes: 100 * MB }, 200 * MB);
    const result = await t.imageGenerationService.generateImage({ prompt: 'a cat' });
    expect(result).toBeNull();

    const view = t.render(t.React.createElement(t.ModelFailureCard, { media: true }));
    expect(view.getByText('Image model: Not enough memory')).toBeTruthy();
  });

  it('refuses an unfittable load and shows the "Not enough memory" card + Load Anyway', async () => {
    const t = await setup({ platform: 'ios', totalBytes: 6 * GB, availBytes: 300 * MB }, 8 * GB);
    const result = await t.imageGenerationService.generateImage({ prompt: 'a cat' });
    expect(result).toBeNull(); // refused, not generated

    const view = t.render(t.React.createElement(t.ModelFailureCard, { media: true }));
    // The graceful surface the user sees instead of a crash: the failure card + a Load Anyway escape hatch.
    expect(view.getByTestId('model-failure-load-anyway-image')).toBeTruthy();
    expect(view.getByText('Image model: Not enough memory')).toBeTruthy();
    expect(view.queryByText(/Free up space/)).not.toBeNull();
  });

  it('under "Load Anyway" (override), the budget gate no longer refuses — never a terminal dead-end', async () => {
    const t = await setup({ platform: 'android', totalBytes: 12 * GB, availBytes: 665 * MB }, 8 * GB);
    await t.imageGenerationService.generateImage({ prompt: 'a cat' });                 // 1st attempt: refused (overridable)
    // The Load Anyway button dismisses the refusal card, THEN re-runs with override — replicate that
    // dismiss so we isolate whether the OVERRIDE attempt itself produces a fresh memory refusal.
    require('../../../src/stores/modelFailureStore').useModelFailureStore.getState().clear();
    await t.imageGenerationService.generateImage({ prompt: 'a cat' }, { override: true }); // Load Anyway

    // Load Anyway is unconditional: makeRoomFor under override always fits (no survival floor), so the
    // budget stops refusing — the user is NEVER dead-ended at "we evicted everything and there's STILL
    // no memory". After the override attempt the memory-refusal card is gone (the gate admitted the load).
    // Whether the forced 8GB dirty load then survives on the physical device is the native OOM outcome —
    // an on-device run, not something the in-Node fake can honestly assert.
    const view = t.render(t.React.createElement(t.ModelFailureCard, { media: true }));
    expect(view.queryByText('Image model: Not enough memory')).toBeNull();
  });
});
