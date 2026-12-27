/**
 * A dev build keeps a copy of what the safety check blocked, so the cause can be looked at; a
 * release build keeps nothing. Only the react-native-fs native boundary is faked (jest.setup).
 */
import RNFS from 'react-native-fs';
import { BLOCKED_REVIEW_DIR, keepBlockedForReview } from '../../../../src/services/contentSafety';

afterEach(() => jest.clearAllMocks());

describe('keepBlockedForReview', () => {
  it('keeps a copy named with its score in a dev build', async () => {
    const kept = await keepBlockedForReview('/caches/clip-check-1-2.png', 0.7031, true);
    expect(kept).toMatch(new RegExp(`^${BLOCKED_REVIEW_DIR}/\\d+-nsfw0\\.703-clip-check-1-2\\.png$`));
    expect(RNFS.mkdir).toHaveBeenCalledWith(BLOCKED_REVIEW_DIR);
    expect(RNFS.copyFile).toHaveBeenCalledWith('/caches/clip-check-1-2.png', kept);
  });

  it('names a failed check "na"', async () => {
    await expect(keepBlockedForReview('/x/a.png', null, true)).resolves.toMatch(/-nsfwna-a\.png$/);
  });

  it('keeps nothing in a release build', async () => {
    await expect(keepBlockedForReview('/x/a.png', 0.9, false)).resolves.toBeNull();
    expect(RNFS.copyFile).not.toHaveBeenCalled();
  });

  it('never throws when the copy fails', async () => {
    (RNFS.copyFile as jest.Mock).mockRejectedValueOnce(new Error('disk full'));
    await expect(keepBlockedForReview('/x/a.png', 0.9, true)).resolves.toBeNull();
  });
});
