/**
 * The question a person is waiting on. It turns "sent a message, got nothing" into one `reply_missed` that says
 * how far the reply had got (docs/ANALYTICS.md). It holds times and fixed codes only: never the message, the
 * chat or its id.
 */
export type ReplyStage = 'model_downloading' | 'model_loading' | 'waiting' | 'before_first_word' | 'writing';

export interface MissedReply {
  stage: ReplyStage;
  /** `left`: the app went to the background first. `blocked`: something had already failed. */
  end: 'left' | 'blocked';
  waited_ms: number;
  first_ever: boolean;
  error_code?: string;
}

interface Wait {
  sentAt: number;
  firstEver: boolean;
  generating: boolean;
  writing: boolean;
  errorCode?: string;
}

export class ReplyWait {
  private wait: Wait | null = null;
  private loads = 0;

  sent(now: number): void {
    this.wait = { sentAt: now, firstEver: false, generating: false, writing: false };
  }

  /** Known a moment after the send, once the disk says so. */
  firstEver(): void {
    if (this.wait) this.wait.firstEver = true;
  }

  loadStarted(): void {
    this.loads += 1;
  }

  loadEnded(errorCode?: string): void {
    this.loads = Math.max(0, this.loads - 1);
    this.failed(errorCode);
  }

  /** What failed on the way to the reply. A later success clears it. */
  failed(errorCode: string | undefined): void {
    if (this.wait) this.wait.errorCode = errorCode;
  }

  generationStarted(): void {
    if (!this.wait) return;
    this.wait.generating = true;
    this.wait.writing = false;
    this.wait.errorCode = undefined;
  }

  /** Words of the reply are on the screen. */
  wordsShown(): void {
    if (this.wait) this.wait.writing = true;
  }

  /** The reply ended, well or not: `generation_finished` tells that story. */
  answered(): void {
    this.wait = null;
  }

  /** The person left. Told once per message; null when nobody was waiting. */
  left(now: number, chatModelDownloading: boolean): MissedReply | null {
    const wait = this.wait;
    if (!wait) return null;
    this.wait = null;
    return {
      stage: this.stage(wait, chatModelDownloading),
      end: wait.errorCode ? 'blocked' : 'left',
      waited_ms: Math.max(0, now - wait.sentAt),
      first_ever: wait.firstEver,
      error_code: wait.errorCode,
    };
  }

  forget(): void {
    this.wait = null;
  }

  private stage(wait: Wait, chatModelDownloading: boolean): ReplyStage {
    if (wait.writing) return 'writing';
    if (this.loads > 0) return 'model_loading';
    if (wait.generating) return 'before_first_word';
    return chatModelDownloading ? 'model_downloading' : 'waiting';
  }
}
