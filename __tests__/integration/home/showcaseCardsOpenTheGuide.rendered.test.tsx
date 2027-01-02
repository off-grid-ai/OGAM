/**
 * Home's feature grid: every card opens its feature's page in the info guide, whether it is free, Pro or
 * on the computer, and that page's button goes on from there. The private cloud card opens its offer page.
 *
 * The real App on Home. The OS's link opener (Linking.openURL) is the device boundary: the test
 * records the URL the app hands it.
 */
import { launchApp, restoreBuildFlavor, type AnalyticsApp } from '../../harness/analyticsApp';
import { websiteReach } from '../../harness/websiteReach';

jest.unmock('@react-navigation/native');

let app: AnalyticsApp | null = null;
let undoReach = (): void => undefined;
afterEach(async () => {
  undoReach();
  app?.view.unmount();
  app?.endpoint.restore();
  app = null;
  restoreBuildFlavor();
});

it('every kind of card opens its page in the guide, whose button goes on from there', async () => {
  // A store build without a licence: Pro is off (a dev build unlocks Pro, so the Pro card would open video).
  app = await launchApp({ release: true, returningUser: true });
  // Our site answers, so the sheets open.
  undoReach = websiteReach(true);
  const { view, rtl } = app;
  await view.findByTestId('home-screen');
  const { Linking } = require('react-native');
  const opened: string[] = [];
  Linking.openURL = async (url: string) => { opened.push(url); };

  const back = async () => {
    rtl.fireEvent.press(view.getByLabelText('Back'));
    await rtl.waitFor(() => expect(view.queryByTestId('guide-topic-screen')).toBeNull());
  };

  // Home shows six cards; See all opens the rest in place, as a person would.
  rtl.fireEvent.press(await view.findByTestId('feature-showcase-see-all'));
  // Something on the computer: its page first, then the computer app's page from the button.
  rtl.fireEvent.press(await view.findByTestId('feature-showcase-mac-models'));
  await view.findByTestId('guide-topic-screen');
  expect(opened).toHaveLength(0);
  rtl.fireEvent.press(view.getByTestId('guide-topic-action'));
  await rtl.waitFor(() => expect(opened).toHaveLength(1));
  expect(opened[0]).toMatch(/^https:\/\/getoffgridai\.co\/desktop\?/);
  await back();

  // A free feature on this phone.
  rtl.fireEvent.press(view.getByTestId('feature-showcase-documents'));
  expect(await view.findByText('Open Projects')).toBeTruthy();
  await back();

  // The private cloud card opens its offer page, tagged as coming from Home.
  rtl.fireEvent.press(view.getByTestId('feature-showcase-boost'));
  await rtl.waitFor(() => expect(opened).toHaveLength(2));
  expect(opened[1]).toBe(
    'https://getoffgridai.co/boost?utm_source=off-grid-mobile-app&utm_medium=boost-home&utm_campaign=in-app',
  );

  // Without Pro, the Video card explains Video first (its one name); nothing opens outside the app.
  rtl.fireEvent.press(view.getByTestId('feature-showcase-video'));
  await view.findByTestId('guide-topic-screen');
  expect(view.getByText('One sentence becomes a short clip.')).toBeTruthy();
  expect(opened).toHaveLength(2);
});
