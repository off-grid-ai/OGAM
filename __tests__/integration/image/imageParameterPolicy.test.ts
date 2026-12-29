import { standardImageModelDefaults } from '@offgrid/models';
import { resolveMobileImageParameters } from '../../../src/services/imageParameterPolicy';

describe('shared image parameter policy at the Mobile generation boundary', () => {
  const model = {
    id: 'dreamshaperv8_npu_min',
    name: 'Dream Shaper V8 (NPU non-flagship)',
  };

  it('an sd.cpp model uses its own values, not the native engines\' global ones', () => {
    const lightning = { id: 'realvisxl-lightning', name: 'RealVisXL v5.0 Lightning (Light)', backend: 'sd' };
    const global = { imageSteps: 50, imageGuidanceScale: 7.5, imageWidth: 512 };
    // Its shared defaults (a few-step Lightning model, as on Desktop), however the global steps are set.
    const own = standardImageModelDefaults(lightning.name);
    expect(own.fewStep).toBe(true);
    expect(resolveMobileImageParameters(lightning, global)).toEqual({
      steps: own.defaultSteps,
      guidanceScale: own.defaultCfg,
      size: own.defaultSize,
    });
    expect(own.defaultSteps).toBeLessThan(global.imageSteps);
    // Its own override, when the person set one for it.
    expect(
      resolveMobileImageParameters(lightning, {
        ...global,
        imageParameterOverrides: { [lightning.id]: { steps: 6, cfgScale: 3, size: 512 } },
      }),
    ).toEqual({ steps: 6, guidanceScale: 3, size: 512 });
  });

  it.each([
    ['realisticvisionhyper_npu_8gen2', 'Realistic Vision Hyper (NPU 8gen2)', 'qnn'],
    ['hyperspirev5_npu_min', 'Hyper Spire V5 (NPU non-flagship)', 'qnn'],
    ['sd-turbo', 'SD Turbo', 'mnn'],
    ['sd-turbo', 'SD Turbo', 'coreml'],
  ])('a few-step model on a native engine draws as it always did until its new numbers are looked at: %s on %s %s', (id, name, backend) => {
    // 28 is the new family default, which nobody picked; 50 is the old one.
    for (const imageSteps of [28, 50, undefined]) {
      expect(resolveMobileImageParameters({ id, name, backend }, { imageSteps, imageGuidanceScale: 7.5, imageWidth: 384 }))
        .toEqual({ steps: 50, guidanceScale: 7.5, size: 384 });
    }
    // A number the person picked for every model still counts.
    expect(resolveMobileImageParameters({ id, name, backend }, { imageSteps: 20, imageGuidanceScale: 5 })).toMatchObject({ steps: 20, guidanceScale: 5 });
    // The person's own number for this model still wins.
    expect(resolveMobileImageParameters({ id, name, backend }, { imageSteps: 28, imageParameterOverrides: { [id]: { steps: 6 } } }).steps).toBe(6);
  });

  it.each(['Absolute Reality (GPU)', 'Dream Shaper V8 (NPU 8gen2)', 'SD 1.5 Palettized'])('%s keeps the shared global steps', name => {
    expect(resolveMobileImageParameters({ id: name, name, backend: 'qnn' }, { imageSteps: 35, imageGuidanceScale: 6 })).toMatchObject({ steps: 35, guidanceScale: 6 });
  });

  it('keeps a native image pack within its fixed 512 size', () => {
    expect(
      resolveMobileImageParameters({ ...model, backend: 'mnn' }, {
        imageSteps: 42,
        imageGuidanceScale: 5.5,
        imageWidth: 768,
      }),
    ).toEqual({ steps: 42, guidanceScale: 5.5, size: 512 });
  });

  it('lets an explicit request win and falls back from damaged persisted values', () => {
    expect(
      resolveMobileImageParameters(
        model,
        { imageSteps: 0, imageGuidanceScale: Number.NaN, imageWidth: 64 },
        { steps: 12, guidanceScale: 4 },
      ),
    ).toEqual({ steps: 12, guidanceScale: 4, size: 256 });
  });
});
