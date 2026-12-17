import React, { useState } from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { t } from '@offgrid/i18n';
import { AppSheet } from './AppSheet';
import { Button } from './Button';
import { Pressable } from './Touchable';
import { SPACING, TYPOGRAPHY } from '../constants';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { addFolder, removeFolder, useFolderStore } from '../services/folders/folderStore';

/** The folders the assistant can use on this phone: add one, or take it back. From + in a chat. */
export const FoldersSheet: React.FC<{ visible: boolean; onClose: () => void }> = ({ visible, onClose }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const folders = useFolderStore(s => s.folders);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const add = async () => {
    setPicking(true);
    setError('');
    try {
      await addFolder();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('That folder could not be added.'));
    } finally {
      setPicking(false);
    }
  };
  return (
    <AppSheet sheet="folders" visible={visible} onClose={onClose} title="Folders" enableDynamicSizing>
      <View style={styles.content}>
        <Text style={styles.line}>
          {t('Off Grid AI can look in a folder you pick and answer from its files. It shows you every change before it saves.')}
        </Text>
        {folders.map(folder => (
          <View key={folder.name} style={styles.row} testID={`folder-${folder.name}`}>
            <Icon name="folder" size={16} color={colors.textSecondary} />
            <Text style={styles.name} numberOfLines={1}>{folder.name}</Text>
            <Pressable
              onPress={() => removeFolder(folder.name)}
              hitSlop={SPACING.md}
              accessibilityRole="button"
              accessibilityLabel={t('Stop using {0}', folder.name)}
              testID={`folder-remove-${folder.name}`}
            >
              <Icon name="x" size={18} color={colors.textSecondary} />
            </Pressable>
          </View>
        ))}
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button
          title="Add a folder"
          variant={folders.length ? 'outline' : 'primary'}
          loading={picking}
          disabled={picking}
          onPress={() => { add().catch(() => undefined); }}
          testID="folder-add"
        />
      </View>
    </AppSheet>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  content: { paddingHorizontal: SPACING.xl, paddingTop: SPACING.md, paddingBottom: SPACING.xxl, gap: SPACING.md },
  line: { ...TYPOGRAPHY.bodySmall, color: colors.textSecondary },
  row: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: SPACING.md, minHeight: 40 },
  name: { ...TYPOGRAPHY.body, color: colors.text, flex: 1 },
  error: { ...TYPOGRAPHY.bodySmall, color: colors.error },
});
