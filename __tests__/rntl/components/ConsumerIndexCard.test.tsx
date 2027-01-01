import React from 'react';
import { Linking } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { CONSUMER_INDEX } from '@offgrid/models';
import { ConsumerIndexCard } from '../../../src/components/models/ConsumerIndexCard';

it('opens the index in the browser, on a link that says nothing about the person', () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const view = render(<ConsumerIndexCard />);
  expect(open).not.toHaveBeenCalled();
  fireEvent.press(view.getByRole('link', { name: CONSUMER_INDEX.title }));
  expect(open.mock.calls).toEqual([['https://caai.getoffgridai.co']]);
});
