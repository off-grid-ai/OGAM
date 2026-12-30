import React, {
  useRef,
  useEffect,
  useLayoutEffect,
  useState,
  useCallback,
} from 'react';
import {
  View,
  Text,
  TouchableWithoutFeedback,
  Modal,
  Animated,
  Easing,
  PanResponder,
  Dimensions,
  Platform,
  useWindowDimensions,
  Keyboard,
  type LayoutChangeEvent,
} from 'react-native';
import { TouchableOpacity } from './Touchable';
import { LiftedAboveKeyboard } from './ScrollView';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/Feather';
import { useTheme, useThemedStyles } from '../theme';
import { createStyles } from './AppSheet.styles';
import { sheetHidden, sheetShown } from '../services/analytics/interactions';
import { useReducedMotion } from '../hooks/useReducedMotion';

// Read at use, never once at load: iPad Split View, Stage Manager and DeX windows resize while the app runs.
const windowHeight = (): number => Dimensions.get('window').height;

export interface AppSheetProps {
  visible: boolean;
  onClose: () => void;
  /**
   * Fired AFTER the sheet has fully closed (close animation done, modal hidden).
   * Use this to safely present another sheet without colliding with this one's
   * dismissal — iOS can't present a modal while another is mid-dismiss.
   */
  onClosed?: () => void;
  onHeaderClosePress?: () => void;
  onBackPress?: () => void;
  snapPoints?: (string | number)[];
  enableDynamicSizing?: boolean;
  title?: string;
  /** The header's dismiss button; empty hides it (the sheet still closes by swipe or backdrop). */
  closeLabel?: string;
  showHeader?: boolean;
  showHandle?: boolean;
  elevation?: 'level3' | 'level4';
  /** Prevent every user-driven dismissal path while a critical action runs. */
  dismissible?: boolean;
  /**
   * A fixed name for analytics (docs/ANALYTICS.md): while open, the sheet counts as the screen
   * `<screen>:<sheet>`. Never the title or anything the person typed.
   */
  sheet?: string;
  children: React.ReactNode;
}

function resolveSnapPoint(snap: string | number, height: number): number {
  if (typeof snap === 'number') return snap;
  if (typeof snap === 'string' && snap.endsWith('%')) {
    return (Number.parseFloat(snap) / 100) * height;
  }
  return height * 0.5;
}

function createSheetPanResponder({
  translateY,
  backdropOpacity,
  setModalVisible,
  onCloseRef,
  onClosedRef,
  dismissibleRef,
}: {
  translateY: Animated.Value;
  backdropOpacity: Animated.Value;
  setModalVisible: (v: boolean) => void;
  onCloseRef: React.MutableRefObject<() => void>;
  onClosedRef: React.MutableRefObject<(() => void) | undefined>;
  dismissibleRef: React.MutableRefObject<boolean>;
}) {
  const snapBack = () => {
    Animated.spring(translateY, {
      toValue: 0,
      damping: 28,
      stiffness: 300,
      useNativeDriver: true,
    }).start();
  };
  return PanResponder.create({
    // Taken at the first touch: Android never offers the drag to a view that let the touch start go by,
    // so a swipe did nothing there (Nord 5, 28 Dec 2026). A button in the title row still gets its own tap.
    onStartShouldSetPanResponder: () => dismissibleRef.current,
    onMoveShouldSetPanResponder: (_, { dy }) =>
      dismissibleRef.current && Math.abs(dy) > 8,
    onPanResponderTerminate: snapBack,
    onPanResponderMove: (_, { dy }) => {
      if (dismissibleRef.current && dy > 0) {
        translateY.setValue(dy);
      }
    },
    onPanResponderRelease: (_, { dy, vy }) => {
      if (!dismissibleRef.current) {
        snapBack();
        return;
      }
      if (dy > 80 || vy > 0.5) {
        Animated.parallel([
          Animated.timing(translateY, {
            toValue: windowHeight(),
            duration: 150,
            useNativeDriver: true,
          }),
          Animated.timing(backdropOpacity, {
            toValue: 0,
            duration: 150,
            useNativeDriver: true,
          }),
        ]).start(() => {
          setModalVisible(false);
          onCloseRef.current();
          onClosedRef.current?.();
        });
      } else {
        snapBack();
      }
    },
  });
}

/** While the named sheet is open it counts as the screen `<screen>:<sheet>` (docs/ANALYTICS.md). */
function useSheetAnalytics(visible: boolean, sheet: string | undefined): void {
  useEffect(() => {
    if (!visible || !sheet) return undefined;
    sheetShown(sheet);
    return () => sheetHidden(sheet);
  }, [visible, sheet]);
}

/**
 * The keyboard's height, so the sheet lifts above it. The slide-in runs on the native driver: a render
 * during it commits the slide's start value (off-screen) over the native position, and nothing renders
 * the sheet again when the slide ends. An input that focused as the sheet opened left the sheet below
 * the screen, behind its keyboard (iOS, Extend's "What happens next?"). A change during the slide waits
 * for it to land.
 *
 * Android counts the height from the navigation bar, and the sheet reaches below that, to the end of the
 * screen: the button at the foot of a form sat half behind the keyboard. There the sheet clears the
 * keyboard's own top edge.
 */
function useKeyboardHeight() {
  const containerHeight = useRef(0);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const slidingIn = useRef(false);
  const held = useRef<number | null>(null);
  useEffect(() => {
    const showEvent =
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent =
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const follow = (height: number) => {
      if (slidingIn.current) held.current = height;
      else setKeyboardHeight(height);
    };
    const showSub = Keyboard.addListener(showEvent, e =>
      follow(
        Platform.OS === 'android'
          ? Math.max(e.endCoordinates.height, containerHeight.current - (e.endCoordinates.screenY || Infinity))
          : e.endCoordinates.height,
      ),
    );
    const hideSub = Keyboard.addListener(hideEvent, () => follow(0));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);
  const slideStarted = useCallback(() => {
    slidingIn.current = true;
  }, []);
  const slideLanded = useCallback(() => {
    slidingIn.current = false;
    if (held.current !== null) setKeyboardHeight(held.current);
    held.current = null;
  }, []);
  const measure = useCallback((e: LayoutChangeEvent) => {
    containerHeight.current = e.nativeEvent.layout.height;
  }, []);
  return { keyboardHeight, slideStarted, slideLanded, measure };
}

export const AppSheet: React.FC<AppSheetProps> = ({
  visible,
  onClose,
  onClosed,
  onHeaderClosePress,
  onBackPress,
  snapPoints,
  enableDynamicSizing = false,
  title,
  closeLabel = 'Done',
  showHeader = true,
  showHandle = true,
  elevation = 'level3',
  dismissible = true,
  sheet,
  children,
}) => {
  useSheetAnalytics(visible, sheet);
  const { elevation: elevationTokens } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { bottom: bottomInset } = useSafeAreaInsets();
  // Subscribed, so an open sheet reflows when Split View, Stage Manager or DeX resizes the window.
  const { height: liveHeight } = useWindowDimensions();

  const [modalVisible, setModalVisible] = useState(false);
  const { keyboardHeight, slideStarted, slideLanded, measure } = useKeyboardHeight();
  const translateY = useRef(new Animated.Value(windowHeight())).current;
  const backdropOpacity = useRef(new Animated.Value(0)).current;

  // Stable dismissal handlers read only committed props. Render-phase writes can
  // leak values from a concurrent render that React later discards.
  const onCloseRef = useRef(onClose);
  const dismissibleRef = useRef(dismissible);
  const onClosedRef = useRef(onClosed);
  useLayoutEffect(() => {
    dismissibleRef.current = dismissible;
    onCloseRef.current = onClose;
    onClosedRef.current = onClosed;
  }, [dismissible, onClose, onClosed]);

  // Guards backdrop-tap dismiss during animate-in.
  // Using a ref (not state) so there are zero re-renders — a state-based
  // pointerEvents flip on the sheet caused the long-press finger-up event
  // to route to the backdrop and close the sheet before any button was tapped.
  //
  // Starts TRUE: when the modal first renders the sheet is still off-screen
  // (translateY=windowHeight()) so there is nothing to guard against.
  // animateIn() sets it to false, then back to true on completion.
  const backdropEnabled = useRef(true);
  // A sheet can be asked to animate after it has gone (a keyboard timer, a close racing an unmount).
  // Starting a native-driver animation then fails to find its view, so an unmounted sheet never animates.
  const mounted = useRef(true);

  // Calculate sheet max height from largest snap point
  const sheetMaxHeight = enableDynamicSizing
    ? liveHeight * 0.85
    : resolveSnapPoint(snapPoints?.[snapPoints.length - 1] || '50%', liveHeight);

  const levelTokens = elevationTokens[elevation];

  const still = useReducedMotion();
  // Animate in — use timing (not spring) so the .start() callback fires at a
  // guaranteed time. A spring only calls its callback when displacement <
  // restDisplacementThreshold (0.001px); from windowHeight() that can take
  // 1–2 s, leaving backdropEnabled=false the whole time and silently eating
  // every tap that lands even slightly outside a button's hit area.
  const animateIn = useCallback(() => {
    if (!mounted.current) return;
    backdropEnabled.current = false;
    slideStarted();
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: 0,
        duration: still ? 0 : 320,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(backdropOpacity, {
        toValue: Platform.OS === 'ios' ? 0.6 : 0.7,
        duration: still ? 0 : 250,
        useNativeDriver: true,
      }),
    ]).start(() => {
      backdropEnabled.current = true;
      if (mounted.current) slideLanded();
    });
  }, [translateY, backdropOpacity, slideStarted, slideLanded, still]);

  // Animate out then callback
  const animateOut = useCallback(
    (cb?: () => void) => {
      if (!mounted.current) {
        cb?.();
        return;
      }
      backdropEnabled.current = false;
      Animated.parallel([
        Animated.timing(translateY, {
          toValue: windowHeight(),
          duration: still ? 0 : 200,
          useNativeDriver: true,
        }),
        Animated.timing(backdropOpacity, {
          toValue: 0,
          duration: still ? 0 : 200,
          useNativeDriver: true,
        }),
      ]).start(() => cb?.());
    },
    [translateY, backdropOpacity, still],
  );

  // Track whether we should animate on next onShow
  const pendingAnimateIn = useRef(false);
  const pendingAnimationFrame = useRef<ReturnType<
    typeof requestAnimationFrame
  > | null>(null);

  const animateInIfPending = useCallback(() => {
    if (!pendingAnimateIn.current) return;
    pendingAnimateIn.current = false;
    animateIn();
  }, [animateIn]);

  const showModal = useCallback(() => {
    // Start below the window as it is now: it may have grown (Split View, DeX) since the sheet last closed.
    translateY.setValue(windowHeight());
    setModalVisible(true);
    // Modal.onShow is not guaranteed when a transparent modal is reused.
    if (pendingAnimationFrame.current !== null) {
      cancelAnimationFrame(pendingAnimationFrame.current);
    }
    pendingAnimationFrame.current = requestAnimationFrame(() => {
      pendingAnimationFrame.current = null;
      animateInIfPending();
    });
  }, [animateInIfPending]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pendingAnimationFrame.current !== null) {
        cancelAnimationFrame(pendingAnimationFrame.current);
      }
    };
  }, []);

  useEffect(() => {
    if (visible) {
      // A presented sheet must not dismiss the keyboard after its input takes focus.
      if (modalVisible) return;
      pendingAnimateIn.current = true;
      // Dismiss keyboard first, then open — prevents animation conflict
      const keyboardVisible = Keyboard.isVisible?.() ?? false;
      if (keyboardVisible) {
        Keyboard.dismiss();
        let opened = false;
        const openOnce = () => {
          if (opened) return;
          opened = true;
          showModal();
        };
        const sub = Keyboard.addListener('keyboardDidHide', () => {
          sub.remove();
          openOnce();
        });
        // Safety timeout in case the event never fires
        const timeout = setTimeout(() => {
          sub.remove();
          openOnce();
        }, 400);
        return () => {
          clearTimeout(timeout);
          sub.remove();
        };
      }
      showModal();
    } else if (modalVisible) {
      // The Modal shows only while `visible`, so its view is already gone here: animating it out
      // targets a view that no longer exists. Close at once, as the screen already shows it.
      backdropEnabled.current = false;
      setModalVisible(false);
      onClosedRef.current?.();
    }
  }, [modalVisible, showModal, visible]);

  // Called by Modal when the Dialog is fully rendered and ready for touch
  const handleModalShow = useCallback(() => {
    animateInIfPending();
  }, [animateInIfPending]);

  // User-initiated dismiss (backdrop tap, Done button, swipe).
  // Backdrop taps are gated by backdropEnabled to prevent the long-press
  // finger-up event from closing the sheet before any action can be taken.
  const dismiss = useCallback(() => {
    if (!dismissibleRef.current) return;
    animateOut(() => {
      setModalVisible(false);
      onCloseRef.current();
      onClosedRef.current?.();
    });
  }, [animateOut]);

  const handleBackdropPress = useCallback(() => {
    if (dismissibleRef.current && backdropEnabled.current) {
      dismiss();
    }
  }, [dismiss]);

  // Swipe-to-dismiss on handle
  const panResponder = useRef(
    createSheetPanResponder({
      translateY,
      backdropOpacity,
      setModalVisible,
      onCloseRef,
      onClosedRef,
      dismissibleRef,
    }),
  ).current;

  if (!modalVisible && !visible) {
    return null;
  }

  return (
    <Modal
      // The controlled prop owns native visibility. If an exit animation is
      // interrupted, a stale internal flag must not keep an invisible native
      // modal above the current screen and consume its touches.
      visible={visible && modalVisible}
      transparent
      animationType="none"
      onRequestClose={dismiss}
      onShow={handleModalShow}
      statusBarTranslucent
      hardwareAccelerated
    >
      <View style={styles.container} onLayout={measure}>
        {/* Backdrop — gated by backdropEnabled ref so the long-press
            finger-up can't close the sheet during animate-in */}
        <TouchableWithoutFeedback onPress={handleBackdropPress}>
          <Animated.View
            style={[styles.backdrop, { opacity: backdropOpacity }]}
          />
        </TouchableWithoutFeedback>

        {keyboardHeight > 0 && (
          <View
            testID="app-sheet-keyboard-underlay"
            pointerEvents="none"
            style={[
              styles.keyboardUnderlay,
              { height: keyboardHeight, backgroundColor: levelTokens.backgroundColor },
            ]}
          />
        )}

        {/* Sheet */}
        <Animated.View
          style={[
            styles.sheet,
            {
              ...(enableDynamicSizing
                ? { maxHeight: liveHeight * 0.85 - keyboardHeight }
                : { height: sheetMaxHeight - keyboardHeight }),
              backgroundColor: levelTokens.backgroundColor,
              borderTopLeftRadius: levelTokens.borderRadius,
              borderTopRightRadius: levelTokens.borderRadius,
              borderTopWidth: levelTokens.borderTopWidth,
              borderColor: levelTokens.borderColor,
              transform: [{ translateY }],
              marginBottom: keyboardHeight,
            },
          ]}
        >
          {/* The handle and the title row: drag either down to close */}
          <View {...panResponder.panHandlers}>
          {showHandle && (
            <View style={styles.handleContainer}>
              <View
                style={[
                  styles.handle,
                  {
                    width: elevationTokens.handle.width,
                    height: elevationTokens.handle.height,
                    backgroundColor: elevationTokens.handle.backgroundColor,
                    borderRadius: elevationTokens.handle.borderRadius,
                  },
                ]}
              />
            </View>
          )}

          {/* Header */}
          {showHeader && title ? (
            <View style={styles.header}>
              {onBackPress ? (
                <TouchableOpacity
                  testID="app-sheet-back"
                  onPress={onBackPress}
                  style={styles.headerBack}
                  accessibilityRole="button"
                  accessibilityLabel="Back to all models"
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                >
                  <Icon name="chevron-left" size={18} style={styles.headerBackIcon} />
                </TouchableOpacity>
              ) : null}
              <Text style={styles.headerTitle} numberOfLines={1} testID="app-sheet-title">
                {title}
              </Text>
              {closeLabel ? (
                <TouchableOpacity
                  testID="app-sheet-close"
                  style={styles.headerCloseButton}
                  onPress={() => {
                    if (!dismissibleRef.current) return;
                    (onHeaderClosePress || dismiss)();
                  }}
                  // A 44 pt frame, whatever the word's size (hand test 34 measured 34 x 16).
                  accessibilityRole="button"
                  accessibilityLabel={closeLabel}
                >
                  <Text style={styles.headerClose}>{closeLabel}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
          </View>

          {/* Content */}
          <LiftedAboveKeyboard.Provider value={true}>{children}</LiftedAboveKeyboard.Provider>

          {/* Bottom safe area spacer — hidden when keyboard is up (keyboard height includes it) */}
          {bottomInset > 0 && keyboardHeight === 0 && (
            <View
              testID="bottom-safe-area-spacer"
              style={{ height: bottomInset }}
            />
          )}
        </Animated.View>
      </View>
    </Modal>
  );
};
