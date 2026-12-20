/**
 * Home's order: your chats and picks come first, and "What you can do" (the feature grid) sits at the
 * bottom of Home, since chatting is the main thing (Mac, 2026-12-20; it led Home before). The real App on
 * Home with picks made in onboarding.
 */
import { launchApp, restoreBuildFlavor, type AnalyticsApp } from '../../harness/analyticsApp';

jest.unmock('@react-navigation/native');

let app: AnalyticsApp | null = null;
afterEach(async () => {
  app?.view.unmount();
  app?.endpoint.restore();
  app = null;
  restoreBuildFlavor();
});

it('your picks come first and the feature grid closes Home', async () => {
  app = await launchApp({
    release: false,
    returningUser: true,
    // What onboarding left on disk: done, with Chat picked.
    beforeApp: () => {
      const storage = require('@react-native-async-storage/async-storage');
      storage.setItem(
        'local-llm-app-storage',
        JSON.stringify({
          state: { hasCompletedOnboarding: true, checklistDismissed: true, onboardingPicks: { groups: ['chat'], parts: ['chat'] } },
          version: 0,
        }),
      );
    },
  });
  const { view } = app;
  await view.findByTestId('home-screen');
  await view.findByTestId('home-picks');
  const order = view.UNSAFE_root
    .findAll(
      node =>
        typeof node.type === 'string' &&
        ['feature-showcase', 'home-picks', 'home-links'].includes(node.props.testID),
    )
    .map(node => node.props.testID);
  // The grid comes after everything else on Home, the links group included.
  expect(order[order.length - 1]).toBe('feature-showcase');
  expect(order.indexOf('home-picks')).toBe(0);
});
