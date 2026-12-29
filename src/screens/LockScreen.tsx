import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { t } from '@offgrid/i18n';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LivingField } from '../components/LivingField';
import Icon from 'react-native-vector-icons/Feather';
import { Button, CustomAlert } from '../components';
import {
  showAlert,
  hideAlert,
  initialAlertState,
  type AlertState,
} from '../components/CustomAlert';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { authService } from '../services/authService';
import { useAuthStore } from '../stores/authStore';
import logger from '../utils/logger';

interface LockScreenProps {
  onUnlock: () => void;
}

export const LockScreen: React.FC<LockScreenProps> = ({ onUnlock }) => {
  const [passphrase, setPassphrase] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [lockoutSeconds, setLockoutSeconds] = useState(0);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);

  const {
    failedAttempts,
    recordFailedAttempt,
    resetFailedAttempts,
    checkLockout,
    getLockoutRemaining,
  } = useAuthStore();

  // Check and update lockout timer
  useEffect(() => {
    const updateLockout = () => {
      if (checkLockout()) {
        setLockoutSeconds(getLockoutRemaining());
      } else {
        setLockoutSeconds(0);
      }
    };

    updateLockout();
    const interval = setInterval(updateLockout, 1000);
    return () => clearInterval(interval);
  }, [checkLockout, getLockoutRemaining]);

  const handleUnlock = useCallback(async () => {
    if (!passphrase.trim()) {
      setAlertState(showAlert('Error', 'Please enter your passphrase'));
      return;
    }

    if (checkLockout()) {
      return;
    }

    setIsVerifying(true);

    try {
      const isValid = await authService.verifyPassphrase(passphrase);

      if (isValid) {
        resetFailedAttempts();
        setPassphrase('');
        onUnlock();
      } else {
        const isLockedOut = recordFailedAttempt();
        setPassphrase('');

        if (isLockedOut) {
          setAlertState(
            showAlert(
              'Too Many Attempts',
              'You have been locked out for 5 minutes due to too many failed attempts.'
            )
          );
        } else {
          const remaining = 5 - (failedAttempts + 1);
          const alertMessage = remaining > 0
            ? remaining === 1
              ? t('{0} attempt remaining before lockout.', 1)
              : t('{0} attempts remaining before lockout.', remaining)
            : 'Incorrect passphrase.';
          setAlertState(showAlert('Incorrect Passphrase', alertMessage));
        }
      }
    } catch (error) {
      // The passphrase could not be checked (e.g. the keychain could not be read). That is not a wrong
      // passphrase, so no attempt counts toward the lockout.
      logger.warn('[LockScreen] Passphrase verification failed:', error);
      setAlertState(
        showAlert("Couldn't check your passphrase", 'Try again.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Try again', onPress: () => { handleUnlock(); } },
        ]),
      );
    } finally {
      setIsVerifying(false);
    }
  }, [passphrase, checkLockout, failedAttempts, recordFailedAttempt, resetFailedAttempts, onUnlock]);

  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const isLockedOut = lockoutSeconds > 0;

  return (
    <SafeAreaView style={styles.container}>
      {/* The living field, as every screen. Lock shows before navigation exists, so it uses the field
          directly rather than AliveScreen (which needs a focused route). */}
      <LivingField />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.content}
      >
        <View style={styles.header}>
          <View style={styles.lockIconContainer}>
            <Icon name="lock" size={48} color={colors.primary} />
          </View>
          <Text style={styles.title}>App locked</Text>
          <Text style={styles.subtitle}>
            Enter your passphrase to unlock
          </Text>
        </View>

        {isLockedOut ? (
          <View style={styles.lockoutContainer}>
            <Text style={styles.lockoutText}>Too many failed attempts</Text>
            <Text style={styles.lockoutTimer}>{formatTime(lockoutSeconds)}</Text>
            <Text style={styles.lockoutHint}>Please wait before trying again</Text>
          </View>
        ) : (
          <View style={styles.inputContainer}>
            <TextInput
              style={styles.input}
              value={passphrase}
              onChangeText={setPassphrase}
              placeholder="Enter passphrase"
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={handleUnlock}
            />

            <Button
              variant="hero"
              title={isVerifying ? 'Verifying...' : 'Unlock'}
              onPress={handleUnlock}
              disabled={isVerifying || !passphrase.trim()}
              style={styles.unlockButton}
            />

            {failedAttempts > 0 && (
              <Text style={styles.attemptsText}>
                {5 - failedAttempts === 1 ? t('{0} attempt remaining', 1) : t('{0} attempts remaining', 5 - failedAttempts)}
              </Text>
            )}
          </View>
        )}

        <View style={styles.footer}>
          <Icon name="shield" size={20} color={colors.textMuted} />
          <Text style={styles.footerText}>
            Your data is protected and stored locally
          </Text>
        </View>
      </KeyboardAvoidingView>

      <CustomAlert
        visible={alertState.visible}
        title={alertState.title}
        message={alertState.message}
        buttons={alertState.buttons}
        onClose={() => setAlertState(hideAlert())}
      />
    </SafeAreaView>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    flex: 1,
    justifyContent: 'center' as const,
    padding: SPACING.xl,
  },
  header: {
    alignItems: 'center' as const,
    marginBottom: SPACING.xxl,
  },
  lockIconContainer: {
    width: 96,
    height: 96,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginBottom: SPACING.lg,
  },
  title: {
    ...TYPOGRAPHY.h1,
    color: colors.text,
    marginBottom: SPACING.sm,
  },
  subtitle: {
    ...TYPOGRAPHY.h2,
    color: colors.textSecondary,
    textAlign: 'center' as const,
  },
  inputContainer: {
    marginBottom: SPACING.xxl,
  },
  input: {
    ...TYPOGRAPHY.body,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: SPACING.lg,
    color: colors.text,
    marginBottom: SPACING.lg,
    textAlign: 'center' as const,
  },
  unlockButton: {
    marginTop: SPACING.sm,
  },
  attemptsText: {
    ...TYPOGRAPHY.body,
    textAlign: 'center' as const,
    color: colors.warning,
    marginTop: SPACING.md,
  },
  lockoutContainer: {
    alignItems: 'center' as const,
    marginBottom: SPACING.xxl,
  },
  lockoutText: {
    ...TYPOGRAPHY.h2,
    color: colors.error,
    marginBottom: SPACING.md,
  },
  lockoutTimer: {
    ...TYPOGRAPHY.displayLarge,
    color: colors.text,
    marginBottom: SPACING.sm,
  },
  lockoutHint: {
    ...TYPOGRAPHY.body,
    color: colors.textSecondary,
  },
  footer: {
    alignItems: 'center' as const,
    opacity: 0.7,
    gap: SPACING.sm,
  },
  footerText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    textAlign: 'center' as const,
  },
});
