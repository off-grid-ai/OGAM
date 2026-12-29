import React, { useEffect, useId, useRef } from 'react';
import { Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { AppSheet } from './AppSheet';
import { ListGroup, listRowStyle } from './ListGroup';
import { TouchableOpacity } from './Touchable';
import { SPACING, TYPOGRAPHY } from '../constants';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors } from '../theme';
import { useOpenQuestion } from '../utils/chooseFromSheet';

interface SheetRow {
  key: string;
  label: string;
  icon: string;
  onPress: () => void;
  testID?: string;
}

interface ChoiceSheetProps {
  visible: boolean;
  onClose: () => void;
  title: string;
  note?: string;
  rows: SheetRow[];
  sheet: string;
  /** Closed without a choice. */
  onDismissed?: () => void;
}

/**
 * A menu of actions in the app's bottom sheet: swipe down or tap outside to close. The picked row runs
 * once the sheet has gone, so a camera, a file picker or another sheet can open after it on iOS.
 */
export const ChoiceSheet: React.FC<ChoiceSheetProps> = ({ visible, onClose, title, note, rows, sheet, onDismissed }) => {
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const picked = useRef<(() => void) | null>(null);
  return (
    <AppSheet
      sheet={sheet}
      visible={visible}
      onClose={onClose}
      onClosed={() => {
        const run = picked.current ?? onDismissed;
        picked.current = null;
        run?.();
      }}
      title={title}
      closeLabel=""
      enableDynamicSizing
    >
      <View style={styles.body}>
        {note ? <Text style={styles.note}>{note}</Text> : null}
        <ListGroup>
          {rows.map(row => (
            <TouchableOpacity
              key={row.key}
              testID={row.testID}
              style={styles.row}
              accessibilityRole="button"
              accessibilityLabel={row.label}
              onPress={() => {
                picked.current = row.onPress;
                onClose();
              }}
            >
              <Icon name={row.icon} size={18} color={colors.textSecondary} />
              <Text style={styles.label}>{row.label}</Text>
            </TouchableOpacity>
          ))}
        </ListGroup>
      </View>
    </AppSheet>
  );
};

/**
 * Shows the questions asked with `chooseFromSheet`. App mounts one; a full-screen modal that asks mounts its
 * own inside, because iOS can't open the app's sheet over another modal.
 */
export const ChoiceSheetHost: React.FC = () => {
  const host = useId();
  useEffect(() => {
    useOpenQuestion.setState(state => ({ hosts: [...state.hosts, host] }));
    return () => useOpenQuestion.setState(state => ({ hosts: state.hosts.filter(id => id !== host) }));
  }, [host]);
  const open = useOpenQuestion(state => (state.hosts.at(-1) === host ? state.open : null));
  const asked = useRef(open);
  if (open) asked.current = open;
  const current = open ?? asked.current;
  if (!current) return null;
  const { question, answer } = current;
  return (
    <ChoiceSheet
      visible={!!open}
      onClose={() => useOpenQuestion.setState({ open: null })}
      onDismissed={() => answer(null)}
      title={question.title}
      note={question.note}
      sheet={question.sheet}
      rows={question.choices.map(choice => ({
        key: choice.id,
        label: choice.label,
        icon: choice.icon,
        testID: `choice-${choice.id}`,
        onPress: () => answer(choice.id),
      }))}
    />
  );
};

const createStyles = (colors: ThemeColors) => ({
  body: { paddingHorizontal: SPACING.xl, paddingTop: SPACING.md, paddingBottom: SPACING.xl, gap: SPACING.md },
  note: { ...TYPOGRAPHY.body, color: colors.textSecondary },
  row: { ...listRowStyle, minHeight: 52, gap: SPACING.md },
  label: { ...TYPOGRAPHY.body, color: colors.text, flex: 1 },
});
