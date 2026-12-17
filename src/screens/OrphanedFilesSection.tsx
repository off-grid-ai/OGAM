import React, { useState, useCallback, useEffect } from 'react';
import { View, Text } from 'react-native';
import { TouchableOpacity } from '../components/Touchable';
import { LoadingDots } from '../components/LoadingDots';
import Icon from 'react-native-vector-icons/Feather';
import { Card } from '../components';
import {
  CustomAlert,
  showAlert,
  hideAlert,
  AlertState,
  initialAlertState,
} from '../components/CustomAlert';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { hardwareService, modelManager } from '../services';

interface OrphanedFile {
  name: string;
  path: string;
  size: number;
}

interface Props {
  onStorageChange: () => void;
}

export const OrphanedFilesSection: React.FC<Props> = ({ onStorageChange }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [orphanedFiles, setOrphanedFiles] = useState<OrphanedFile[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);

  const scanForOrphanedFiles = useCallback(async () => {
    setIsScanning(true);
    try {
      const orphaned = await modelManager.getOrphanedFiles();
      setOrphanedFiles(orphaned);
    } catch (_error) {
      // Silently fail — non-critical background scan
    } finally {
      setIsScanning(false);
    }
  }, []);

  useEffect(() => {
    scanForOrphanedFiles();
  }, [scanForOrphanedFiles]);

  const performDelete = useCallback(async (file: OrphanedFile) => {
    setIsDeleting(file.path);
    try {
      await modelManager.deleteOrphanedFile(file.path);
      setOrphanedFiles(prev => prev.filter(f => f.path !== file.path));
      onStorageChange();
    } catch (_err) {
      setAlertState(showAlert('Error', 'Failed to delete file'));
    } finally {
      setIsDeleting(null);
    }
  }, [onStorageChange]);

  const handleDeleteFile = useCallback(
    (file: OrphanedFile) => {
      setAlertState(
        showAlert(
          'Delete leftover file',
          `Delete "${file.name}"? You get ${hardwareService.formatBytes(file.size)} back.`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Delete',
              style: 'destructive',
              onPress: () => {
                setAlertState(hideAlert());
                performDelete(file).catch(() => {});
              },
            },
          ],
        ),
      );
    },
    [performDelete],
  );

  const handleDeleteAll = useCallback(() => {
    if (orphanedFiles.length === 0) return;
    const totalSize = orphanedFiles.reduce((sum, f) => sum + f.size, 0);
    setAlertState(
      showAlert(
        'Delete all leftover files',
        `Delete ${orphanedFiles.length} ${orphanedFiles.length === 1 ? 'file' : 'files'}? You get ${hardwareService.formatBytes(totalSize)} back.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete All',
            style: 'destructive',
            onPress: () => {
              const doDeleteAll = async () => {
                setAlertState(hideAlert());
                setIsScanning(true);
                for (const file of orphanedFiles) {
                  try {
                    await modelManager.deleteOrphanedFile(file.path);
                  } catch (_err) {
                    // continue with remaining files
                  }
                }
                setOrphanedFiles([]);
                onStorageChange();
                setIsScanning(false);
              };
              doDeleteAll();
            },
          },
        ],
      ),
    );
  }, [orphanedFiles, onStorageChange]);

  return (
    <>
      <Card style={styles.section}>
        <View style={[styles.sectionHeader, orphanedFiles.length === 0 && styles.headerOnly]}>
          <Text style={styles.sectionTitle}>Leftover files</Text>
          {/* Empty, the card is one line: what it is, None, and the check-again control (hand test 64). */}
          {orphanedFiles.length === 0 && (
            <Text style={styles.emptyInline}>{isScanning ? 'Looking' : 'None'}</Text>
          )}
          <TouchableOpacity
            style={styles.scanButton}
            onPress={scanForOrphanedFiles}
            disabled={isScanning}
          >
            {isScanning ? (
              <LoadingDots color={colors.textMuted} />
            ) : (
              <Icon name="refresh-cw" size={16} color={colors.textMuted} />
            )}
          </TouchableOpacity>
        </View>

        {orphanedFiles.length === 0 ? null : (
          <>
            <Text style={styles.warningText}>
              No model uses these. They come from downloads that stopped.
              Deleting them is safe.
            </Text>
            {orphanedFiles.map(file => (
              <View key={file.path} style={styles.orphanedRow}>
                <View style={styles.orphanedInfo}>
                  <Text style={styles.orphanedName} numberOfLines={1}>
                    {file.name}
                  </Text>
                  <Text style={styles.orphanedMeta}>
                    {hardwareService.formatBytes(file.size)}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.deleteButton}
                  onPress={() => handleDeleteFile(file)}
                  disabled={isDeleting === file.path}
                >
                  {isDeleting === file.path ? (
                    <LoadingDots color={colors.error} />
                  ) : (
                    <Icon name="trash-2" size={18} color={colors.textMuted} />
                  )}
                </TouchableOpacity>
              </View>
            ))}
            <TouchableOpacity
              style={styles.deleteAllButton}
              onPress={handleDeleteAll}
              accessibilityRole="button"
              accessibilityLabel="Delete all"
            >
              <Icon name="trash-2" size={16} color={colors.error} />
              <Text style={styles.deleteAllText}>Delete all</Text>
            </TouchableOpacity>
          </>
        )}
      </Card>
      <CustomAlert
        visible={alertState.visible}
        title={alertState.title}
        message={alertState.message}
        buttons={alertState.buttons}
        onClose={() => setAlertState(hideAlert())}
      />
    </>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  section: {
    marginBottom: SPACING.lg,
  },
  // A row's name, not a label inside the card (hand test 67).
  sectionTitle: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
  sectionHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    marginBottom: SPACING.md,
  },
  scanButton: {
    padding: SPACING.sm,
  },
  warningText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginBottom: SPACING.md,
  },
  headerOnly: { marginBottom: 0 },
  emptyInline: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textMuted,
    marginLeft: 'auto' as const,
  },
  orphanedRow: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  orphanedInfo: {
    flex: 1,
    marginRight: SPACING.md,
  },
  orphanedName: {
    ...TYPOGRAPHY.body,
    color: colors.text,
  },
  orphanedMeta: {
    ...TYPOGRAPHY.meta,
    color: colors.textMuted,
    marginTop: SPACING.xxs,
  },
  // A 44px target around the 16-18px glyph.
  deleteButton: {
    padding: SPACING.md,
  },
  deleteAllButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: SPACING.sm,
    marginTop: SPACING.md,
    paddingVertical: SPACING.md,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: RADIUS.md,
  },
  deleteAllText: {
    ...TYPOGRAPHY.body,
    color: colors.error,
  },
});
