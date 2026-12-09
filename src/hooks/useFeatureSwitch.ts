/**
 * Features a person can turn off in Settings (Vault, Scribe). Off means gone from this app: no
 * screen, no card, no offer. Core owns the switches; Pro reads them through these.
 */
import { useEffect } from 'react';
import { useNavigation } from '@react-navigation/native';
import type { SwitchableFeature } from '@offgrid/features';
import { useAppStore } from '../stores/appStore';

/** Whether a feature is on, re-rendering when it is switched. */
export function useFeatureOn(id: SwitchableFeature): boolean {
  return useAppStore(s => s.featureSwitches[id]);
}

/** Whether a feature is on now, for code outside React. */
export function isFeatureOn(id: SwitchableFeature): boolean {
  return useAppStore.getState().featureSwitches[id];
}

/** A screen of a feature that is off: leave it, back to where the person came from. */
export function useLeaveWhenOff(id: SwitchableFeature): boolean {
  const on = useFeatureOn(id);
  const navigation = useNavigation();
  useEffect(() => {
    if (!on && navigation.canGoBack()) navigation.goBack();
  }, [on, navigation]);
  return on;
}
