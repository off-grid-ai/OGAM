import { t } from '@offgrid/i18n';
import { OnboardingGroupsScreen } from '../screens/OnboardingPicks/OnboardingGroupsScreen';
import { OnboardingFeaturesScreen } from '../screens/OnboardingPicks/OnboardingFeaturesScreen';
import { OnboardingGuideScreen } from '../screens/OnboardingPicks/OnboardingGuideScreen';
import { WhatYouUseScreen } from '../screens/OnboardingPicks/WhatYouUseScreen';
import React, { useEffect } from 'react';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { Easing, View, StyleSheet } from 'react-native';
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
} from '../screens';
import {
  RootStackParamList,
  MainTabParamList,
} from './types';
import { useRegisteredScreens } from './screenRegistry';
import { ChatRouteScreen, ChatsTabScreen } from './wideChat';
import { useWideLayout } from '../hooks/useWideLayout';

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
    top: -6,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.primary,
  },
});

const TAB_FADE = {
  animation: 'timing' as const,
  config: { duration: 80, easing: Easing.out(Easing.quad) },
};

const mainTabsStyles = StyleSheet.create({
  container: { flex: 1 },
});

/** On an iPad or a DeX window the tabs become a rail down the left edge. */
const RAIL_WIDTH = 88;
/** Tabs that lay out their own width beside the rail on a wide window. */
const OWN_WIDTH_TABS = new Set(['HomeTab', 'ChatsTab', 'SettingsTab']);

// Main Tab Navigator
const MainTabs: React.FC = () => {
  const { colors, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomInset = Math.max(insets.bottom, 20);
  const tabBarHeight = 60 + bottomInset;
  const { wide, width, columnInset } = useWideLayout();
  // Beside the rail, a tab that lays out its own width fills the window (Home's columns, Chats' list and
  // chat); the rest keep a reading width until they get their own wide layout.
  const tabInset = columnInset(width - RAIL_WIDTH);

  return (
    <View style={mainTabsStyles.container}>
      <Tab.Navigator
        backBehavior="history"
        screenOptions={({ route }) => ({
          headerShown: false,
          animation: 'fade',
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
              sceneStyle: OWN_WIDTH_TABS.has(route.name)
                ? { backgroundColor: colors.background }
                : { paddingHorizontal: tabInset, backgroundColor: colors.background },
            }
            : {
              tabBarStyle: {
                backgroundColor: colors.surface,
                borderTopColor: colors.border,
                borderTopWidth: 1,
                height: tabBarHeight,
                paddingBottom: bottomInset,
                paddingTop: 10,
                ...shadows.medium,
              },
            }),
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.textMuted,
          tabBarIcon: ({ focused }) => (
            <TabBarIcon name={route.name} focused={focused} />
          ),
          tabBarLabelStyle: {
            fontSize: 11,
            fontWeight: '500' as const,
          },
        })}
      >
        <Tab.Screen
          name="HomeTab"
          component={HomeScreen}
          options={{ tabBarLabel: t('Home'), tabBarButtonTestID: 'home-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ChatsTab"
          component={ChatsTabScreen}
          options={{ tabBarLabel: t('Chats'), tabBarButtonTestID: 'chats-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ProjectsTab"
          component={ProjectsScreen}
          options={{ tabBarLabel: t('Projects'), tabBarButtonTestID: 'projects-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ModelsTab"
          component={ModelsScreen}
          options={{ tabBarLabel: t('Models'), tabBarButtonTestID: 'models-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="ProTab"
          component={ProTabScreen}
          options={{ tabBarLabel: t('Pro'), tabBarButtonTestID: 'pro-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
        <Tab.Screen
          name="SettingsTab"
          component={SettingsScreen}
          options={{ tabBarLabel: t('Settings'), tabBarButtonTestID: 'settings-tab' }}
          listeners={() => ({
            tabPress: () => { triggerHaptic('selection'); },
          })}
        />
      </Tab.Navigator>
    </View >
  );
};

/** Routes that lay out their own width on a wide window: the tabs, the chat beside its list, and the gallery's grid and viewers. */
const OWN_WIDTH_ROUTES = new Set(['Main', 'Chat', 'Gallery', 'GalleryImage', 'GalleryVideo']);

export const AppNavigator: React.FC = () => {
  const { colors } = useTheme();
  const { wide, width, columnInset } = useWideLayout();
  const stackInset = columnInset(width);
  const hasCompletedOnboarding = useAppStore((s) => s.hasCompletedOnboarding);
  // Picks started but not finished: a restart resumes on the first pick step.
  const pickingStarted = useAppStore((s) => s.onboardingPicks !== null);
  const downloadedModels = useAppStore((s) => s.downloadedModels);
  // Reactive: screens registered at runtime (Pro activation re-runs loadProFeatures)
  // mount as real routes live, so navigate('McpServers') works without an app restart.
  const registeredScreens = useRegisteredScreens();

  // Determine initial route
  let initialRoute: keyof RootStackParamList = pickingStarted ? 'OnboardingGroups' : 'Onboarding';
  if (hasCompletedOnboarding) {
    initialRoute = downloadedModels.length > 0 ? 'Main' : 'AutoSetup';
  }

  return (
      <RootStack.Navigator
        initialRouteName={initialRoute}
        screenOptions={({ route }) => ({
          headerShown: false,
          // On a wide window a pushed screen keeps a reading width, centred.
          contentStyle: wide && !OWN_WIDTH_ROUTES.has(route.name)
            ? { backgroundColor: colors.background, paddingHorizontal: stackInset }
            : { backgroundColor: colors.background },
          animation: 'slide_from_right',
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
          gestureDirection: 'horizontal',
        })}
      >
        <RootStack.Screen name="Onboarding" component={OnboardingScreen} />
        <RootStack.Screen name="OnboardingGroups" component={OnboardingGroupsScreen} />
        <RootStack.Screen name="OnboardingFeatures" component={OnboardingFeaturesScreen} />
        <RootStack.Screen name="OnboardingGuide" component={OnboardingGuideScreen} />
        <RootStack.Screen name="WhatYouUse" component={WhatYouUseScreen} />
        <RootStack.Screen name="AutoSetup" component={AutoSetupScreen} />
        <RootStack.Screen name="AdvancedSetup" component={AdvancedSetupScreen} />
        <RootStack.Screen name="Main" component={MainTabs} />
        {/* Wide: the chats list stays put beside the chat, so the chat fades in rather than sliding over it. */}
        <RootStack.Screen name="Chat" component={ChatRouteScreen} options={wide ? { animation: 'fade' } : undefined} />
        <RootStack.Screen name="ProjectDetail" component={ProjectDetailScreen} />
        <RootStack.Screen name="ProjectChats" component={ProjectChatsScreen} />
        <RootStack.Screen
          name="ProjectEdit"
          component={ProjectEditScreen}
          options={{ presentation: 'modal', animation: 'slide_from_bottom', gestureDirection: 'vertical' }}
        />
        <RootStack.Screen name="KnowledgeBase" component={KnowledgeBaseScreen} />
        <RootStack.Screen name="DocumentPreview" component={DocumentPreviewScreen} />
        <RootStack.Screen name="ModelSettings" component={ModelSettingsScreen} />
        <RootStack.Screen name="RemoteServers" component={RemoteServersScreen} />
        <RootStack.Screen name="RemoteServerEditor" component={RemoteServerEditorScreen} />
        <RootStack.Screen name="DeviceInfo" component={DeviceInfoScreen} />
        <RootStack.Screen name="StorageSettings" component={StorageSettingsScreen} />
        <RootStack.Screen name="SearchModel" component={SearchModelScreen} />
        <RootStack.Screen name="SecuritySettings" component={SecuritySettingsScreen} />
        <RootStack.Screen name="EngineUpdates" component={EngineUpdatesScreen} />
        <RootStack.Screen
          name="ProDetail"
          component={ProDetailScreen}
          options={{ headerShown: false, animation: 'slide_from_bottom' }}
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
        <RootStack.Screen
          name="DownloadManager"
          component={DownloadManagerScreen}
          options={{ presentation: 'modal', animation: 'slide_from_bottom', gestureDirection: 'vertical' }}
        />
        {/* A stack screen, not a modal: its Videos, Animate and player screens push on top of it full screen. */}
        <RootStack.Screen name="Gallery" component={GalleryScreen} />
        {/* The image and the video player are routes, never modals: Back and the swipe close them. */}
        <RootStack.Screen
          name="GalleryImage"
          component={GalleryImageScreen}
          options={{ animation: 'fade', contentStyle: { backgroundColor: '#000' } }}
        />
        <RootStack.Screen name="GalleryVideo" component={GalleryVideoScreen} />
        {registeredScreens.map(s => (
          <RootStack.Screen
            key={s.name}
            name={s.name as any}
            component={s.component}
            options={s.options as any}
          />
        ))}
      </RootStack.Navigator>
  );
};
