import type { ChatMessage } from '@ogai/react-native';
import { alternatingTurns } from '@offgrid/models';
import { Message, MediaAttachment } from '../types';
import { modelImageAttachments } from './llmImageInput';

/**
 * PRODUCT RULE: every voice note is transcribed (whisper) and ONLY its transcript is sent to the
 * model — the audio attachment is display/playback ONLY, never model input. So the llama message
 * builders NEVER attach audio as media. Sending the audio broke turns two ways:
 *  - the transcript is already in message.content, so the audio is redundant; and
 *  - the audio path is an absolute iOS container path that goes stale on reinstall/rebuild (new
 *    container UUID) → "File does not exist or cannot be opened", hard-failing every voice-mode turn
 *    in a persisted conversation (B9); a non-audio mmproj also throws "Failed to load media" (B5).
 * Returning [] unconditionally enforces the transcript-only contract for every model + state
 * (including a not-yet-transcribed note — which must not reach the model as raw audio either). */
function modelAudioAttachments(_attachments: MediaAttachment[] | undefined): MediaAttachment[] {
  return [];
}

export function formatLlamaMessages(messages: Message[], supportsVision: boolean, supportsAudio = false): string {
  let prompt = '';
  for (const message of messages.filter(m => !m.isSystemInfo)) {
    if (message.role === 'system') {
      prompt += `<|im_start|>system\n${message.content}<|im_end|>\n`;
    } else if (message.role === 'user') {
      let content = message.content;
      if (message.attachments && message.attachments.length > 0) {
        const imageMarkers = supportsVision
          ? modelImageAttachments(message.attachments).map(() => '<__media__>').join('')
          : '';
        const audioMarkers = supportsAudio
          ? modelAudioAttachments(message.attachments).map(() => '<__media__>').join('')
          : '';
        content = imageMarkers + audioMarkers + content;
      }
      prompt += `<|im_start|>user\n${content}<|im_end|>\n`;
    } else if (message.role === 'assistant') {
      prompt += `<|im_start|>assistant\n${message.content}<|im_end|>\n`;
    }
  }
  prompt += '<|im_start|>assistant\n';
  return prompt;
}

export function extractImageUris(messages: Message[]): string[] {
  const uris: string[] = [];
  for (const message of messages) {
    for (const attachment of modelImageAttachments(message.attachments)) {
      uris.push(attachment.uri);
    }
  }
  return uris;
}

/**
 * Format a tool call as plain text for the assistant message.
 * Avoids structured tool_calls which cause Jinja template errors
 * (C++ wants arguments as string, Jinja wants dict — can't satisfy both).
 */
function formatToolCallAsText(tc: { name: string; arguments: string }): string {
  const escapedName = JSON.stringify(tc.name);
  return `<tool_call>{"name":${escapedName},"arguments":${tc.arguments}}</tool_call>`;
}

function toFileUrl(uri: string, requireFilePrefix = false): string {
  if (requireFilePrefix) return uri.startsWith('file://') ? uri : `file://${uri}`;
  return uri.startsWith('file://') || uri.startsWith('http') ? uri : `file://${uri}`;
}

function buildMediaParts(message: Message, supportsAudio: boolean): Exclude<ChatMessage['content'], string | undefined> {
  const parts: Exclude<ChatMessage['content'], string | undefined> = [];
  for (const a of modelImageAttachments(message.attachments)) {
    parts.push({ type: 'image_url', image_url: { url: toFileUrl(a.uri) } });
  }
  if (supportsAudio) {
    for (const a of modelAudioAttachments(message.attachments)) {
      parts.push({ type: 'input_audio', input_audio: { format: a.audioFormat ?? 'wav', url: toFileUrl(a.uri, true) } });
    }
  }
  if (message.content) parts.push({ type: 'text', text: message.content });
  return parts;
}

/** The chat as OGAI-E takes it. Turns alternate from the user: Gemma 3's template refuses anything else. Pictures go
 *  only to a model that loaded its projector; any other model gets the words. */
export function buildOAIMessages(messages: Message[], { images = true, audio: supportsAudio = false }: { images?: boolean; audio?: boolean } = {}): ChatMessage[] {
  const turns = messages.filter(m => !m.isSystemInfo).map((message): ChatMessage => {
    if (message.role === 'tool') {
      const label = message.toolName || 'tool';
      return { role: 'user' as const, content: `[Tool Result: ${label}]\n${message.content}\n[End Tool Result]` };
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      const toolCallText = message.toolCalls.map(formatToolCallAsText).join('\n');
      return { role: 'assistant' as const, content: message.content ? `${message.content}\n${toolCallText}` : toolCallText };
    }
    const hasImage =
      images && message.role === 'user' && modelImageAttachments(message.attachments).length > 0;
    const hasAudio = supportsAudio && message.role === 'user' && modelAudioAttachments(message.attachments).length > 0;
    if (!hasImage && !hasAudio) return { role: message.role, content: message.content };
    return { role: message.role, content: buildMediaParts(message, supportsAudio) };
  });
  return alternatingTurns(turns);
}
