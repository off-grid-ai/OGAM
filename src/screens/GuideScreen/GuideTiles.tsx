/**
 * Real screens of what the app does, the same pictures the guide shows, as tiles that fill the space
 * they are given. The welcome and the picks steps show four on a wide window: with `ids` (the features
 * picked so far) those come first, so the pictures follow each pick; the rest are chat, voice, pictures
 * and notes. With `only` and `onPick` (How it works, wide) every pick is a tile, and a tap opens its
 * guide page; a guide page shows the rest of its group the same way. A phone has no room and shows none.
 */
import React, { useMemo } from 'react';
import { Image, Text, View } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import { Pressable } from '../../components/Touchable';
import { useTheme, useThemedStyles } from '../../theme';
import type { ThemeColors, ThemeShadows } from '../../theme';
import { cardSurface } from '../../theme/surface';
import { SPACING, TYPOGRAPHY } from '../../constants';
import { mobileGuideTopics, type MobileGuideTopic } from './guideTopics';

const SHOWN = [
  'phone-chat',
  'phone-voice',
  'phone-images',
  'phone-notes',
] as const;
const COUNT = 4;

/**
 * The pictures are tall phone screens, so tiles stay tall: up to three in one row, four as two by two,
 * then three or four across.
 */
const columnsFor = (count: number) => {
  if (count <= 3) return Math.max(count, 1);
  if (count === 4) return 2;
  return count <= 6 ? 3 : 4;
};

const chunk = <T,>(items: readonly T[], size: number): T[][] => {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    rows.push(items.slice(i, i + size));
  return rows;
};

export const GuideTiles: React.FC<{
  ids?: readonly string[];
  /** Show exactly `ids` (every one, with or without a picture), not a set of four. */
  only?: boolean;
  /** Each tile opens this pick's guide page. */
  onPick?: (id: string) => void;
  /** Each tappable tile's testID is `${testIDPrefix}-${id}`. */
  testIDPrefix?: string;
}> = ({ ids = [], only = false, onPick, testIDPrefix = 'guide-tile' }) => {
  const { colors, isDark } = useTheme();
  const styles = useThemedStyles(createStyles);
  const topics = useMemo(() => {
    const all = mobileGuideTopics();
    const find = (id: string) => all.find(t => t.id === id);
    if (only)
      return ids.map(find).filter((t): t is MobileGuideTopic => Boolean(t));
    return [...new Set([...ids, ...SHOWN])]
      .map(find)
      .filter((t): t is MobileGuideTopic => Boolean(t?.media))
      .slice(0, COUNT);
  }, [ids, only]);
  const rows = chunk(topics, columnsFor(topics.length));

  const tileBody = (topic: MobileGuideTopic) => (
    <>
      {topic.media ? (
        <Image
          source={isDark ? topic.media.dark : topic.media.light}
          style={styles.picture}
          resizeMode="contain"
          accessibilityLabel={topic.label}
        />
      ) : (
        <View style={styles.iconOnly}>
          <Icon name={topic.icon} size={48} color={colors.primary} />
        </View>
      )}
      {onPick ? (
        <Text style={styles.title} numberOfLines={1}>
          {topic.label}
          {topic.pro ? '  ·  Pro' : ''}
        </Text>
      ) : null}
      <Text style={styles.label} numberOfLines={2}>
        {topic.tagline}
      </Text>
    </>
  );

  return (
    <View style={styles.grid} testID="guide-tiles">
      {rows.map(row => (
        <View key={row[0].id} style={styles.row}>
          {row.map(topic =>
            onPick ? (
              <Pressable
                key={topic.id}
                onPress={() => onPick(topic.id)}
                accessibilityRole="button"
                accessibilityLabel={topic.label}
                testID={`${testIDPrefix}-${topic.id}`}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.tile,
                  pressed && styles.pressed,
                ]}
              >
                {tileBody(topic)}
              </Pressable>
            ) : (
              <View key={topic.id} style={styles.tile}>
                {tileBody(topic)}
              </View>
            ),
          )}
        </View>
      ))}
    </View>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  // Rows share the height and tiles share each row: the grid always fills its space, no bands.
  grid: { flex: 1, gap: SPACING.md },
  row: { flex: 1, flexDirection: 'row' as const, gap: SPACING.md },
  tile: {
    ...cardSurface(colors),
    flex: 1,
    padding: SPACING.md,
    gap: SPACING.sm,
    overflow: 'hidden' as const,
  },
  pressed: { transform: [{ scale: 0.98 }] },
  picture: { flex: 1, width: '100%' as const },
  iconOnly: {
    flex: 1,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  title: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    textAlign: 'center' as const,
  },
  label: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    textAlign: 'center' as const,
  },
});
