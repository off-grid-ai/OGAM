import React from 'react';
import { View, Text } from 'react-native';
import { AppSheet } from './AppSheet';
import { Button } from './Button';
import { useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { SPACING, TYPOGRAPHY } from '../constants';
import logger from '../utils/logger';
import { dismissAppUpdate, installAppUpdate, useAppUpdateStore } from '../services/appUpdates/selfUpdate';

/**
 * Asks once per launch to install a downloaded new version of the whole app (services/appUpdates):
 * our own APK on website and GitHub installs, or a Google Play release Play has downloaded.
 */
export const AppUpdateSheet: React.FC = () => {
  const styles = useThemedStyles(createStyles);
  const ready = useAppUpdateStore(s => s.ready);
  const dismissed = useAppUpdateStore(s => s.dismissed);
  const installing = useAppUpdateStore(s => s.installing);
  const error = useAppUpdateStore(s => s.error);
  const action = ready?.source === 'play' ? 'Restart' : 'Install';
  const installTitle = installing ? 'Installing…' : action;

  return (
    <AppSheet
      sheet="app-update"
      visible={!!ready && !dismissed}
      onClose={dismissAppUpdate}
      enableDynamicSizing
      title="A new version of Off Grid AI is ready"
    >
      <View style={styles.content}>
        <Text style={styles.message}>
          {ready?.source === 'play'
            ? 'Google Play has downloaded it. Restart now to finish. Your chats, models and settings stay.'
            : `Version ${ready?.versionName ?? ''} is downloaded. Install it now and Off Grid AI restarts. Your chats, models and settings stay.`}
        </Text>
        {error ? <Text style={styles.error} testID="app-update-error">{error}</Text> : null}
        <Button
          title={installTitle}
          variant="hero"
          disabled={installing}
          onPress={() => { installAppUpdate().catch(logger.warn); }}
          style={styles.install}
          testID="app-update-install"
        />
        <Button title="Later" variant="ghost" size="small" onPress={dismissAppUpdate} testID="app-update-later" />
      </View>
    </AppSheet>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  content: {
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.xxl,
  },
  message: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
    marginBottom: SPACING.lg,
  },
  error: {
    ...TYPOGRAPHY.body,
    color: colors.error,
    marginBottom: SPACING.md,
  },
  install: {
    marginBottom: SPACING.sm,
  },
});
