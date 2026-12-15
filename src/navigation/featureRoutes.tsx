/**
 * The screens each switchable feature owns on the phone (Settings → Features). A screen whose feature
 * is off leaves itself, back to where the person came from, so a link, a notification or a synced
 * flip from the computer never leaves someone on a feature they switched off.
 */
import React, { type ComponentType } from 'react';
import type { SwitchableFeature } from '@offgrid/features';
import { useLeaveWhenOff } from '../hooks/useFeatureSwitch';

export const FEATURE_BY_ROUTE: Readonly<Record<string, SwitchableFeature>> = {
  Clipboard: 'clipboard',
  Notes: 'notes',
  Note: 'notes',
  Vault: 'vault',
  VaultItem: 'vault',
  ScribeImprove: 'scribe',
  Actions: 'day',
  Entities: 'day',
  Day: 'day',
};

const gated = new WeakMap<ComponentType<any>, ComponentType<any>>();

/** The screen as registered, or, for a feature's screen, one that leaves when the feature is off. */
export function withFeatureGate(route: string, Screen: ComponentType<any>): ComponentType<any> {
  const feature = FEATURE_BY_ROUTE[route];
  if (!feature) return Screen;
  const known = gated.get(Screen);
  if (known) return known;
  const Gate: React.FC<any> = props => (useLeaveWhenOff(feature) ? <Screen {...props} /> : null);
  Gate.displayName = `FeatureGate(${route})`;
  gated.set(Screen, Gate);
  return Gate;
}
