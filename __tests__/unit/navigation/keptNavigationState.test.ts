import { stateForRemount } from '../../../src/navigation/keptNavigationState';

describe('stateForRemount', () => {
  it('keeps nothing when nothing was kept', () => {
    expect(stateForRemount(undefined)).toBeUndefined();
  });

  it('drops the one-time nested navigate params at every level, and keeps your own params', () => {
    const kept = {
      index: 0,
      routes: [{
        name: 'Main',
        params: { screen: 'ModelsTab', params: { initialTab: 'voice' }, from: 'home' },
        state: {
          index: 0,
          routes: [
            { name: 'Inner', params: { screen: 'Deep', initial: false }, state: { index: 0, routes: [{ name: 'Deep' }] } },
            { name: 'NoParams', state: { index: 0, routes: [{ name: 'X', params: { screen: 'kept: no state' } }] } },
          ],
        },
      }],
    } as any;
    const out = stateForRemount(kept) as any;
    expect(out.routes[0].params).toEqual({ from: 'home' });
    expect(out.routes[0].state.routes[0].params).toBeUndefined();
    expect(out.routes[0].state.routes[0].state.routes[0]).toEqual({ name: 'Deep' });
    expect(out.routes[0].state.routes[1].params).toBeUndefined();
    // A route with no state of its own still needs its params to open where it was sent.
    expect(out.routes[0].state.routes[1].state.routes[0].params).toEqual({ screen: 'kept: no state' });
    expect(kept.routes[0].params.screen).toBe('ModelsTab');
  });
});
