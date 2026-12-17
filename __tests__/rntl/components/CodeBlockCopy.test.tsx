import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';
import { Clipboard } from 'react-native';
import { MarkdownText } from '../../../src/components/MarkdownText';

it('copies just the code from a reply, and says so', () => {
  const copied = jest.spyOn(Clipboard, 'setString').mockImplementation(() => undefined);
  const view = render(<MarkdownText>{'Run this:\n\n```bash\nnpm test\n```\n\nThen push.'}</MarkdownText>);
  fireEvent.press(view.getByRole('button', { name: 'Copy code' }));
  expect(copied).toHaveBeenCalledWith('npm test');
  expect(view.getByRole('button', { name: 'Copied' })).toBeTruthy();
  copied.mockRestore();
});
