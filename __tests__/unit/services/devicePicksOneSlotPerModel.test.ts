/**
 * A model takes one pick slot at most. The catalog can carry a lighter build of a model under its
 * own id (Qwen 3.8 27B Q3 beside Qwen 3.8 27B); both name the same source model, and the shared
 * picking rule keeps the best build of each. Runs over the bundled catalog and the shared rule.
 */
import { CATALOG, isSplitGgufPart } from '@offgrid/models';
import { devicePicks } from '../../../src/services/devicePicks';
import { RECOMMENDED_MODELS } from '../../../src/constants/models';

const sourceOf = (id: string) => CATALOG.find(entry => entry.id === id)?.sourceModelId ?? id;

describe('device picks', () => {
  it.each([8, 12, 16, 24, 32, 36, 48, 64])('give one slot per model on a %i GB phone', ramGB => {
    const sources = devicePicks(ramGB).map(pick => sourceOf(pick.model.id));
    expect(new Set(sources).size).toBe(sources.length);
  });

  it('never offer a model split into parts, which the phone cannot download whole', () => {
    const split = CATALOG.filter(entry => entry.files.some(file => isSplitGgufPart(file.name))).map(entry => entry.id);
    expect(split.length).toBeGreaterThan(0);
    const offered = [8, 12, 16, 24, 64].flatMap(ramGB => devicePicks(ramGB).map(pick => pick.model.id));
    expect([...offered, ...RECOMMENDED_MODELS.map(model => model.id)].filter(id => split.includes(id))).toEqual([]);
  });
});
