import React from 'react';
import { View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { AliveScreen } from '../components/AliveScreen';
import { ScreenHeader } from '../components/ScreenHeader';
import { ScrollView } from '../components/ScrollView';
import { SCROLL_DEPTH_PROPS } from '../constants/scrollDepth';
import { useFocusTrigger } from '../hooks/useFocusTrigger';
import { useOpenSync } from '../hooks/useOpenSync';
import { useHasRegisteredScreen } from '../navigation/screenRegistry';
import type { RootStackParamList } from '../navigation/types';
import { useTheme, useThemedStyles } from '../theme';
import { useSendFeedback } from '../hooks/useSendFeedback';
import { SettingsAnalyticsSection } from './SettingsAnalyticsSection';
import { SettingsCommunitySections } from './SettingsCommunitySections';
import { SettingsUiSection } from './SettingsUiSection';
import { SettingsNavRow } from './SettingsNavRow';
import { settingsGroups, type SettingsRow } from './settingsGroups';
import { createStyles } from './SettingsScreen.styles';

/** One group of Settings: a list of pages, or the settings themselves. */
export const SettingsGroupScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { group: id } = useRoute<RouteProp<RootStackParamList, 'SettingsGroup'>>().params;
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const focusTrigger = useFocusTrigger();
  const sendFeedback = useSendFeedback();
  const hasSync = useHasRegisteredScreen('Sync');
  const { isSyncUnlocked, openSync } = useOpenSync();
  const syncState = isSyncUnlocked ? 'unlocked' : 'locked';
  const groups = settingsGroups(hasSync ? syncState : 'none');
  const group = groups.find(candidate => candidate.id === id) ?? groups[0];

  const open = ({ screen }: SettingsRow) => {
    if (screen === 'Sync') openSync();
    // Document search has one home, the Models tab's Documents; a second screen here copied it (hand test 84).
    else if (screen === 'SearchModel') navigation.navigate('Main', { screen: 'ModelsTab', params: { initialTab: 'embedding' } });
    else navigation.navigate(screen as 'StorageSettings');
  };

  const look = { focusTrigger, styles, colors };

  return (
    <AliveScreen style={styles.container} edges={['top']} testID={`settings-group-${group.id}`}>
      <ScreenHeader title={group.title} onBack={() => navigation.goBack()} />
      <ScrollView {...SCROLL_DEPTH_PROPS} style={styles.scrollView} contentContainerStyle={styles.content}>
        {group.id === 'ui' ? <SettingsUiSection {...look} /> : null}
        {group.id === 'community' ? <SettingsCommunitySections {...look} onSendFeedback={sendFeedback} /> : null}
        {group.id === 'analytics' ? <SettingsAnalyticsSection {...look} onWhatWeShare={() => navigation.navigate('AnalyticsInfo')} /> : null}
        {group.rows.length > 0 ? (
        <View style={styles.navSection}>
          {group.rows.map((row, index) => (
            <SettingsNavRow
              key={row.screen}
              item={row}
              index={index}
              focusTrigger={focusTrigger}
              styles={styles}
              colors={colors}
              style={[styles.navItem, index === group.rows.length - 1 && styles.navItemLast]}
              onPress={() => open(row)}
              testID={row.testID}
            />
          ))}
        </View>
        ) : null}
      </ScrollView>
    </AliveScreen>
  );
};
