import { t } from '@offgrid/i18n';
import { modelTabFor, READINESS_LABEL, type ModelNeed, type Readiness } from '@offgrid/features';
import { showAlert, type AlertState } from '../../utils/alertState';
import { MODELS_TAB } from '../../hooks/useReadinessAction';

type Navigation = { navigate: (...args: any[]) => void };

/** The step that opens Models on the tab where `need` is met. */
export const toModels = (need: ModelNeed, navigation: Navigation): { label: string; onPress: () => void } => ({
  label: t(READINESS_LABEL.getModel),
  onPress: () => navigation.navigate('Main', { screen: 'ModelsTab', params: { initialTab: MODELS_TAB[modelTabFor(need)] } }),
});

/**
 * A readiness line as an alert, for a send that cannot go: the shared line as the title and its
 * step as the button (Get a model opens Models on the right tab). Same words as the composer line.
 */
export function readinessAlert(readiness: Readiness, navigation: Navigation): AlertState {
  const action = readiness.action;
  const line = t(readiness.line, ...readiness.lineArgs);
  if (action?.kind !== 'get-model') return showAlert(line);
  return showAlert(line, undefined, [
    { text: t('Cancel'), style: 'cancel' },
    {
      text: t(action.label),
      style: 'primary',
      onPress: toModels(action.tab, navigation).onPress,
    },
  ]);
}
