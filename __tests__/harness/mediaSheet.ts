type Rtl = Pick<typeof import('@testing-library/react-native'), 'fireEvent' | 'waitFor'>;
type View = ReturnType<typeof import('@testing-library/react-native')['render']>;

/** Tap the chat header's media icon: what is being made, and what failed, is in the sheet it opens. */
export async function openMediaSheet(view: View, rtl: Rtl): Promise<void> {
  if (view.queryByTestId('media-jobs-sheet')) return;
  rtl.fireEvent.press(await rtl.waitFor(() => view.getByTestId('media-jobs-icon'), { timeout: 15_000 }));
  await rtl.waitFor(() => view.getByTestId('media-jobs-sheet'));
}
