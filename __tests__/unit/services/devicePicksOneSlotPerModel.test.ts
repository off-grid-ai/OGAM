/**
 * A model takes one pick slot at most. The catalog can carry a lighter build of a model under its
 * own id (Qwen 3.8 27B Q3 beside Qwen 3.8 27B); both name the same source model, and the shared
 * picking rule keeps the best build of each. Runs over the bundled catalog and the shared rule.
 */
import { CATALOG } from '@offgrid/models';
import { devicePicks } from '../../../src/services/devicePicks';

const sourceOf = (id: string) => CATALOG.find(entry => entry.id === id)?.sourceModelId ?? id;

describe('device picks', () => {
  it.each([8, 12, 16, 24, 32, 36, 48, 64])('give one slot per model on a %i GB phone', ramGB => {
    const sources = devicePicks(ramGB).map(pick => sourceOf(pick.model.id));
    expect(new Set(sources).size).toBe(sources.length);
  });
});
