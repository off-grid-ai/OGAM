import { TYPOGRAPHY as TOKENS } from '@offgrid/design';
import { Platform } from 'react-native';

const load = (os: 'ios' | 'android') => {
  let type: typeof TOKENS = TOKENS;
  jest.isolateModules(() => {
    const native = require('react-native');
    const was = native.Platform.OS;
    native.Platform.OS = os;
    type = require('../../../src/constants').TYPOGRAPHY;
    native.Platform.OS = was;
  });
  return type;
};

describe('type tokens', () => {
  const was = Platform.OS;
  afterEach(() => { Platform.OS = was; });

  it('no heading is tightened on Android, where tightened Hindi broke onto a second line', () => {
    const type = load('android');
    for (const [name, style] of Object.entries(TOKENS)) {
      const mine = type[name as keyof typeof TOKENS];
      expect({ name, spacing: 'letterSpacing' in mine ? Number(mine.letterSpacing) : 0 })
        .toEqual({ name, spacing: Math.max(0, 'letterSpacing' in style ? Number(style.letterSpacing) : 0) });
      expect({ ...mine, letterSpacing: 0 }).toEqual({ ...style, letterSpacing: 0 });
    }
  });

  it('iPhone keeps the design tokens as they are', () => {
    expect(load('ios')).toEqual(TOKENS);
  });
});
