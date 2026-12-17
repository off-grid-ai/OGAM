import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  FlatList,
} from 'react-native';
import { ListGroupSeparator, listGroupRowEnds, listRowStyle } from '../components/ListGroup';
import { LIST_CLIPPING_PROPS } from '../constants/listClipping';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, CompositeNavigationProp } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { SwipeToDelete } from '../components/SwipeToDelete';
import Icon from 'react-native-vector-icons/Feather';
import { Button } from '../components/Button';
import { CustomAlert, showAlert, hideAlert, AlertState, initialAlertState } from '../components/CustomAlert';
import { AnimatedEntry } from '../components/AnimatedEntry';
import { AnimatedListItem } from '../components/AnimatedListItem';
import { ScreenHeader } from '../components/ScreenHeader';
import { ListSearchBar } from '../components/ListSearchBar';
import { useFocusTrigger } from '../hooks/useFocusTrigger';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { FONTS, TYPOGRAPHY, SPACING, RADIUS } from '../constants';
import { formatWhen } from '../utils/localTime';
import { useProjectStore, useChatStore } from '../stores';
import { Project } from '../types';
import { RootStackParamList, MainTabParamList } from '../navigation/types';
import { PROJECT_DELETE_FALLBACK_REASON } from '../stores/projectDeleteOutcome';
import { SCROLL_DEPTH_PROPS } from '../constants/scrollDepth';
import { useIsFocused } from '@react-navigation/native';
import { LivingField } from '../components/LivingField';
import { useProjectDocumentCounts } from '../hooks/useProjectDocumentCounts';
import { useWideLayout } from '../hooks/useWideLayout';
import { GuideTiles } from './GuideScreen/GuideTiles';

type NavigationProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'ProjectsTab'>,
  NativeStackNavigationProp<RootStackParamList>
>;

const PROJECT_TILE_MIN = 380;

export const ProjectsScreen: React.FC = () => {
  const navigation = useNavigation<NavigationProp>();
  const focusTrigger = useFocusTrigger();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const isFocused = useIsFocused();
  const { wide, width } = useWideLayout();
  const [listHeight, setListHeight] = useState<number | undefined>(undefined);
  // A tile is at least ~340pt wide, so a DeX window or an iPad in landscape gets three or more.
  const projectColumns = Math.max(2, Math.floor(width / PROJECT_TILE_MIN));
  const projects = useProjectStore(state => state.projects);
  const deleteProject = useProjectStore(state => state.deleteProject);
  const conversations = useChatStore(state => state.conversations);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);
  const [searchQuery, setSearchQuery] = useState('');
  const visibleProjects = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return projects;
    return projects.filter(project =>
      project.name.toLowerCase().includes(query) ||
      (project.description ?? '').toLowerCase().includes(query),
    );
  }, [projects, searchQuery]);

  const { chatCounts, lastUsed } = useMemo(() => {
    const counts: Record<string, number> = {};
    const latest: Record<string, string> = {};
    for (const conversation of conversations) {
      if (conversation.projectId) {
        counts[conversation.projectId] = (counts[conversation.projectId] ?? 0) + 1;
        const previous = latest[conversation.projectId];
        if (!previous || conversation.updatedAt > previous) latest[conversation.projectId] = conversation.updatedAt;
      }
    }
    return { chatCounts: counts, lastUsed: latest };
  }, [conversations]);

  const projectIds = useMemo(() => projects.map(project => project.id), [projects]);
  const documentCounts = useProjectDocumentCounts(projectIds, isFocused);

  const handleProjectPress = (project: Project) => {
    navigation.navigate('ProjectDetail', { projectId: project.id });
  };

  const handleDeleteProject = (project: Project) => {
    setAlertState(
      showAlert(
        'Delete Project',
        `Delete "${project.name}"? This will not delete the chats associated with this project.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              setAlertState(hideAlert());
              const outcome = await deleteProject(project.id);
              if (!outcome.ok) {
                setAlertState(
                  showAlert(
                    'Project Not Deleted',
                    outcome.reason || PROJECT_DELETE_FALLBACK_REASON,
                  ),
                );
              }
            },
          },
        ],
      ),
    );
  };

  const handleNewProject = () => {
    navigation.navigate('ProjectEdit', {});
  };

  const renderProject = ({ item, index }: { item: Project; index: number }) => {
    const chatCount = chatCounts[item.id] ?? 0;
    const documentCount = documentCounts[item.id] ?? 0;
    const when = formatWhen(lastUsed[item.id] ?? item.updatedAt);

    const row = (
      <SwipeToDelete onDelete={() => handleDeleteProject(item)} label={item.name}>
        <AnimatedListItem
          index={index}
          trigger={focusTrigger}
          // Wide: each project is its own tile in a grid; a phone keeps the one grouped list.
          style={wide ? [styles.projectItem, styles.projectTile] : [styles.projectItem, listGroupRowEnds(index, visibleProjects.length)]}
          onPress={() => handleProjectPress(item)}
          testID={`project-row-${item.id}`}
          accessibilityRole="button"
          accessibilityLabel={item.name}
          accessibilityHint={`${chatCount} chats, ${documentCount} documents, last used ${when}`}
        >
          {/* Every row the same two lines (screen review: one-line and two-line rows broke the
              list's rhythm): the name, then what is in it and when it was last used. The
              description lives on the project's own page. */}
          <View style={styles.projectContent}>
            <Text style={styles.projectName} numberOfLines={1}>{item.name}</Text>
            {/* A wide tile has room for what the project is for; a phone row keeps to two lines. */}
            {wide ? (
              <Text style={styles.projectDescription} numberOfLines={3}>{item.description ?? ''}</Text>
            ) : null}
            <View style={styles.projectStats}>
              <Icon name="message-circle" size={12} color={colors.textMuted} />
              <Text style={styles.projectMeta} testID={`project-chats-${item.id}`}>{chatCount}</Text>
              <Icon name="file-text" size={12} color={colors.textMuted} />
              <Text style={styles.projectMeta} testID={`project-documents-${item.id}`}>{documentCount}</Text>
              <Icon name="clock" size={12} color={colors.textMuted} />
              <Text style={styles.projectMeta}>{when}</Text>
            </View>
          </View>
          <Icon name="chevron-right" size={14} color={colors.textMuted} />
        </AnimatedListItem>
      </SwipeToDelete>
    );
    // A fixed share of the row, so a last row with fewer projects keeps its tiles the same size.
    return wide ? <View style={[styles.tileCell, { width: `${100 / projectColumns}%` }]}>{row}</View> : row;
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']} testID="projects-screen">
      {/* The living field behind the tab, resting while the tab is hidden. */}
      <LivingField active={isFocused} />
      <ScreenHeader
        title="Projects"
        variant="tab"
        barBelow={projects.length > 0}
        right={
          <Button
            title="New"
            variant="primary"
            size="small"
            onPress={handleNewProject}
            icon={<Icon name="plus" size={16} color={colors.primary} />}
            testID="new-project-button"
          />
        }
      />

      {projects.length === 0 ? (
        <View style={styles.emptyState}>
          <AnimatedEntry index={0} staggerMs={60} trigger={focusTrigger}>
            <View style={styles.emptyIcon}>
              <Icon name="folder" size={20} color={colors.textMuted} />
            </View>
          </AnimatedEntry>
          <AnimatedEntry index={1} staggerMs={60} trigger={focusTrigger}>
            <Text style={styles.emptyTitle}>No projects yet</Text>
          </AnimatedEntry>
          <AnimatedEntry index={2} staggerMs={60} trigger={focusTrigger}>
            <Text style={styles.emptyText}>
              Keep related chats together, with notes and instructions they all share.
            </Text>
          </AnimatedEntry>
          <AnimatedEntry index={3} staggerMs={60} trigger={focusTrigger}>
            <Button
              title="New project"
              variant="hero"
              size="small"
              icon={<Icon name="plus" size={16} color={colors.primary} />}
              onPress={handleNewProject}
              testID="new-project-empty-button"
            />
          </AnimatedEntry>
        </View>
      ) : (
        <>
          <ListSearchBar
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search projects"
            clearLabel="Clear project search"
            testID="project-search-input"
          />
          <FlatList
            {...SCROLL_DEPTH_PROPS}
            // A wide window lays projects out as tiles across the width (columns change the list's shape,
            // so the key remounts it when the window crosses the breakpoint).
            key={wide ? `grid-${projectColumns}` : 'list'}
            numColumns={wide ? projectColumns : 1}
            columnWrapperStyle={wide ? styles.tileRow : undefined}
            data={visibleProjects}
            renderItem={renderProject}
            ItemSeparatorComponent={wide ? undefined : ListGroupSeparator}
            keyExtractor={(item) => item.id}
            // Wide: the tiles take their own height, and what a project gives you fills the rest below.
            style={wide ? [styles.wideList, { height: listHeight }] : undefined}
            onContentSizeChange={wide ? (_w: number, h: number) => setListHeight(h) : undefined}
            contentContainerStyle={styles.list}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            {...LIST_CLIPPING_PROPS}
            ListEmptyComponent={<Text style={styles.noMatches}>No projects match your search.</Text>}
            testID="project-list"
          />
          {wide ? (
            <View style={styles.widePictures}>
              <GuideTiles
                ids={['phone-documents', 'phone-chat']}
                only
                onPick={id => navigation.navigate('GuideTopic', { id })}
                testIDPrefix="projects-picture"
              />
            </View>
          ) : null}
        </>
      )}
      <CustomAlert {...alertState} onClose={() => setAlertState(hideAlert())} />
    </SafeAreaView>
  );
};

const createStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  list: {
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.sm,
  },
  wideList: { flexGrow: 0, flexShrink: 1 },
  widePictures: {
    flex: 1,
    minHeight: 320,
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.sm,
    paddingBottom: SPACING.xl,
  },
  noMatches: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    textAlign: 'center' as const,
    paddingVertical: SPACING.xxl,
  },
  // A row of the projects group: one surface with hairlines between rows (ListGroupSeparator).
  // Wide: a tile in the grid, a card of its own sharing its row equally.
  projectTile: {
    borderRadius: RADIUS.lg,
    minHeight: 132,
    alignItems: 'flex-start' as const,
    paddingVertical: SPACING.md,
  },
  projectDescription: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    marginTop: SPACING.xs,
    marginBottom: SPACING.sm,
    flexGrow: 1,
  },
  tileCell: {
    paddingHorizontal: SPACING.xs,
  },
  // The cells' own side padding is taken back, so the grid lines up with the search bar.
  tileRow: {
    marginHorizontal: -SPACING.xs,
    marginBottom: SPACING.sm,
  },
  projectItem: {
    ...listRowStyle,
    paddingVertical: SPACING.sm,
    backgroundColor: colors.surfaceGlass,
  },
  projectContent: {
    flex: 1,
  },
  projectName: {
    ...TYPOGRAPHY.body,
    color: colors.text,
    fontWeight: '400' as const,
    flexShrink: 1,
  },
  projectStats: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: SPACING.xs,
    marginTop: SPACING.xxs,
  },
  projectMeta: {
    ...TYPOGRAPHY.metaSmall,
    fontFamily: FONTS.mono,
    color: colors.textMuted,
    marginRight: SPACING.sm,
  },
  emptyState: {
    flex: 1,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    paddingHorizontal: SPACING.md,
  },
  emptyIcon: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginBottom: SPACING.lg,
  },
  emptyTitle: {
    ...TYPOGRAPHY.h2,
    color: colors.text,
    fontWeight: '400' as const,
    marginBottom: SPACING.sm,
  },
  emptyText: {
    ...TYPOGRAPHY.bodySmall,
    color: colors.textSecondary,
    textAlign: 'center' as const,
    marginBottom: SPACING.xl,
  },
  emptyButton: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.primary,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    gap: SPACING.sm,
  },
  emptyButtonText: {
    ...TYPOGRAPHY.body,
    color: colors.primary,
    fontWeight: '400' as const,
  },
});
