// The app's JSX runtime (metro.config.js maps this app's `react/jsx-runtime` here). In front of the
// @offgrid/i18n runtime it says "this device" instead of "this phone" on a wide window (tablet, iPad,
// DeX), so every screen, alert and label gets it with no change of its own. A phone is untouched.
// `react/jsx-runtime` here resolves to the @offgrid/i18n runtime (see metro.config.js).
import * as base from 'react/jsx-runtime';
import { Dimensions } from 'react-native';
import { activeLocale } from '@offgrid/i18n';
import { swapDeviceWords } from './deviceWords';
import { isWideWindow } from '../hooks/useWideLayout';

const isWide = () => {
  const { width, height } = Dimensions.get('window');
  return isWideWindow(width, height);
};

const words = props =>
  swapDeviceWords(props, isWide(), activeLocale().code === 'en');

export const Fragment = base.Fragment;
export const jsx = (type, props, key) => base.jsx(type, words(props), key);
export const jsxs = (type, props, key) => base.jsxs(type, words(props), key);
