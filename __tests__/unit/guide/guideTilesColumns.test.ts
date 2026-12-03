/**
 * The picture tiles choose their columns from the space they are given, so the pictures fill their
 * tiles: a tall narrow column stacks them, a wide short band lines them up, and no grid is lopsided.
 */
import { columnsForSpace } from '../../../src/screens/GuideScreen/GuideTiles';

describe('columnsForSpace', () => {
  it('lays four pictures two by two in a roughly square space', () => {
    expect(columnsForSpace(4, 1000, 900)).toBe(2);
  });

  it('lines four pictures up across a wide short band', () => {
    expect(columnsForSpace(4, 1000, 320)).toBe(4);
  });

  it('stacks pictures in a tall narrow column', () => {
    expect(columnsForSpace(3, 300, 1200)).toBe(1);
  });

  it('never leaves a last row more than half empty', () => {
    // Three across would leave one picture alone on a row of three.
    expect(columnsForSpace(4, 660, 470)).not.toBe(3);
  });

  it('falls back to the fixed layout before the space is measured', () => {
    expect(columnsForSpace(4, 0, 0)).toBe(2);
    expect(columnsForSpace(3, 0, 0)).toBe(3);
  });
});
