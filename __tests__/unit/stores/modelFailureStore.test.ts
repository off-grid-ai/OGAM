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

describe('reportModelFailure and clearModelFailure', () => {
  const { reportModelFailure, clearModelFailure } = require('../../../src/services/modelFailureHandler');
  beforeEach(() => useModelFailureStore.getState().clear());

  it("closing chat B's picture card leaves chat A's", () => {
    reportModelFailure('image', new Error('a failed'), { conversationId: 'chat-a' });
    const b = reportModelFailure('image', new Error('b failed'), { conversationId: 'chat-b' });
    useModelFailureStore.getState().dismiss(b.id);
    expect(useModelFailureStore.getState().failures.map(f => f.conversationId)).toEqual(['chat-a']);
  });

  it('a retry that succeeds clears every card of its kind, and only that kind', () => {
    reportModelFailure('image', new Error('a'), { conversationId: 'chat-a' });
    reportModelFailure('image', new Error('b'), { conversationId: 'chat-b' });
    reportModelFailure('text', new Error('t'));
    clearModelFailure('image');
    expect(useModelFailureStore.getState().failures.map(f => f.modelType)).toEqual(['text']);
  });
});
