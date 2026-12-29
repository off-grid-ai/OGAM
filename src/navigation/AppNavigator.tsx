import { t } from '@offgrid/i18n';
import { OnboardingGroupsScreen } from '../screens/OnboardingPicks/OnboardingGroupsScreen';
import { OnboardingFeaturesScreen } from '../screens/OnboardingPicks/OnboardingFeaturesScreen';
import { OnboardingGuideScreen } from '../screens/OnboardingPicks/OnboardingGuideScreen';
import React, { useEffect } from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Easing, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Feather';
import { ProTabScreen } from '../screens/ProTabScreen';
import { useTheme, useThemedStyles } from '../theme';
import type { ThemeColors, ThemeShadows } from '../theme';
import { triggerHaptic } from '../utils/haptics';
import { useAppStore } from '../stores';
import {
  OnboardingScreen,
  AutoSetupScreen,
  AdvancedSetupScreen,
  HomeScreen,
  ModelsScreen,
  SettingsScreen,
  SettingsGroupScreen,
  ProjectsScreen,
  ProjectDetailScreen,
  ProjectEditScreen,
  ProjectChatsScreen,
  KnowledgeBaseScreen,
  DocumentPreviewScreen,
  DownloadManagerScreen,
  ModelSettingsScreen,
  DeviceInfoScreen,
  StorageSettingsScreen,
  SearchModelScreen,
  FeaturesSettingsScreen,
  SecuritySettingsScreen,
  EngineUpdatesScreen,
  GalleryScreen,
  GalleryImageScreen,
  GalleryVideoScreen,
  RemoteServersScreen,
  RemoteServerEditorScreen,
  ProDetailScreen,
  AboutScreen,
  GuideScreen,
  GuideTopicScreen,
  AnalyticsInfoScreen,
  LanguageScreen,
  ToolsScreen,
  WebSearchSettingsScreen,
  GatewayScreen,
} from '../screens';
import {
  RootStackParamList,
  MainTabParamList,
} from './types';
import { useRegisteredScreens } from './screenRegistry';
import { withFeatureGate } from './featureRoutes';
import { ChatRouteScreen, ChatsTabScreen } from './wideChat';
import { useWideLayout } from '../hooks/useWideLayout';

import { RADIUS, SPACING, TYPOGRAPHY } from '../constants';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { textSizedStyles } from '../theme/textSize';
const RootStack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

// Animated tab icon with scale spring on focus
const TAB_ICON_MAP: Record<string, string> = {
  HomeTab: 'home',
  ChatsTab: 'message-circle',
  ProjectsTab: 'folder',
  ModelsTab: 'cpu',
  ProTab: 'award',
  SettingsTab: 'settings',
};

const TabBarIcon: React.FC<{ name: string; focused: boolean }> = ({ name, focused }) => {
  const { colors } = useTheme();
  const tabStyles = useThemedStyles(createTabBarStyles);
  const scale = useSharedValue(focused ? 1.1 : 1);

  useEffect(() => {
    scale.value = withSpring(focused ? 1.1 : 1, { damping: 15, stiffness: 150 });

  }, [focused]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <View style={tabStyles.iconContainer}>
      <Animated.View style={animatedStyle}>
        <Icon
          name={TAB_ICON_MAP[name] || 'circle'}
          size={22}
          color={focused ? colors.primary : colors.textMuted}
        />
      </Animated.View>
      {focused && <View style={tabStyles.focusDot} />}
    </View>
  );
};

const createTabBarStyles = (colors: ThemeColors, _shadows: ThemeShadows) => ({
  iconContainer: {
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  focusDot: {
    position: 'absolute' as const,
    top: -6, // balance-ok: optical dot offset
    width: 4,
    height: 4,
    borderRadius: RADIUS.full,
    backgroundColor: colors.primary,
  },
});

const TAB_FADE = {
  animation: 'timing' as const,
  config: { duration: 80, easing: Easing.out(Easing.quad) },
};

const useMainTabsStyles = textSizedStyles({
  container: { flex: 1 },
  label: { ...TYPOGRAPHY.captionSmall, fontWeight: '500', textAlign: 'center' },
});

/** A tab's name. Six share the width, and a long one ("Einstellungen", "Configurações") gets smaller instead of losing its end. */
const TabLabel = ({ color, children }: { color: string; children: string }) => {
  const mainTabsStyles = useMainTabsStyles();
  return (
  <Text style={[mainTabsStyles.label, { color }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{children}</Text>
);
};

/** On an iPad or a DeX window the tabs become a rail down the left edge. 88 cut "Projects" and "Settings" on a Pixel 9 Pro Fold. */
const RAIL_WIDTH = 96;

// Main Tab Navigator
const MainTabs: React.FC = () => {
  const mainTabsStyles = useMainTabsStyles();
  const still = useReducedMotion();
  const { colors, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, 20);
  const tabBarHeight = 60 + bottomInset;
  // Beside the rail every tab fills the window and lays out its own width (Home's columns, Chats' list
  // and chat, the Projects and Models grids, Pro and Settings in two columns): no centred phone column.
  const { wide } = useWideLayout();

  return (
    <View style={mainTabsStyles.container}>
      <Tab.Navigator
        backBehavior="history"
        screenOptions={({ route }) => ({
          headerShown: false,
          animation: still ? 'none' : 'fade',
          // The stock fade is 150 ms linear, on top of the screen's own render: tabs felt slow.
          // A short ease-out fade still never pops, but the new tab is there almost at once.
          transitionSpec: TAB_FADE,
          lazy: true,
          ...(wide
            ? {
              tabBarPosition: 'left' as const,
              tabBarVariant: 'material' as const,
              tabBarLabelPosition: 'below-icon' as const,
              tabBarStyle: {
                backgroundColor: colors.surface,
                borderRightColor: colors.border,
                width: RAIL_WIDTH,
              },
              sceneStyle: { backgroundColor: colors.background },
            }
            : {
              // A phone on its side keeps the upright tab bar: labels under the icons, not beside them.
              tabBarLabelPosition: 'below-icon' as const,
              tabBarStyle: {
                backgroundColor: colors.surface,
                borderTopColor: colors.border,
                borderTopWidth: 1,
                height: tabBarHeight,
                paddingBottom: bottomInset,
                paddingTop: SPACING.md,
                ...shadows.medium,
              },
            }),
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.textMuted,
          tabBarIcon: ({ focused }) => (
            <TabBarIcon name={route.name} focused={focused} />
          ),
          tabBarLabel: TabLabel,
        })}
      >
        <Tab.Screen
          name="HomeTab"
          component={HomeScreen}
          options={{ title: t('Home'), tabBarButtonTestID: 'home-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ChatsTab"
          component={ChatsTabScreen}
          options={{ title: t('Chats'), tabBarButtonTestID: 'chats-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ProjectsTab"
          component={ProjectsScreen}
          options={{ title: t('Projects'), tabBarButtonTestID: 'projects-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ModelsTab"
          component={ModelsScreen}
          options={{ title: t('Models'), tabBarButtonTestID: 'models-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ProTab"
          component={ProTabScreen}
          options={{ title: t('Pro'), tabBarButtonTestID: 'pro-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="SettingsTab"
          component={SettingsScreen}
          options={{ title: t('Settings'), tabBarButtonTestID: 'settings-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
      </Tab.Navigator>
    </View >
  );
};

export const AppNavigator: React.FC = () => {
  const still = useReducedMotion();
  const { colors } = useTheme();
  const { wide } = useWideLayout();
  const hasCompletedOnboarding = useAppStore((s) => s.hasCompletedOnboarding);
  // Picks started but not finished: a restart resumes on the first pick step.
  const pickingStarted = useAppStore((s) => s.onboardingPicks !== null);
  const downloadedModels = useAppStore((s) => s.downloadedModels);
  const modelSetupLeft = useAppStore((s) => s.modelSetupLeft);
  // Reactive: screens registered at runtime (Pro activation re-runs loadProFeatures)
  // mount as real routes live, so navigate('McpServers') works without an app restart.
  const registeredScreens = useRegisteredScreens();

  // Determine initial route
  let initialRoute: keyof RootStackParamList = pickingStarted ? 'OnboardingGroups' : 'Onboarding';
  if (hasCompletedOnboarding) {
    initialRoute = downloadedModels.length > 0 || modelSetupLeft ? 'Main' : 'AutoSetup';
  }

  return (
      <RootStack.Navigator
        initialRouteName={initialRoute}
        screenOptions={() => ({
          headerShown: false,
          // A pushed screen fills the window on a tablet or DeX too: no centred phone column, no blank bands.
          contentStyle: { backgroundColor: colors.background },
          animation: still ? 'none' : 'slide_from_right',
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
          gestureDirection: 'horizontal',
        })}
      >
        <RootStack.Screen name="Onboarding" component={OnboardingScreen} />
        <RootStack.Screen name="OnboardingGroups" component={OnboardingGroupsScreen} />
        <RootStack.Screen name="OnboardingFeatures" component={OnboardingFeaturesScreen} />
        <RootStack.Screen name="OnboardingGuide" component={OnboardingGuideScreen} />
        <RootStack.Screen name="AutoSetup" component={AutoSetupScreen} />
        <RootStack.Screen name="AdvancedSetup" component={AdvancedSetupScreen} />
        <RootStack.Screen name="Main" component={MainTabs} />
        {/* Wide: the chats list stays put beside the chat, so the chat fades in rather than sliding over it. */}
        <RootStack.Screen name="Chat" component={ChatRouteScreen} options={wide ? { animation: still ? 'none' : 'fade' } : undefined} />
        <RootStack.Screen name="ProjectDetail" component={ProjectDetailScreen} />
        <RootStack.Screen name="ProjectChats" component={ProjectChatsScreen} />
        <RootStack.Screen
          name="ProjectEdit"
          component={ProjectEditScreen}
          options={{ presentation: 'modal', animation: still ? 'none' : 'slide_from_bottom', gestureDirection: 'vertical' }}
        />
        <RootStack.Screen name="KnowledgeBase" component={KnowledgeBaseScreen} />
        <RootStack.Screen name="DocumentPreview" component={DocumentPreviewScreen} />
        <RootStack.Screen name="SettingsGroup" component={SettingsGroupScreen} />
        <RootStack.Screen name="ModelSettings" component={ModelSettingsScreen} />
        <RootStack.Screen name="RemoteServers" component={RemoteServersScreen} />
        <RootStack.Screen name="RemoteServerEditor" component={RemoteServerEditorScreen} />
        <RootStack.Screen name="DeviceInfo" component={DeviceInfoScreen} />
        <RootStack.Screen name="StorageSettings" component={StorageSettingsScreen} />
        <RootStack.Screen name="SearchModel" component={SearchModelScreen} />
        <RootStack.Screen name="FeaturesSettings" component={FeaturesSettingsScreen} />
        <RootStack.Screen name="SecuritySettings" component={SecuritySettingsScreen} />
        <RootStack.Screen name="EngineUpdates" component={EngineUpdatesScreen} />
        <RootStack.Screen
          name="ProDetail"
          component={ProDetailScreen}
          options={{ headerShown: false, animation: still ? 'none' : 'slide_from_bottom' }}
        />
        <RootStack.Screen
          name="About"
          component={AboutScreen}
          options={{ headerShown: false }}
        />
        <RootStack.Screen name="Guide" component={GuideScreen} />
        <RootStack.Screen name="GuideTopic" component={GuideTopicScreen} />
        <RootStack.Screen name="AnalyticsInfo" component={AnalyticsInfoScreen} />
        <RootStack.Screen name="Language" component={LanguageScreen} />
        <RootStack.Screen name="Tools" component={ToolsScreen} />
        <RootStack.Screen name="WebSearchSettings" component={WebSearchSettingsScreen} />
        <RootStack.Screen name="Gateway" component={GatewayScreen} />
        <RootStack.Screen
          name="DownloadManager"
          component={DownloadManagerScreen}
          options={{ presentation: 'modal', animation: still ? 'none' : 'slide_from_bottom', gestureDirection: 'vertical' }}
        />
        {/* A stack screen, not a modal: its Videos, Animate and player screens push on top of it full screen. */}
        <RootStack.Screen name="Gallery" component={GalleryScreen} />
        {/* The image and the video player are routes, never modals: Back and the swipe close them. */}
        <RootStack.Screen
          name="GalleryImage"
          component={GalleryImageScreen}
          options={{ animation: still ? 'none' : 'fade', contentStyle: { backgroundColor: '#000' } }}
        />
        <RootStack.Screen name="GalleryVideo" component={GalleryVideoScreen} />
        {registeredScreens.map(s => (
          <RootStack.Screen
            key={s.name}
            name={s.name as any}
            component={withFeatureGate(s.name, s.component)}
            options={s.options as any}
          />
        ))}
      </RootStack.Navigator>
  );
};
