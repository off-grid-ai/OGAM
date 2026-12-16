import { AppState } from 'react-native';

/**
 * iOS is still bringing the app in when it reports `active`. A screen pushed then never finishes
 * its transition, and the stack stops taking touches: Back, the swipe and every button go dead.
 */
const SETTLE_MS = 400;

/**
 * Resolves once the app is in front and done arriving: the moment a request from outside the app
 * (Scribe's Improve, Vault AutoFill) may open its screen.
 */
export async function appSettled(): Promise<void> {
  if (AppState.currentState !== 'active') {
    await new Promise<void>(resolve => {
      const sub = AppState.addEventListener('change', state => {
        if (state !== 'active') return;
        sub.remove();
        resolve();
      });
    });
  }
  await new Promise(resolve => setTimeout(resolve, SETTLE_MS));
}

/** The app's navigator, handed in by App so a service never imports the navigation layer. */
export interface OutsideRequestNavigator {
  isReady(): boolean;
  navigate(name: string, params?: object): void;
  /** Whether a screen is registered: a Pro screen is not without Pro. */
  hasRoute(name: string): boolean;
}
