// Changing the embedding model behind document search: download, check the model really embeds,
// then switch (store.commitEmbeddingModel). Documents re-embed with the new model as they are used.

import { embeddingService } from '../rag/embedding';
import { commitEmbeddingModel, type EmbeddingModelSelection } from './store';

export interface EmbeddingModelCandidate {
  id: string;
  name: string;
  size: number;
  downloadUrl: string;
  sha256?: string;
  /** A search model on one of your servers: chosen, not downloaded. */
  remote?: { serverId: string; model: string };
}

interface EmbeddingModelChange {
  busy: boolean;
  message: string;
  error: string;
  /** The model being installed, and how much of its file has arrived (0..1). */
  candidateId?: string;
  fraction?: number;
}

/** The sentence that says what went wrong; an engine error's technical detail follows a blank line. */
function headline(error: unknown): string {
  const first = (error instanceof Error ? error.message : String(error)).split('\n\n')[0].trim();
  return /[.!?]$/.test(first) ? first : `${first}.`;
}

class EmbeddingModelChanger {
  private change: EmbeddingModelChange = { busy: false, message: '', error: '' };
  private listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private last: EmbeddingModelCandidate | null | undefined;

  getChange = (): EmbeddingModelChange => this.change;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  cancel = (): void => {
    this.abort?.abort();
  };

  private report(busy: boolean, message: string, error = '', fraction?: number): void {
    this.change = { busy, message, error, candidateId: busy || error ? this.last?.id : undefined, fraction };
    this.listeners.forEach(listener => listener());
  }

  /** Clear a failed change's message (the row's Remove). */
  /** Clears a failed change. A change still running is left alone: only cancel stops it. */
  dismiss = (): void => {
    if (!this.change.busy) this.report(false, '');
  };

  /** Try the last model change again (the Download Manager's Retry). */
  retry = (): Promise<void> =>
    this.last === undefined ? Promise.resolve() : this.install(this.last);

  /** null switches back to the built-in model. */
  async install(candidate: EmbeddingModelCandidate | null): Promise<void> {
    if (this.change.busy) throw new Error('An embedding model change is already in progress.');
    const controller = new AbortController();
    this.abort = controller;
    this.last = candidate;
    let fraction: number | undefined;
    const progress = (message: string) => this.report(true, message, '', fraction);
    progress('Preparing model change...');
    try {
      const model: EmbeddingModelSelection | null = !candidate
        ? null
        : candidate.remote
          ? { id: candidate.id, name: candidate.name, filePath: '', size: 0, remote: candidate.remote }
          : await embeddingService.downloadModel(candidate, progress, controller.signal, value => {
              fraction = value;
            });
      await embeddingService.runExclusive(async () => {
        if (controller.signal.aborted) throw new Error('Model change cancelled');
        progress('Checking model compatibility...');
        await embeddingService.withRebuildModel(model, async () => {
          if (controller.signal.aborted) throw new Error('Model change cancelled');
          commitEmbeddingModel(model);
        }, controller.signal);
      });
      this.report(false, 'Search model changed. Documents update as you use them.');
    } catch (error) {
      // A cancel you asked for needs no message: the row goes back to how it was. A failure stays on
      // the model's row until you retry or dismiss it.
      if (controller.signal.aborted) this.report(false, '');
      else this.report(false, '', `${headline(error)} The previous model is still active.`);
      throw error;
    } finally {
      this.abort = null;
    }
  }
}

export const embeddingModelChanger = new EmbeddingModelChanger();
