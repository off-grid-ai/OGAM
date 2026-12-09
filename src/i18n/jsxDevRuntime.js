// The development twin of jsxRuntime.js: React's jsxDEV(type, props, key, isStatic, source, self), with
// "this device" on a wide window. `react/jsx-dev-runtime` here resolves to the @offgrid/i18n dev runtime.
import * as base from 'react/jsx-dev-runtime';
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
export const jsxDEV = (type, props, ...rest) => base.jsxDEV(type, words(props), ...rest);
