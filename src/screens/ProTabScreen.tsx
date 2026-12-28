/**
 * The Pro tab: every Pro feature on this phone, one tap from its door. With Pro a row opens the
 * feature; without it, the row opens the feature's page in the info guide, which says what it does
 * and has Get Pro. The list is the guide's own (@offgrid/models), so the two never disagree.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { ScrollView } from '../components/ScrollView';
import { boostPromoCopy } from '@offgrid/models';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/Feather';
import { TouchableOpacity } from '../components/Touchable';
import { ScreenHeader } from '../components/ScreenHeader';
import { ScreenField } from '../components/LivingField';
import { ProUpsellBanner } from '../components/settings/ProUpsellBanner';
import { CustomAlert, hideAlert, showAlert, initialAlertState, type AlertState } from '../components';
import { useOpenBoost } from '../hooks/useOpenBoost';
import { useTheme, useThemedStyles } from '../theme';
import { useAppStore } from '../stores';
import { selectHasProAccess } from '../stores/proAccessSlice';
import { useGetPro } from '../hooks/useGetPro';
import { useFocusTrigger } from '../hooks/useFocusTrigger';
import { SCROLL_DEPTH_PROPS } from '../constants/scrollDepth';
import type { RootStackParamList } from '../navigation/types';
import { mobileGuideTopics } from './GuideScreen/guideTopics';
import { useGuideAction } from './GuideScreen/useGuideAction';
import { GuideTiles } from './GuideScreen/GuideTiles';
import { GUIDE_GROUPS } from './GuideScreen/guideTopics';
import { SectionLabel } from '../components/SectionLabel';
import { createStyles } from './SettingsScreen.styles';
import { useWideLayout } from '../hooks/useWideLayout';

export const ProTabScreen: React.FC = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { wide } = useWideLayout();
  const hasPro = useAppStore(selectHasProAccess);
  const getPro = useGetPro();
  const focusTrigger = useFocusTrigger();
  const actionFor = useGuideAction();
  const topics = useMemo(() => mobileGuideTopics(), []);
  const features = useMemo(() => topics.filter(t => t.pro && t.where === 'phone'), [topics]);
  // Wide: under the two columns, real screens of Pro features fill the rest of the window.
  const pictureIds = useMemo(
    () => features.filter(t => t.media).slice(0, PICTURE_COUNT).map(t => t.id),
    [features],
  );
  const [columnsHeight, setColumnsHeight] = useState<number | undefined>(undefined);
  const [alertState, setAlertState] = useState<AlertState>(initialAlertState);
  const openBoost = useOpenBoost('pro_tab', useCallback(
    () => setAlertState(showAlert("You're offline", 'Connect to the internet to see the offer.')),
    [],
  ));
  // Off Grid AI beyond this phone: Boost's cloud models, the desktop app and the browser extension.
  const elsewhere = [
    { key: 'boost', icon: 'cloud', title: 'Boost', line: BOOST.line, external: true, onPress: openBoost },
    ...([['computer', 'Desktop'], ['extension', 'Browser extension']] as const).flatMap(([id, title]) => {
      const topic = topics.find(t => t.id === id);
      const action = topic ? actionFor(topic) : null;
      return topic && action
        ? [{
          key: id,
          icon: topic.icon,
          title,
          // A paired desktop is one tap away: the row says Open, not the pitch.
          line: action.external ? topic.tagline : action.label,
          external: action.external,
          onPress: action.onPress,
        }]
        : [];
    }),
  ];

  // Every Pro feature on this phone, in the guide's groups: under the Pro card on a phone, its own
  // column on a wide window.
  const featureList = (
    <View>
      {GUIDE_GROUPS.map(group => {
        const inGroup = features.filter(topic => topic.group === group.id);
        if (inGroup.length === 0) return null;
        return (
          <View key={group.id}>
            <SectionLabel title={group.title} />
            <View style={styles.navSection}>
              {inGroup.map((topic, index) => {
                const action = actionFor(topic);
                const opens = hasPro && action && !action.locked;
                return (
                  <TouchableOpacity
                    key={topic.id}
                    style={[styles.navItem, index === inGroup.length - 1 && styles.navItemLast]}
                    onPress={() => (opens ? action.onPress() : navigation.navigate('GuideTopic', { id: topic.id }))}
                    accessibilityRole="button"
                    accessibilityLabel={`${topic.label}. ${topic.tagline}`}
                    testID={`pro-tab-${topic.id}`}
                  >
                    <View style={styles.navItemIcon}>
                      <Icon name={topic.icon} size={16} color={colors.textSecondary} />
                    </View>
                    <View style={styles.navItemContent}>
                      <Text style={styles.navItemTitle}>{topic.label}</Text>
                      <Text style={styles.navItemDesc} numberOfLines={2}>{topic.tagline}</Text>
                    </View>
                    <Icon name={opens ? 'chevron-right' : 'info'} size={16} color={colors.textMuted} />
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']} testID="pro-tab-screen">
      <ScreenField />
      <ScreenHeader title="Pro" variant="tab" />
      <ScrollView
        {...SCROLL_DEPTH_PROPS}
        // Wide: the columns take their own height (measured), so the pictures below get the rest.
        style={wide ? [styles.proColumnsWide, { height: columnsHeight }] : styles.scrollView}
        onContentSizeChange={wide ? (_w: number, h: number) => setColumnsHeight(h) : undefined}
        // The columns hold no text field; the keyboard spacer would count as content.
        keyboardAware={!wide}
        contentContainerStyle={styles.content}
      >
        {/* A wide window is two columns that fill it: Pro, the licence and Off Grid AI elsewhere on
            the left, every Pro feature on the right. A phone keeps one column in the same order. */}
        {/* A new key lays the columns out afresh when an open Fold or iPad is turned: reshaped in place they keep the
            phone's widths and run off the right edge (Pixel Fold, 28 Dec 2026). */}
        <View key={wide ? 'wide' : 'stack'} style={wide ? styles.wideColumns : undefined}>
          <View style={wide ? styles.wideColumn : undefined}>
            {hasPro ? null : (
              <ProUpsellBanner
                trigger={focusTrigger}
                onGetPro={() => getPro('pro-tab')}
                onEnterKey={() => navigation.navigate('ProDetail', { unlock: true })}
              />
            )}
            {wide ? null : featureList}
            {/* With Pro: the licence. Without it: the key field, so a key bought on the web is one tap
                away and never behind the checkout page. */}
            <TouchableOpacity
              style={[styles.navSection, styles.navItem, styles.navItemLast]}
              onPress={() => navigation.navigate('ProDetail', hasPro ? undefined : { unlock: true })}
              accessibilityRole="button"
              accessibilityLabel={hasPro ? 'Your licence' : 'I have a license key'}
              testID="pro-tab-licence"
            >
              <View style={styles.navItemIcon}>
                <Icon name={hasPro ? 'award' : 'key'} size={16} color={colors.textSecondary} />
              </View>
              <View style={styles.navItemContent}>
                <Text style={styles.navItemTitle}>{hasPro ? 'Your licence' : 'I have a license key'}</Text>
                <Text style={styles.navItemDesc}>
                  {hasPro ? 'Devices, renewal and restore' : 'Paste the key from your email'}
                </Text>
              </View>
              <Icon name="chevron-right" size={16} color={colors.textMuted} />
            </TouchableOpacity>
            <View style={styles.navSection}>
              {elsewhere.map((card, index) => (
                <TouchableOpacity
                  key={card.key}
                  style={[styles.navItem, index === elsewhere.length - 1 && styles.navItemLast]}
                  onPress={card.onPress}
                  accessibilityRole="button"
                  accessibilityLabel={`${card.title}. ${card.line}`}
                  testID={`pro-tab-card-${card.key}`}
                >
                  <View style={styles.navItemIcon}>
                    <Icon name={card.icon} size={16} color={colors.textSecondary} />
                  </View>
                  <View style={styles.navItemContent}>
                    <Text style={styles.navItemTitle}>{card.title}</Text>
                    <Text style={styles.navItemDesc} numberOfLines={2}>{card.line}</Text>
                  </View>
                  <Icon name={card.external ? 'external-link' : 'chevron-right'} size={16} color={colors.textMuted} />
                </TouchableOpacity>
              ))}
            </View>
          </View>
          {wide ? (
            <View style={styles.wideColumn}>
                {featureList}
            </View>
          ) : null}
        </View>
      </ScrollView>
      {wide && pictureIds.length > 0 ? (
        <View style={styles.proPictures}>
          <GuideTiles
            ids={pictureIds}
            only
            onPick={id => navigation.navigate('GuideTopic', { id })}
            testIDPrefix="pro-tab-picture"
          />
        </View>
      ) : null}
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

const BOOST = boostPromoCopy('phone');
/** How many Pro features a wide window shows as pictures under the columns. */
const PICTURE_COUNT = 4;

