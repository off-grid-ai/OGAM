import { classifyImageIntent } from '@offgrid/models';
import { llmService } from './llm';
import { activeModelService } from './activeModelService';
import { DownloadedModel } from '../types';
import logger from '../utils/logger';

/** The video-request rule is shared with Desktop (@offgrid/models). */
export { isVideoRequest } from '@offgrid/models';

type Intent = 'image' | 'text';

interface ClassifyOptions {
  useLLM: boolean;
  classifierModel?: DownloadedModel | null;
  currentModelPath?: string | null;
  onStatusChange?: (status: string) => void;
}

// Cache for common patterns to avoid repeated LLM calls
const intentCache = new Map<string, Intent>();
const CACHE_MAX_SIZE = 100;

/**
 * Classify whether a message is asking to generate an image or requesting a text response.
 * Uses pattern matching first for speed, falls back to LLM classification if uncertain.
 */
class IntentClassifier {
  /**
   * Classify the intent of a message
   * @param message The user's message
   * @param options Classification options including LLM settings
   * @returns 'image' if requesting image generation, 'text' otherwise
   */
  async classifyIntent(message: string, options: ClassifyOptions | boolean = true): Promise<Intent> {
    // Handle legacy boolean parameter
    const opts: ClassifyOptions = typeof options === 'boolean'
      ? { useLLM: options }
      : options;

    const trimmedMessage = message.trim().toLowerCase();
    // Length only: the message is what the person typed and never goes in the log.
    const logMsg = `${trimmedMessage.length}ch`;

    // Check cache first
    const cacheKey = trimmedMessage.slice(0, 200); // Limit key size
    const cachedIntent = intentCache.get(cacheKey);
    if (cachedIntent) {
      logger.log(`[ROUTE-SM] classify CACHE intent=${cachedIntent} msg=${logMsg}`);
      return cachedIntent;
    }

    // The rule by pattern is shared with Desktop (@offgrid/models): null when it cannot tell.
    const patternResult = classifyImageIntent(trimmedMessage);
    if (patternResult !== null) {
      logger.log(`[ROUTE-SM] classify PATTERN intent=${patternResult} msg=${logMsg}`);
      this.cacheIntent(cacheKey, patternResult);
      return patternResult;
    }

    // If no clear pattern and LLM enabled, use it for classification
    if (opts.useLLM) {
      try {
        const llmResult = await this.classifyWithLLM(message, opts);
        logger.log(`[ROUTE-SM] classify LLM intent=${llmResult} msg=${logMsg}`);
        this.cacheIntent(cacheKey, llmResult);
        return llmResult;
      } catch (error) {
        logger.warn('[IntentClassifier] LLM classification failed:', error);
      }
    }

    // Default to text intent if uncertain
    logger.log(`[ROUTE-SM] classify DEFAULT→text (uncertain, llm=${opts.useLLM}) msg=${logMsg}`);
    return 'text';
  }

  /**
   * Use LLM for classification when pattern matching is uncertain
   */
  private async classifyWithLLM(message: string, opts: ClassifyOptions): Promise<Intent> {
    const classificationPrompt = `Is this message asking to create, generate, or draw an image? Reply only YES or NO.

Message: "${message.slice(0, 200)}"

Answer:`;

    let response = '';
    const classify = async (): Promise<void> => {
      opts.onStatusChange?.('Analyzing request...');
      if (!llmService.isModelLoaded()) {
        throw new Error('No model loaded for classification');
      }
      // Use a minimal completion with low token limit for speed
      await llmService.generateResponse(
        [
          {
            id: 'classify',
            role: 'user',
            content: classificationPrompt,
            timestamp: Date.now(),
          },
        ],
        {
          onStream: (data) => {
            if (data.content) response += data.content;
          },
        },
      );
    };

    const classifier = opts.classifierModel;
    if (classifier?.id && llmService.getLoadedModelPath() !== classifier.filePath) {
      logger.log('[IntentClassifier] Swapping to classifier model:', classifier.name);
      opts.onStatusChange?.(`Loading ${classifier.name}...`);
      // The service loads the classifier, then loads the chat model back and leaves the person's
      // selection as it was: the classifier never becomes the chat model.
      await activeModelService.withUtilityTextModel(classifier.id, async () => {
        await classify();
        opts.onStatusChange?.('Restoring text model...');
      });
    } else {
      await classify();
    }

    // Parse response
    const normalizedResponse = response.trim().toLowerCase();

    if (normalizedResponse.includes('yes')) {
      return 'image';
    }

    return 'text';
  }

  /**
   * Cache an intent classification
   */
  private cacheIntent(key: string, intent: Intent): void {
    // Prevent cache from growing too large
    if (intentCache.size >= CACHE_MAX_SIZE) {
      // Remove oldest entries (first 20%)
      const keysToRemove = Array.from(intentCache.keys()).slice(0, Math.floor(CACHE_MAX_SIZE * 0.2));
      keysToRemove.forEach(k => intentCache.delete(k));
    }
    intentCache.set(key, intent);
  }

  /**
   * Clear the intent cache
   */
  clearCache(): void {
    intentCache.clear();
  }

  /**
   * Quick check if message is likely an image request (without LLM)
   * Useful for UI hints before sending
   */
  quickCheck(message: string): Intent {
    const trimmedMessage = message.trim().toLowerCase();
    const patternResult = classifyImageIntent(trimmedMessage);
    return patternResult ?? 'text';
  }
}

export const intentClassifier = new IntentClassifier();
