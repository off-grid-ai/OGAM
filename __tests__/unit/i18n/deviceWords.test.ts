import { sayDevice, swapDeviceWords } from '../../../src/i18n/deviceWords';

describe('sayDevice', () => {
  it('says device for the device the app runs on', () => {
    expect(sayDevice('Your passwords, locked on this phone.')).toBe('Your passwords, locked on this device.');
    expect(sayDevice('For this phone')).toBe('For this device');
    expect(sayDevice('Notes that stay on your phone.')).toBe('Notes that stay on your device.');
    expect(sayDevice("Large models need most of your phone's RAM.")).toBe("Large models need most of your device's RAM.");
    expect(sayDevice('The phone can spare 2 GB')).toBe('The device can spare 2 GB');
    expect(sayDevice('Smarter answers, without a bigger phone.')).toBe('Smarter answers, without a bigger device.');
  });

  it('leaves a kind of phone and other words alone', () => {
    expect(sayDevice('use a 16 GB phone')).toBe('use a 16 GB phone');
    expect(sayDevice('Phone number')).toBe('Phone number');
    expect(sayDevice('headphones on this phone')).toBe('headphones on this device');
    expect(sayDevice('No match here')).toBe('No match here');
  });
});

describe('swapDeviceWords', () => {
  const props = { children: 'Made on this phone.', accessibilityLabel: 'Reset Pro on this phone' };

  it('rewrites text children and readable props on a wide window in English', () => {
    expect(swapDeviceWords(props, true, true)).toEqual({
      children: 'Made on this device.',
      accessibilityLabel: 'Reset Pro on this device',
    });
  });

  it('rewrites the strings in mixed children and keeps the rest', () => {
    const icon = { type: 'Icon' };
    const out = swapDeviceWords({ children: [icon, '3 models on this phone'] }, true, true);
    expect(out.children).toEqual([icon, '3 models on this device']);
  });

  it('hands back the same props on a phone, in another language, or with nothing to change', () => {
    expect(swapDeviceWords(props, false, true)).toBe(props);
    expect(swapDeviceWords(props, true, false)).toBe(props);
    const plain = { children: 'Settings' };
    expect(swapDeviceWords(plain, true, true)).toBe(plain);
    const kept = { children: 'my phone notes', translate: 'no' };
    expect(swapDeviceWords(kept, true, true)).toBe(kept);
  });
});
