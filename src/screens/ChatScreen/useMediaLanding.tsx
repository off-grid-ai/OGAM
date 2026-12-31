import React, { useCallback, useEffect, useRef } from 'react';
import { FlatList, View, type LayoutChangeEvent } from 'react-native';
import type { Message } from '../../types';

/** After the chat's own follow-the-reply scrolls (100 ms), so this one is the last word. */
const LAND_AFTER_MS = 250;

interface MediaLanding {
  listRef: React.RefObject<FlatList | null>;
  listHeight: () => number;
  rows: Message[];
  /** The chat has finished opening: what was already there does not move the list. */
  settled: boolean;
  /** The person is at the end of the chat, not reading further up. */
  following: () => boolean;
  onLand: () => void;
}

const showsMedia = (row: Message): boolean => row.role === 'assistant' && !!row.attachments?.length;

/**
 * A new picture or clip taller than the list (the keyboard is up) lands at its top. Following the end
 * showed only its caption and buttons, with the picture itself above the screen (Nord 5, 31 Dec 2026).
 */
export function useMediaLanding({ listRef, listHeight, rows, settled, following, onLand }: MediaLanding) {
  const seen = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const rowLaidOut = (row: Message, index: number, event: LayoutChangeEvent) => {
    if (!showsMedia(row) || seen.current.has(row.id)) return;
    seen.current.add(row.id);
    const tall = event.nativeEvent.layout.height > listHeight();
    if (!settled || !tall || index !== rows.length - 1 || !following()) return;
    timer.current = setTimeout(() => {
      onLand();
      listRef.current?.scrollToIndex({ index, viewPosition: 0, animated: true });
    }, LAND_AFTER_MS);
  };
  const latest = useRef(rowLaidOut);
  latest.current = rowLaidOut;

  /** Every row gets the same wrapper, so a reply that turns into a picture is not mounted anew. */
  return useCallback(
    (row: Message, index: number, node: React.ReactElement) => (
      <View onLayout={event => latest.current(row, index, event)} testID={`chat-row-${row.id}`}>{node}</View>
    ),
    [],
  );
}
