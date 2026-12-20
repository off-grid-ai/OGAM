/** One failure card per kind of model in each chat; another chat's card stays with its chat. */
import { useModelFailureStore } from '../../../src/stores/modelFailureStore';

const failure = (id: string, conversationId?: string | null) =>
  ({ id, modelType: 'image', message: id, severity: 'error', conversationId }) as any;

describe('modelFailureStore.report', () => {
  beforeEach(() => useModelFailureStore.getState().clear());

  it("keeps chat A's picture failure when chat B reports one", () => {
    useModelFailureStore.getState().report(failure('a', 'chat-a'));
    useModelFailureStore.getState().report(failure('b', 'chat-b'));
    expect(useModelFailureStore.getState().failures.map(f => f.id)).toEqual(['a', 'b']);
  });

  it('replaces the earlier failure of the same kind in the same chat, and a chat-less one likewise', () => {
    useModelFailureStore.getState().report(failure('a1', 'chat-a'));
    useModelFailureStore.getState().report(failure('a2', 'chat-a'));
    useModelFailureStore.getState().report(failure('g1'));
    useModelFailureStore.getState().report(failure('g2', null));
    expect(useModelFailureStore.getState().failures.map(f => f.id)).toEqual(['a2', 'g2']);
  });
});
