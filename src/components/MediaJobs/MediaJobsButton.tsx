import React, { useCallback, useEffect, useState } from 'react';
import { MediaJobsIcon } from './MediaJobsIcon';
import { MediaJobsSheet, type MediaJobsSheetProps } from './MediaJobsSheet';
import { useMediaJobs } from './useMediaJobs';

type MediaJobsButtonProps = Omit<MediaJobsSheetProps, 'jobs' | 'visible' | 'onClose'> & {
  /** Held by the chat: a failed picture's question opens the same sheet. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** The chat header's media icon and the sheet it opens. Nothing at all when nothing is being made. */
export const MediaJobsButton: React.FC<MediaJobsButtonProps> = ({ open, onOpenChange, ...props }) => {
  const jobs = useMediaJobs(props.conversationId);
  // The failures already looked at: a new one turns the icon red again.
  const [seen, setSeen] = useState<readonly string[]>([]);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const failureIds = jobs.failures.map(f => f.id).join(' ');
  useEffect(() => {
    const now = failureIds.split(' ');
    // One that has gone is forgotten: the same failure coming back is news again.
    setSeen(before => (open ? now : before.filter(id => now.includes(id))));
  }, [open, failureIds]);

  return (
    <>
      {(jobs.count > 0 || jobs.failures.length > 0) && (
        <MediaJobsIcon
          count={jobs.count}
          fraction={jobs.fraction}
          failed={jobs.failures.some(f => !seen.includes(f.id))}
          onPress={() => onOpenChange(true)}
        />
      )}
      <MediaJobsSheet {...props} jobs={jobs} visible={open} onClose={close} />
    </>
  );
};
