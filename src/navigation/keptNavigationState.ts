import type { NavigationState, PartialState } from '@react-navigation/native';

type AnyState = NavigationState | PartialState<NavigationState>;
type Route = { state?: AnyState; params?: Record<string, unknown> } & Record<string, unknown>;

/** The one-time params a navigate into a nested screen leaves on the parent route. */
const NESTED_NAVIGATE_PARAMS = ['screen', 'params', 'initial', 'state', 'path', 'pop', 'merge'];

/**
 * The navigation state kept for a remount (a language change, the app lock), App.tsx.
 *
 * `navigate('Main', { screen: 'ModelsTab' })` leaves `screen` on Main's params. A remount hands them back to
 * the tab navigator, which opens Models again although the kept state says you were in Settings (Back
 * from Language landed on Models > Transcription). A route whose own state is kept no longer needs them:
 * they are dropped, at every level, and the rest of the state is kept as it was.
 */
export function stateForRemount<S extends AnyState | undefined>(state: S): S {
  if (!state) return state;
  const routes = (state.routes as Route[]).map(route => {
    if (!route.state) return route;
    const params = route.params
      ? Object.fromEntries(Object.entries(route.params).filter(([k]) => !NESTED_NAVIGATE_PARAMS.includes(k)))
      : undefined;
    return { ...route, params: params && Object.keys(params).length ? params : undefined, state: stateForRemount(route.state) };
  });
  return { ...state, routes } as S;
}
