/**
 * @format
 */

// Spec-compliant global URL — RN's built-in mangles paths (adds trailing slashes),
// which breaks the MCP SDK's OAuth discovery. Must load before any network/OAuth code.
import 'react-native-url-polyfill/auto';
// Hermes does not provide TextEncoder/TextDecoder. Sync's proven EasyShare
// protocol requires both before the shared wire codec is loaded.
import 'text-encoding-polyfill';
// Hermes does not expose Web Crypto on every supported OS version. Install the
// secure getRandomValues polyfill before stores create persisted sync identities.
import 'react-native-get-random-values';
// Over-the-air JS updates: confirms a freshly applied bundle launched, before anything can crash.
import './src/services/otaUpdates/client';
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
import { DICTATION_TASK, transcribeDictation } from './src/services/dictationKeyboard';

AppRegistry.registerComponent(appName, () => App);
// The dictation keyboard's transcription, with the app open or closed (Android).
AppRegistry.registerHeadlessTask(DICTATION_TASK, () => transcribeDictation);
