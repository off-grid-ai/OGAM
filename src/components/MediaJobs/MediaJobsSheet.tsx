import React, { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { videoSeam } from '../../bootstrap/videoSeam';
import { SLOTS, useSlot } from '../../bootstrap/slotRegistry';
import { imageGenerationService } from '../../services/imageGenerationService';
import { SPACING } from '../../constants';
import { AppSheet } from '../AppSheet';
import { Button } from '../Button';
import { ImageGenAdviceCard } from '../ImageGenAdviceCard';
import { ModelFailureCard } from '../ModelFailureCard';
import { PictureStepsCard } from '../PictureStepsCard';
import { ScrollView } from '../ScrollView';
import { ImageJobRow } from './ImageJobRow';
import type { MediaJobs } from './useMediaJobs';

/** A retry, or a clip going on after the app was away, starts within this: the sheet waits for it before it closes. */
const EMPTY_BEFORE_CLOSE_MS = 600;

export interface MediaJobsSheetProps {
  jobs: MediaJobs;
  visible: boolean;
  onClose: () => void;
  conversationId?: string | null;
  /** The chat's own Stop: the reply waiting for the picture ends with it. */
  onStop: () => void;
  onOpenGallery: () => void;
  onOpenImageSettings: () => void;
}

/** Pictures and clips in progress, with everything you can do about them. A finished one lands in its chat. */
export const MediaJobsSheet: React.FC<MediaJobsSheetProps> = ({
  jobs, visible, onClose, conversationId, onStop, onOpenGallery, onOpenImageSettings,
}) => {
  const VideoStatus = useSlot(SLOTS.videoStatus);
  const { image, video, failures } = jobs;
  // iOS cannot open a screen while a sheet is still closing.
  const afterClose = useRef<(() => void) | null>(null);
  const leaveFor = (go: () => void) => {
    afterClose.current = go;
    onClose();
  };

  const empty = !image && !video && failures.length === 0;
  useEffect(() => {
    if (!visible || !empty) return;
    const timer = setTimeout(onClose, EMPTY_BEFORE_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [visible, empty, onClose]);

  const cancel = (kind: 'image' | 'video') => {
    // One job of this chat: the chat's Stop, which also ends the reply around it. Otherwise only that job.
    const inThisChat = kind === 'image' || video?.conversationId === conversationId;
    if (jobs.count === 1 && inThisChat) onStop();
    else if (kind === 'image') imageGenerationService.cancelGeneration().catch(() => undefined);
    else videoSeam.cancel().catch(() => undefined);
  };

  return (
    <AppSheet
      visible={visible}
      onClose={onClose}
      onClosed={() => {
        const go = afterClose.current;
        afterClose.current = null;
        go?.();
      }}
      title="In progress"
      sheet="media-jobs"
      enableDynamicSizing
    >
      <ScrollView contentContainerStyle={styles.content} testID="media-jobs-sheet">
        {image && <PictureStepsCard onChange={() => leaveFor(onOpenImageSettings)} />}
        {image && (
          <View style={styles.job}>
            <View style={styles.pad}>
              <ImageJobRow state={image.state} remainingMs={image.remainingMs} />
            </View>
            <Button title="Cancel" variant="ghost" size="small" onPress={() => cancel('image')} testID="image-job-cancel" />
          </View>
        )}
        {image && <ImageGenAdviceCard />}
        {video && VideoStatus && (
          <View style={styles.job}>
            <VideoStatus conversationId={video.conversationId} />
            <Button title="Cancel" variant="ghost" size="small" onPress={() => cancel('video')} testID="video-job-cancel" />
          </View>
        )}
        <ModelFailureCard media conversationId={conversationId} onLeave={leaveFor} />
        <View style={styles.pad}>
          <Button title="See gallery" variant="secondary" onPress={() => leaveFor(onOpenGallery)} testID="media-jobs-gallery" />
        </View>
      </ScrollView>
    </AppSheet>
  );
};

const styles = {
  // Its parts bring the same side margin they have elsewhere.
  content: { paddingVertical: SPACING.lg, gap: SPACING.lg },
  pad: { paddingHorizontal: SPACING.lg },
  job: { gap: SPACING.sm },
};
