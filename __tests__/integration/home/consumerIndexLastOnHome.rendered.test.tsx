import { installNativeBoundary, requireRTL } from '../../harness/nativeBoundary';

// The Consumer AI Index took the top of the Models page, where people come to pick a model (2 Jan 2027).
it('shows the state of consumer local AI once, as the last thing on Home', async () => {
  installNativeBoundary();
  const React = require('react');
  const rtl = requireRTL();
  const { CONSUMER_INDEX } = require('@offgrid/models');
  const { HomeScreen } = require('../../../src/screens/HomeScreen');
  const navigation = { navigate: jest.fn(), goBack: () => {}, setOptions: () => {}, addListener: () => () => {} };
  const home = rtl.render(React.createElement(HomeScreen, { navigation }));

  const row = await home.findByRole('link', { name: CONSUMER_INDEX.title });
  expect(home.getAllByTestId('consumer-index')).toHaveLength(1);
  expect(rtl.within(row).getByText('The state of consumer local AI')).toBeTruthy();
  const page = JSON.stringify(home.toJSON());
  expect(page.indexOf('"consumer-index"')).toBeGreaterThan(page.indexOf('"home-links"'));
  home.unmount();
});
