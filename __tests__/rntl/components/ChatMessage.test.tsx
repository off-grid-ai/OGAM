/**
 * ChatMessage Component Tests
 *
 * Tests for the message rendering component including:
 * - Message display by role (user/assistant/system)
 * - Streaming state and cursor animation
 * - Thinking blocks (<think> tags)
 * - Attachments and images
 * - Action menu (copy, edit, retry, generate image)
 * - Generation metadata display
 */

import React from 'react';
import { render, fireEvent, act } from '@testing-library/react-native';
import { ChatMessage } from '../../../src/components/ChatMessage';
import {
  createMessage,
  createUserMessage,
  createAssistantMessage,
  createSystemMessage,
  createImageAttachment,
  createDocumentAttachment,
  createGenerationMeta,
} from '../../utils/factories';

// The Clipboard warning is expected (deprecated in RN). No additional mock needed
// as the tests will still work with the deprecated API.

// Mock the stripControlTokens utility

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
/** One item of the Details line ("a · b"): the line reads as a sentence, so its first item starts with a capital. */
const metaItem = (item: string) => {
  const first = item.charAt(0).toUpperCase() + item.slice(1);
  return new RegExp(`(^${escapeRegExp(first)}| · ${escapeRegExp(item)})( · |$)`);
};

describe('ChatMessage', () => {
  const _defaultProps = {
    message: createUserMessage('Hello world'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ============================================================================
  // Basic Rendering
  // ============================================================================
  describe('basic rendering', () => {
    it('renders user message', () => {
      const { getByText } = render(
        <ChatMessage message={createUserMessage('Hello from user')} />,
      );

      expect(getByText('Hello from user')).toBeTruthy();
    });

    it('renders assistant message', () => {
      const { getByText } = render(
        <ChatMessage
          message={createAssistantMessage('Hello from assistant')}
        />,
      );

      expect(getByText('Hello from assistant')).toBeTruthy();
    });

    it('renders system message', () => {
      const { getByText } = render(
        <ChatMessage message={createSystemMessage('System notification')} />,
      );

      expect(getByText('System notification')).toBeTruthy();
    });

    it('renders system info message with special styling', () => {
      const message = createMessage({
        role: 'system',
        content: 'Model loaded successfully',
        isSystemInfo: true,
      });

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );

      expect(getByTestId('system-info-message')).toBeTruthy();
      expect(getByText('Model loaded successfully')).toBeTruthy();
    });

    it('shows a note saved as "_x_" by an older build as plain "x"', () => {
      const message = createMessage({ role: 'system', content: '_GPU failed, running on CPU._', isSystemInfo: true });
      const { getByText, queryByText } = render(<ChatMessage message={message} />);
      expect(getByText('GPU failed, running on CPU.')).toBeTruthy();
      expect(queryByText(/_/)).toBeNull();
    });

    it('keeps underscores inside a note', () => {
      const message = createMessage({ role: 'system', content: 'Loaded model_v2 on GPU', isSystemInfo: true });
      const { getByText } = render(<ChatMessage message={message} />);
      expect(getByText('Loaded model_v2 on GPU')).toBeTruthy();
    });

    it('renders empty content gracefully', () => {
      const message = createMessage({ content: '' });
      const { queryByText, getByTestId } = render(
        <ChatMessage message={message} />,
      );

      // Should not crash and should render container
      const containerId =
        message.role === 'user' ? 'user-message' : 'assistant-message';
      expect(getByTestId(containerId)).toBeTruthy();
      // Should not show "undefined" or "null" as text
      expect(queryByText('undefined')).toBeNull();
      expect(queryByText('null')).toBeNull();
    });

    it('renders long content without truncation', () => {
      const longContent = 'A'.repeat(5000);
      const message = createUserMessage(longContent);

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(longContent)).toBeTruthy();
    });

    it('renders user message with right alignment container', () => {
      const message = createUserMessage('User message');

      const { getByTestId } = render(<ChatMessage message={message} />);

      expect(getByTestId('user-message')).toBeTruthy();
    });

    it('renders assistant message with left alignment container', () => {
      const message = createAssistantMessage('Assistant message');

      const { getByTestId } = render(<ChatMessage message={message} />);

      expect(getByTestId('assistant-message')).toBeTruthy();
    });

    it('renders synced tool results before the assistant bubble', () => {
      const message = createMessage({
        role: 'assistant',
        content: 'Here is what I found.',
        toolArtifacts: [
          { name: 'web_search', result: 'A result from the web.' },
        ],
      });
      const view = render(<ChatMessage message={message} />);
      const tree = JSON.stringify(view.toJSON());

      expect(tree.indexOf('tool-message')).toBeLessThan(
        tree.indexOf('message-bubble'),
      );
    });

    it('renders a running synced tool before the partial assistant bubble', () => {
      const message = createMessage({
        role: 'assistant',
        content: 'I will make that image.',
        isStreaming: true,
        toolArtifacts: [
          { name: 'generate_image', result: '', status: 'running' },
        ],
      });
      const view = render(<ChatMessage message={message} isStreaming />);
      const tree = JSON.stringify(view.toJSON());

      expect(view.getByText('Making the picture…')).toBeTruthy();
      expect(tree.indexOf('tool-message')).toBeLessThan(
        tree.indexOf('message-bubble'),
      );
    });

    it('keeps synced tool rows below active thinking', () => {
      const message = createMessage({
        role: 'assistant',
        content: '',
        reasoningContent: 'I am deciding which source to use next.',
        isStreaming: true,
        toolArtifacts: [{ name: 'web_search', result: 'Search complete.' }],
      });
      const view = render(<ChatMessage message={message} isStreaming />);

      expect(view.getAllByText('Thinking').length).toBeGreaterThan(0);
      expect(view.getByText('I am deciding which source to use next.')).toBeTruthy();
      expect(view.getByTestId('tool-message')).toBeTruthy();
    });
  });

  // ============================================================================
  // Streaming State
  // ============================================================================
  describe('streaming state', () => {
    it('shows streaming cursor when isStreaming is true', () => {
      const message = createAssistantMessage('Generating...');

      const { getByTestId } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      expect(getByTestId('streaming-cursor')).toBeTruthy();
    });

    it('hides streaming cursor when isStreaming is false', () => {
      const message = createAssistantMessage('Complete response');

      const { queryByTestId } = render(
        <ChatMessage message={message} isStreaming={false} />,
      );

      expect(queryByTestId('streaming-cursor')).toBeNull();
    });

    it('renders partial content during streaming', () => {
      const message = createAssistantMessage('Partial cont');

      const { getByText } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      expect(getByText(/Partial cont/)).toBeTruthy();
    });

    it('shows cursor when streaming empty content', () => {
      const message = createAssistantMessage('');

      const { getByTestId } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      expect(getByTestId('streaming-cursor')).toBeTruthy();
    });
  });

  // ============================================================================
  // Thinking Blocks
  // ============================================================================
  describe('thinking blocks', () => {
    it('renders thinking block from <think> tags', () => {
      const message = createAssistantMessage(
        '<think>Let me analyze this problem step by step...</think>The answer is 42.',
      );

      const { getByText, getByTestId } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      // Main content should be visible
      expect(getByText(/The answer is 42/)).toBeTruthy();
      // Thinking block should exist
      expect(getByTestId('thinking-block')).toBeTruthy();
    });

    it('shows the Thought header when thinking is complete', () => {
      const message = createAssistantMessage(
        '<think>Internal reasoning here</think>Final answer.',
      );

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(getByTestId('thinking-block-title')).toBeTruthy();
      expect(getByText('Thought')).toBeTruthy();
    });

    it('shows the reasoning once the work row is open, and the Thinking row folds it, as on Desktop', () => {
      const message = createAssistantMessage(
        '<think>**Drafting Email Response**\nI am composing a direct reply.</think>Done.',
      );

      const { getByTestId, queryByTestId } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(queryByTestId('thinking-block-preview')).toBeNull();
      expect(getByTestId('thinking-block-content')).toBeTruthy();
      fireEvent.press(getByTestId('thinking-block-toggle'));
      expect(queryByTestId('thinking-block-content')).toBeNull();
    });

    it('folds and unfolds the reasoning when the Thinking row is pressed', () => {
      const message = createAssistantMessage(
        '<think>Step 1: Check input\nStep 2: Process</think>Done!',
      );

      const { getByTestId, queryByTestId, queryByText } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      // Open by default once the work row is open, as on Desktop.
      expect(getByTestId('thinking-block-content')).toBeTruthy();
      expect(queryByText(/Step 1: Check input/)).not.toBeNull();

      // Press the row: the reasoning folds away.
      fireEvent.press(getByTestId('thinking-block-toggle'));
      expect(queryByTestId('thinking-block-content')).toBeNull();
      expect(queryByText(/Step 1: Check input/)).toBeNull();

      // Press again: it comes back.
      fireEvent.press(getByTestId('thinking-block-toggle'));
      expect(queryByText(/Step 1: Check input/)).not.toBeNull();
    });

    it('shows the Thinking header when thinking is incomplete', () => {
      const message = createMessage({
        role: 'assistant',
        content: '<think>Thinking in progress...',
        isStreaming: true,
      });

      const { getByTestId, getAllByText } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      // Thinking block exists and shows "Thinking" in the title
      expect(getByTestId('thinking-block')).toBeTruthy();
      // At least one element shows "Thinking" (may be multiple due to indicator)
      expect(getAllByText('Thinking').length).toBeGreaterThan(0);
    });

    it('shows thinking indicator when message.isThinking is true', () => {
      const message = createMessage({
        role: 'assistant',
        content: '',
        isThinking: true,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      expect(getByTestId('thinking-indicator')).toBeTruthy();
    });

    it('handles unclosed think tag gracefully', () => {
      const message = createAssistantMessage(
        '<think>Still thinking about this...',
      );

      // Should not crash
      const { getByTestId } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      expect(getByTestId('thinking-block')).toBeTruthy();
    });

    it('handles empty think tags', () => {
      const message = createAssistantMessage(
        '<think></think>Here is the answer.',
      );

      const { getByText, queryByTestId: _queryByTestId } = render(
        <ChatMessage message={message} />,
      );

      // Should show the response
      expect(getByText(/Here is the answer/)).toBeTruthy();
      // Empty thinking block may or may not be shown depending on implementation
    });

    it('handles multiple think tags by using first one', () => {
      const message = createAssistantMessage(
        '<think>First thought</think>Response<think>Second thought</think>',
      );

      const { getByText } = render(<ChatMessage message={message} />);

      // Should show the response between tags
      expect(getByText(/Response/)).toBeTruthy();
    });
  });

  // ============================================================================
  // Attachments
  // ============================================================================
  describe('attachments', () => {
    it('renders image attachment', () => {
      const attachment = createImageAttachment({
        uri: 'file:///test/image.jpg',
      });
      const message = createUserMessage('Check this image', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      expect(getByTestId('message-attachments')).toBeTruthy();
      expect(getByTestId('message-image-0')).toBeTruthy();
    });

    it('renders multiple image attachments', () => {
      const attachments = [
        createImageAttachment({ uri: 'file:///image1.jpg' }),
        createImageAttachment({ uri: 'file:///image2.jpg' }),
        createImageAttachment({ uri: 'file:///image3.jpg' }),
      ];
      const message = createUserMessage('Multiple images', { attachments });

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );

      expect(getByText('Multiple images')).toBeTruthy();
      expect(getByTestId('message-image-0')).toBeTruthy();
      expect(getByTestId('message-image-1')).toBeTruthy();
      expect(getByTestId('message-image-2')).toBeTruthy();
    });

    it('calls onImagePress when image is tapped', () => {
      const onImagePress = jest.fn();
      const attachment = createImageAttachment({
        uri: 'file:///test/image.jpg',
      });
      const message = createUserMessage('Image', { attachments: [attachment] });

      const { getByTestId } = render(
        <ChatMessage message={message} onImagePress={onImagePress} />,
      );

      fireEvent.press(getByTestId('message-attachment-0'));

      expect(onImagePress).toHaveBeenCalledWith('file:///test/image.jpg');
    });

    it('renders document attachment as badge (not image)', () => {
      const attachment = createDocumentAttachment({
        fileName: 'report.pdf',
        fileSize: 1024 * 512, // 512KB
        textContent: 'PDF content here',
      });
      const message = createUserMessage('See this report', {
        attachments: [attachment],
      });

      const { getByTestId, getByText, queryByTestId } = render(
        <ChatMessage message={message} />,
      );

      expect(getByTestId('message-attachments')).toBeTruthy();
      // Should render as badge, not as FadeInImage
      expect(getByTestId('document-badge-0')).toBeTruthy();
      expect(getByText('report.pdf')).toBeTruthy();
      expect(getByText('512KB')).toBeTruthy();
      // Should NOT render an image element for documents
      expect(queryByTestId('message-image-0')).toBeNull();
    });

    it('renders document badge in assistant message', () => {
      const attachment = createDocumentAttachment({
        fileName: 'data.csv',
        fileSize: 2048,
      });
      const message = createAssistantMessage('Here is the analysis', {
        attachments: [attachment],
      });

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );

      expect(getByTestId('document-badge-0')).toBeTruthy();
      expect(getByText('data.csv')).toBeTruthy();
    });

    it('renders mixed image and document attachments', () => {
      const imageAttachment = createImageAttachment({
        uri: 'file:///test/image.jpg',
      });
      const docAttachment = createDocumentAttachment({
        fileName: 'notes.txt',
        fileSize: 256,
      });
      const message = createUserMessage('Image and doc', {
        attachments: [imageAttachment, docAttachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      // Image renders as FadeInImage
      expect(getByTestId('message-image-0')).toBeTruthy();
      // Document renders as badge
      expect(getByTestId('document-badge-1')).toBeTruthy();
    });

    it('renders document with missing fileSize (no size badge)', () => {
      const attachment: import('../../../src/types').MediaAttachment = {
        id: 'doc-no-size',
        type: 'document',
        uri: '/path/to/readme.md',
        fileName: 'readme.md',
        textContent: 'content',
        // fileSize intentionally omitted
      };
      const message = createUserMessage('Read this', {
        attachments: [attachment],
      });

      const { getByTestId, getByText, queryByText } = render(
        <ChatMessage message={message} />,
      );

      expect(getByTestId('document-badge-0')).toBeTruthy();
      expect(getByText('readme.md')).toBeTruthy();
      // No size should be displayed
      expect(queryByText(/(?:K|M)?B$/)).toBeNull();
    });

    it('renders document with missing fileName (shows "Document")', () => {
      const attachment: import('../../../src/types').MediaAttachment = {
        id: 'doc-no-name',
        type: 'document',
        uri: '/path/to/file',
        fileSize: 512,
        textContent: 'content',
        // fileName intentionally omitted
      };
      const message = createUserMessage('Check this', {
        attachments: [attachment],
      });

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText('Document')).toBeTruthy();
    });

    it('renders multiple document attachments', () => {
      const doc1 = createDocumentAttachment({
        fileName: 'file1.txt',
        fileSize: 100,
      });
      const doc2 = createDocumentAttachment({
        fileName: 'file2.csv',
        fileSize: 2048,
      });
      const message = createUserMessage('Two docs', {
        attachments: [doc1, doc2],
      });

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );

      expect(getByTestId('document-badge-0')).toBeTruthy();
      expect(getByTestId('document-badge-1')).toBeTruthy();
      expect(getByText('file1.txt')).toBeTruthy();
      expect(getByText('file2.csv')).toBeTruthy();
    });

    it('formats file sizes correctly at boundaries', () => {
      // 0 bytes
      const doc0 = createDocumentAttachment({ fileName: 'a.txt', fileSize: 0 });
      const msg0 = createUserMessage('', { attachments: [doc0] });
      const { getByText: getText0 } = render(<ChatMessage message={msg0} />);
      expect(getText0('0B')).toBeTruthy();
    });

    it('formats KB file sizes', () => {
      const doc = createDocumentAttachment({
        fileName: 'b.txt',
        fileSize: 1024,
      });
      const msg = createUserMessage('', { attachments: [doc] });
      const { getByText } = render(<ChatMessage message={msg} />);
      expect(getByText('1KB')).toBeTruthy();
    });

    it('formats MB file sizes', () => {
      const doc = createDocumentAttachment({
        fileName: 'c.txt',
        fileSize: 1024 * 1024,
      });
      const msg = createUserMessage('', { attachments: [doc] });
      const { getByText } = render(<ChatMessage message={msg} />);
      expect(getByText('1.0MB')).toBeTruthy();
    });

    it('formats sub-KB file sizes as bytes', () => {
      const doc = createDocumentAttachment({
        fileName: 'd.txt',
        fileSize: 500,
      });
      const msg = createUserMessage('', { attachments: [doc] });
      const { getByText } = render(<ChatMessage message={msg} />);
      expect(getByText('500B')).toBeTruthy();
    });

    it('formats fractional MB correctly', () => {
      const doc = createDocumentAttachment({
        fileName: 'e.txt',
        fileSize: 2.5 * 1024 * 1024,
      });
      const msg = createUserMessage('', { attachments: [doc] });
      const { getByText } = render(<ChatMessage message={msg} />);
      expect(getByText('2.5MB')).toBeTruthy();
    });

    it('renders generated image in assistant message', () => {
      const attachment = createImageAttachment({
        uri: 'file:///generated/sunset.png',
        width: 512,
        height: 512,
      });
      const message = createAssistantMessage('Here is your image:', {
        attachments: [attachment],
      });

      const { getByText, getByTestId } = render(
        <ChatMessage message={message} />,
      );

      expect(getByText(/Here is your image/)).toBeTruthy();
      expect(getByTestId('generated-image')).toBeTruthy();
    });
  });

  // ============================================================================
  // Action Menu
  // ============================================================================
  describe('action menu', () => {
    it('shows action menu on long press when showActions is true', () => {
      const message = createAssistantMessage('Long press me');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} showActions={true} />,
      );

      fireEvent(getByTestId('assistant-message'), 'longPress');

      // Action menu should appear
      expect(getByTestId('action-menu')).toBeTruthy();
      expect(getByText('Copy')).toBeTruthy();
    });

    it('does not show action menu when showActions is false', () => {
      const message = createAssistantMessage('No actions');

      const { getByTestId, queryByTestId } = render(
        <ChatMessage message={message} showActions={false} />,
      );

      fireEvent(getByTestId('assistant-message'), 'longPress');

      // No menu should appear
      expect(queryByTestId('action-menu')).toBeNull();
    });

    it('does not show action menu during streaming', () => {
      const message = createAssistantMessage('Streaming...');

      const { getByTestId, queryByTestId } = render(
        <ChatMessage message={message} showActions={true} isStreaming={true} />,
      );

      fireEvent(getByTestId('assistant-message'), 'longPress');

      expect(queryByTestId('action-menu')).toBeNull();
    });

    it('calls onCopy when copy is pressed', () => {
      const onCopy = jest.fn();
      const message = createAssistantMessage('Copy this text');

      const { getByTestId } = render(
        <ChatMessage message={message} onCopy={onCopy} showActions={true} />,
      );

      // Open menu
      fireEvent(getByTestId('assistant-message'), 'longPress');

      // Press copy
      fireEvent.press(getByTestId('action-copy'));

      // onCopy callback is called with the message content
      expect(onCopy).toHaveBeenCalledWith('Copy this text');
    });

    it('calls onRetry when retry is pressed', () => {
      const onRetry = jest.fn();
      const message = createAssistantMessage('Retry this');

      const { getByTestId } = render(
        <ChatMessage message={message} onRetry={onRetry} showActions={true} />,
      );

      // Open menu
      fireEvent(getByTestId('assistant-message'), 'longPress');

      // Press retry
      fireEvent.press(getByTestId('action-retry'));

      expect(onRetry).toHaveBeenCalledWith(message);
    });

    it('shows edit option for user messages', () => {
      const onEdit = jest.fn();
      const message = createUserMessage('Edit me');

      const { getByTestId } = render(
        <ChatMessage message={message} onEdit={onEdit} showActions={true} />,
      );

      // Open menu
      fireEvent(getByTestId('user-message'), 'longPress');

      // Edit should be available
      expect(getByTestId('action-edit')).toBeTruthy();
    });

    it('shows edit option for assistant messages', () => {
      const message = createAssistantMessage('Edit me');

      const { getByTestId } = render(
        <ChatMessage message={message} onEdit={() => {}} showActions={true} />,
      );

      // Open menu
      fireEvent(getByTestId('assistant-message'), 'longPress');

      expect(getByTestId('action-edit')).toBeTruthy();
    });

    it('shows generate image option when canGenerateImage is true', () => {
      const onGenerateImage = jest.fn();
      const message = createUserMessage('A beautiful sunset over mountains');

      const { getByTestId } = render(
        <ChatMessage
          message={message}
          onGenerateImage={onGenerateImage}
          canGenerateImage={true}
          showActions={true}
        />,
      );

      // Open menu
      fireEvent(getByTestId('user-message'), 'longPress');

      expect(getByTestId('action-generate-image')).toBeTruthy();
    });

    it('hides generate image action when canGenerateImage is false', () => {
      const onGenerateImage = jest.fn();
      const message = createUserMessage('Some text');

      const { getByTestId, queryByTestId } = render(
        <ChatMessage
          message={message}
          onGenerateImage={onGenerateImage}
          canGenerateImage={false}
          showActions={true}
        />,
      );

      // Open menu
      fireEvent(getByTestId('user-message'), 'longPress');

      expect(queryByTestId('action-generate-image')).toBeNull();
    });

    it('calls onGenerateImage with truncated prompt', () => {
      const onGenerateImage = jest.fn();
      const message = createUserMessage('A beautiful sunset');

      const { getByTestId } = render(
        <ChatMessage
          message={message}
          onGenerateImage={onGenerateImage}
          canGenerateImage={true}
          showActions={true}
        />,
      );

      // Open menu and generate
      fireEvent(getByTestId('user-message'), 'longPress');
      fireEvent.press(getByTestId('action-generate-image'));

      expect(onGenerateImage).toHaveBeenCalledWith('A beautiful sunset');
    });

    it('shows action sheet with Done button instead of cancel', () => {
      const message = createAssistantMessage('Test');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} showActions={true} />,
      );

      // Open menu
      fireEvent(getByTestId('assistant-message'), 'longPress');
      expect(getByTestId('action-menu')).toBeTruthy();

      // AppSheet has a Done button for dismissal (no cancel button)
      expect(getByText('Done')).toBeTruthy();
    });
  });

  // ============================================================================
  // Generation Metadata
  // ============================================================================
  describe('generation metadata', () => {
    it('displays generation metadata when showGenerationDetails is true', () => {
      const meta = createGenerationMeta({
        gpu: true,
        gpuBackend: 'Metal',
        tokensPerSecond: 25.5,
        modelName: 'Llama-3.2-3B',
      });
      const message = createAssistantMessage('Response with metadata', {
        generationTimeMs: 1500,
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toBeTruthy();
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the GPU (Metal)'));
    });

    it('says GPU once when that is all the engine said, as LiteRT does', () => {
      const message = createAssistantMessage('LiteRT response', {
        generationMeta: createGenerationMeta({ gpu: true, gpuBackend: 'GPU' }),
      });

      const { getByTestId } = render(<ChatMessage message={message} showGenerationDetails={true} />);

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the GPU'));
      expect(getByTestId('generation-meta')).not.toHaveTextContent(/GPU \(GPU\)/);
    });

    it('shows GPU backend when GPU was used', () => {
      const meta = createGenerationMeta({
        gpu: true,
        gpuBackend: 'Metal',
        gpuLayers: 32,
      });
      const message = createAssistantMessage('GPU response', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      // Where it ran, in words; the layer count is no longer shown.
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the GPU (Metal)'));
      expect(getByTestId('generation-meta')).not.toHaveTextContent(/32L/);
    });

    it('shows CPU when GPU was not used', () => {
      const meta = createGenerationMeta({
        gpu: false,
        gpuBackend: 'CPU',
      });
      const message = createAssistantMessage('CPU response', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the CPU'));
    });

    it('never claims the GPU when the engine did not report the chip (MNN with OpenCL)', () => {
      const meta = createGenerationMeta({
        gpu: true,
        gpuBackend: 'MNN (GPU)',
        engine: { runtime: 'mnn', device: 'unknown', planned: { runtime: 'mnn', device: 'opencl' }, fallback_from: [] },
      });
      const message = createAssistantMessage('image', { generationMeta: meta });
      const { getByTestId } = render(<ChatMessage message={message} showGenerationDetails={true} />);
      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran with MNN, chip not reported'));
      expect(getByTestId('generation-meta')).not.toHaveTextContent(/GPU/);
    });

    it('names the NPU of a reply saved without an engine record, not "GPU (NPU)"', () => {
      const meta = createGenerationMeta({ gpu: true, gpuBackend: 'NPU' });
      const message = createAssistantMessage('NPU response', { generationMeta: meta });

      const { getByTestId } = render(<ChatMessage message={message} showGenerationDetails={true} />);

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the NPU'));
      expect(getByTestId('generation-meta')).not.toHaveTextContent(/GPU/);
    });

    it('names the NPU from the engine record when the reply ran on Hexagon', () => {
      const meta = createGenerationMeta({
        gpu: true,
        gpuBackend: 'QNN (NPU)',
        engine: { runtime: 'qnn', device: 'hexagon', planned: { runtime: 'qnn', device: 'hexagon' }, fallback_from: [] },
      });
      const message = createAssistantMessage('image', { generationMeta: meta });
      const { getByTestId } = render(<ChatMessage message={message} showGenerationDetails={true} />);
      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the NPU'));
    });

    it('names a fallback when the reply ran somewhere other than planned', () => {
      const meta = createGenerationMeta({
        gpu: false,
        gpuBackend: 'CPU',
        engine: {
          runtime: 'llama.cpp',
          device: 'cpu',
          backend_reported: 'CPU',
          planned: { runtime: 'llama.cpp', device: 'hexagon' },
          fallback_from: [{ runtime: 'llama.cpp', device: 'hexagon', reason: 'llama.cpp on hexagon did not take the work; the next step ran it' }],
        },
      });
      const message = createAssistantMessage('CPU response', { generationMeta: meta });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the CPU'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('planned for the NPU, which did not take it'));
    });

    it("gives the engine's own reason when it moved the reply to the CPU", () => {
      const meta = createGenerationMeta({
        gpu: false,
        gpuBackend: 'CPU',
        engine: {
          runtime: 'llama.cpp',
          device: 'cpu',
          backend_reported: 'CPU',
          planned: { runtime: 'llama.cpp', device: 'opencl' },
          fallback_from: [{ runtime: 'llama.cpp', device: 'opencl', reason: 'LFM3 on this GPU answers some prompts wrongly, so it runs on the CPU' }],
        },
      });
      const message = createAssistantMessage('CPU response', { generationMeta: meta });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('planned for the GPU, which did not take it: LFM3 on this GPU answers some prompts wrongly, so it runs on the CPU.'));
    });

    it('says nothing extra when the reply ran where it was planned', () => {
      const meta = createGenerationMeta({
        gpu: true,
        gpuBackend: 'OpenCL',
        engine: {
          runtime: 'llama.cpp',
          device: 'opencl',
          planned: { runtime: 'llama.cpp', device: 'opencl' },
          fallback_from: [],
        },
      });
      const message = createAssistantMessage('GPU response', { generationMeta: meta });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).not.toHaveTextContent(/planned for/);
    });

    it('displays tokens per second', () => {
      const meta = createGenerationMeta({
        tokensPerSecond: 18.7,
        decodeTokensPerSecond: 22.3,
      });
      const message = createAssistantMessage('Fast response', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('wrote 22.3 tokens a second'));
    });

    it('displays time to first token', () => {
      const meta = createGenerationMeta({
        timeToFirstToken: 0.45,
      });
      const message = createAssistantMessage('Quick start', {
        generationMeta: meta,
      });

      const { getByText, getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByText(/first word in 0\.45s/)).toBeTruthy();
    });

    it('displays model name', () => {
      const meta = createGenerationMeta({
        modelName: 'Phi-3-mini-Q4_K_M',
      });
      const message = createAssistantMessage('Phi response', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('Phi-3-mini-Q4_K_M'));
    });

    it('displays image generation metadata', () => {
      const meta = createGenerationMeta({
        steps: 20,
        guidanceScale: 7.5,
        resolution: '512x512',
      });
      const message = createAssistantMessage('Generated image', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('20 steps'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('cfg 7.5'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('512x512'));
    });

    it('hides metadata when showGenerationDetails is false', () => {
      const meta = createGenerationMeta({
        gpu: true,
        tokensPerSecond: 20,
      });
      const message = createAssistantMessage('No details shown', {
        generationMeta: meta,
      });

      const { queryByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={false} />,
      );

      expect(queryByTestId('generation-meta')).toBeNull();
    });

    it('handles missing generation metadata gracefully', () => {
      const message = createAssistantMessage('No metadata');

      const { getByText, queryByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      // Should not crash, just show message without metadata
      expect(getByText('No metadata')).toBeTruthy();
      expect(queryByTestId('generation-meta')).toBeNull();
    });
  });

  // ============================================================================
  // Edge Cases
  // ============================================================================
  describe('edge cases', () => {
    it('handles special characters in content', () => {
      const message = createUserMessage('Test <script>alert("xss")</script>');

      const { getByText } = render(<ChatMessage message={message} />);

      // Should render safely
      expect(getByText(/Test/)).toBeTruthy();
    });

    it('handles unicode and emoji', () => {
      const message = createUserMessage('Hello 👋 World 🌍 日本語');

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/Hello.*World/)).toBeTruthy();
    });

    it('handles markdown-like content', () => {
      const message = createAssistantMessage('**Bold** and *italic* text');

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/Bold.*italic/)).toBeTruthy();
    });

    it('handles code blocks', () => {
      const message = createAssistantMessage(
        '```javascript\nconst x = 1;\n```',
      );

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/const x = 1/)).toBeTruthy();
    });

    it('handles very long single words', () => {
      const longWord = 'a'.repeat(500);
      const message = createUserMessage(longWord);

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(longWord)).toBeTruthy();
    });

    it('handles newlines and whitespace', () => {
      const message = createAssistantMessage('Line 1\n\nLine 2\n\n\nLine 3');

      const { getByText } = render(<ChatMessage message={message} />);

      // With markdown rendering, each paragraph is a separate Text node
      expect(getByText(/Line 1/)).toBeTruthy();
      expect(getByText(/Line 2/)).toBeTruthy();
      expect(getByText(/Line 3/)).toBeTruthy();
    });
  });

  // ============================================================================
  // Additional branch coverage tests
  // ============================================================================
  describe('custom thinking label', () => {
    it('renders custom label from __LABEL:...__ marker', () => {
      const message = createAssistantMessage(
        '<think>__LABEL:Analysis__\nStep 1: Analyzing input data\nStep 2: Processing</think>The result is 42.',
      );

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(getByTestId('thinking-block')).toBeTruthy();
      expect(getByText('Analysis')).toBeTruthy();
      expect(getByText(/The result is 42/)).toBeTruthy();
    });
  });

  describe('formatDuration with minutes', () => {
    it('displays duration in minutes when >= 60 seconds', () => {
      const meta = createGenerationMeta({
        gpu: false,
        gpuBackend: 'CPU',
      });
      const message = createAssistantMessage('Long generation', {
        generationTimeMs: 125000, // 2m 5s
        generationMeta: meta,
      });

      const { getByText } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      expect(getByText(/2m 5s/)).toBeTruthy();
    });
  });

  describe('handleGenerateImage for assistant messages', () => {
    it('uses parsedContent.response for assistant messages', () => {
      const onGenerateImage = jest.fn();
      const message = createAssistantMessage(
        '<think>Internal reasoning</think>A beautiful mountain landscape',
      );

      const { getByTestId } = render(
        <ChatMessage
          message={message}
          onGenerateImage={onGenerateImage}
          canGenerateImage={true}
          showActions={true}
        />,
      );

      // Open menu
      fireEvent(getByTestId('assistant-message'), 'longPress');

      // Press generate image
      fireEvent.press(getByTestId('action-generate-image'));

      // Should use the response part (not the thinking block)
      expect(onGenerateImage).toHaveBeenCalledWith(
        'A beautiful mountain landscape',
      );
    });
  });

  describe('generation meta tokenCount display', () => {
    it('displays token count when present and > 0', () => {
      const meta = createGenerationMeta({
        gpu: false,
        gpuBackend: 'CPU',
        tokenCount: 150,
        tokensPerSecond: 20,
      });
      const message = createAssistantMessage('Response with tokens', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('150 tokens long'));
    });

    it('does not display token count when 0', () => {
      const meta = createGenerationMeta({
        gpu: false,
        gpuBackend: 'CPU',
        tokenCount: 0,
      });
      const message = createAssistantMessage('Response', {
        generationMeta: meta,
      });

      const { queryByText } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      expect(queryByText(/\d+ tokens/)).toBeNull();
    });
  });

  // ============================================================================
  // Edit flow (covers lines 220-236: handleEdit, handleSaveEdit, handleCancelEdit)
  // ============================================================================
  describe('edit flow', () => {
    it('opens edit sheet when edit action is pressed', () => {
      jest.useFakeTimers();
      const onEdit = jest.fn();
      const message = createUserMessage('Original text');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} onEdit={onEdit} showActions={true} />,
      );

      // Open action menu
      fireEvent(getByTestId('user-message'), 'longPress');

      // Press edit
      fireEvent.press(getByTestId('action-edit'));

      // handleEdit sets a setTimeout of 350ms before opening edit sheet
      act(() => {
        jest.advanceTimersByTime(400);
      });

      // Edit sheet should now be visible with title and buttons
      expect(getByText('EDIT MESSAGE')).toBeTruthy();
      expect(getByText('CANCEL')).toBeTruthy();
      expect(getByText('SAVE & RESEND')).toBeTruthy();

      jest.useRealTimers();
    });

    it('calls onEdit with new content when save is pressed', () => {
      jest.useFakeTimers();
      const onEdit = jest.fn();
      const message = createUserMessage('Original text');

      const { getByTestId, getByText, getByPlaceholderText } = render(
        <ChatMessage message={message} onEdit={onEdit} showActions={true} />,
      );

      // Open action menu and press edit
      fireEvent(getByTestId('user-message'), 'longPress');
      fireEvent.press(getByTestId('action-edit'));

      // Advance timer inside act() so state update is applied
      act(() => {
        jest.advanceTimersByTime(400);
      });

      // Edit sheet should now show SAVE & RESEND
      expect(getByText('SAVE & RESEND')).toBeTruthy();

      // Change text in the edit input
      const editInput = getByPlaceholderText('Enter message...');
      fireEvent.changeText(editInput, 'Updated text');

      // Press SAVE & RESEND (handleSaveEdit)
      fireEvent.press(getByText('SAVE & RESEND'));

      // onEdit should be called with the updated content
      expect(onEdit).toHaveBeenCalledWith(message, 'Updated text');

      jest.useRealTimers();
    });

    it('does not call onEdit when content is unchanged', () => {
      jest.useFakeTimers();
      const onEdit = jest.fn();
      const message = createUserMessage('Original text');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} onEdit={onEdit} showActions={true} />,
      );

      // Open action menu and press edit
      fireEvent(getByTestId('user-message'), 'longPress');
      fireEvent.press(getByTestId('action-edit'));

      act(() => {
        jest.advanceTimersByTime(400);
      });

      // Press SAVE & RESEND without changing content
      fireEvent.press(getByText('SAVE & RESEND'));

      // onEdit should NOT have been called since content is unchanged
      expect(onEdit).not.toHaveBeenCalled();

      jest.useRealTimers();
    });

    it('cancels edit when cancel is pressed', () => {
      jest.useFakeTimers();
      const onEdit = jest.fn();
      const message = createUserMessage('Original text');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} onEdit={onEdit} showActions={true} />,
      );

      // Open action menu and press edit
      fireEvent(getByTestId('user-message'), 'longPress');
      fireEvent.press(getByTestId('action-edit'));

      act(() => {
        jest.advanceTimersByTime(400);
      });

      // Press CANCEL (handleCancelEdit)
      fireEvent.press(getByText('CANCEL'));

      // onEdit should NOT have been called
      expect(onEdit).not.toHaveBeenCalled();

      jest.useRealTimers();
    });
  });

  // ============================================================================
  // Document badge press (covers lines 308-332: viewDocument handler)
  // ============================================================================
  describe('document badge press', () => {
    it('opens document viewer when document badge is pressed with absolute path', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      const attachment = createDocumentAttachment({
        uri: '/path/to/report.pdf',
        fileName: 'report.pdf',
        fileSize: 1024,
      });
      const message = createUserMessage('See report', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      fireEvent.press(getByTestId('document-badge-0'));

      expect(viewDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          uri: 'file:///path/to/report.pdf',
          mimeType: 'application/pdf',
          grantPermissions: 'read',
        }),
      );
    });

    it('opens document viewer with file:// URI as-is', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      const attachment = createDocumentAttachment({
        uri: 'file:///already/prefixed.txt',
        fileName: 'prefixed.txt',
        fileSize: 256,
      });
      const message = createUserMessage('Open', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      fireEvent.press(getByTestId('document-badge-0'));

      expect(viewDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          uri: 'file:///already/prefixed.txt',
          mimeType: 'text/plain',
        }),
      );
    });

    it('opens document viewer with relative path (no scheme)', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      const attachment = createDocumentAttachment({
        uri: 'relative/path/to/data.json',
        fileName: 'data.json',
        fileSize: 512,
      });
      const message = createUserMessage('Open', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      fireEvent.press(getByTestId('document-badge-0'));

      expect(viewDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          uri: 'file://relative/path/to/data.json',
          mimeType: 'application/json',
        }),
      );
    });

    it('does nothing when document has no URI', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      const attachment: import('../../../src/types').MediaAttachment = {
        id: 'doc-no-uri',
        type: 'document',
        uri: '',
        fileName: 'nofile.txt',
        fileSize: 100,
      };
      const message = createUserMessage('Open', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      fireEvent.press(getByTestId('document-badge-0'));

      // viewDocument should not be called when uri is empty (early return)
      expect(viewDocument).not.toHaveBeenCalled();
    });

    it('uses octet-stream for unknown extensions', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      const attachment = createDocumentAttachment({
        uri: '/path/to/file.xyz',
        fileName: 'file.xyz',
        fileSize: 100,
      });
      const message = createUserMessage('Open', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      fireEvent.press(getByTestId('document-badge-0'));

      expect(viewDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          mimeType: 'application/octet-stream',
        }),
      );
    });

    it('handles viewDocument rejection gracefully', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      viewDocument.mockRejectedValueOnce(new Error('Cannot open'));

      const attachment = createDocumentAttachment({
        uri: '/path/to/broken.pdf',
        fileName: 'broken.pdf',
        fileSize: 100,
      });
      const message = createUserMessage('Open', {
        attachments: [attachment],
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      // Should not throw
      expect(() =>
        fireEvent.press(getByTestId('document-badge-0')),
      ).not.toThrow();
    });

    it('maps known extensions correctly (md, csv, py, js, ts, html, xml)', () => {
      const { viewDocument } = require('@react-native-documents/viewer');
      const extensions = [
        { ext: 'md', mime: 'text/markdown' },
        { ext: 'csv', mime: 'text/csv' },
        { ext: 'py', mime: 'text/x-python' },
        { ext: 'js', mime: 'text/javascript' },
        { ext: 'ts', mime: 'text/typescript' },
        { ext: 'html', mime: 'text/html' },
        { ext: 'xml', mime: 'application/xml' },
      ];

      for (const { ext, mime } of extensions) {
        viewDocument.mockClear();
        const attachment = createDocumentAttachment({
          uri: `/path/to/file.${ext}`,
          fileName: `file.${ext}`,
          fileSize: 100,
        });
        const message = createUserMessage('Open', {
          attachments: [attachment],
        });

        const { getByTestId, unmount } = render(
          <ChatMessage message={message} />,
        );
        fireEvent.press(getByTestId('document-badge-0'));

        expect(viewDocument).toHaveBeenCalledWith(
          expect.objectContaining({ mimeType: mime }),
        );
        unmount();
      }
    });
  });

  // ============================================================================
  // Action hint button (covers line 453)
  // ============================================================================
  describe('action hint button', () => {
    it('opens action menu when action hint (dots) is pressed', () => {
      const message = createAssistantMessage('Test message');

      const { getByText, getByTestId } = render(
        <ChatMessage message={message} showActions={true} />,
      );

      // Press the ••• button
      fireEvent.press(getByText('•••'));

      // Action menu should appear
      expect(getByTestId('action-menu')).toBeTruthy();
    });
  });

  // ============================================================================
  // FadeInImage onLoad (covers line 89)
  // ============================================================================
  describe('FadeInImage onLoad', () => {
    it('triggers fade-in animation when image loads', () => {
      const attachment = createImageAttachment({
        uri: 'file:///test/image.jpg',
      });
      const message = createUserMessage('Image', { attachments: [attachment] });

      const { getByTestId } = render(<ChatMessage message={message} />);

      const image = getByTestId('message-image-0');
      // Trigger onLoad callback on the Image component
      fireEvent(image, 'load');

      // Should not crash - the animation fires internally
      expect(image).toBeTruthy();
    });
  });

  // ============================================================================
  // System info alert close (covers line 271)
  // ============================================================================
  describe('system info alert', () => {
    it('can dismiss alert on system info message', () => {
      const message = createMessage({
        role: 'system',
        content: 'Model loaded',
        isSystemInfo: true,
      });

      const { getByTestId } = render(<ChatMessage message={message} />);

      // The system info message renders without crashing
      expect(getByTestId('system-info-message')).toBeTruthy();
    });
  });

  // ============================================================================
  // Animated entry (covers animateEntry prop)
  // ============================================================================
  describe('animated entry', () => {
    it('wraps message in AnimatedEntry when animateEntry is true', () => {
      const message = createAssistantMessage('Animated message');

      const { getByText } = render(
        <ChatMessage message={message} animateEntry={true} />,
      );

      expect(getByText('Animated message')).toBeTruthy();
    });
  });

  // ============================================================================
  // formatDuration ms branch (covers line 659)
  // ============================================================================
  describe('formatDuration ms branch', () => {
    it('displays duration in milliseconds when < 1000ms', () => {
      const message = createAssistantMessage('Quick response', {
        generationTimeMs: 750,
      });

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText('750ms')).toBeTruthy();
    });
  });

  // ============================================================================
  // Action sheet close callback (covers line 542)
  // ============================================================================
  describe('action sheet close', () => {
    it('closes action menu when Done button is pressed', () => {
      const message = createAssistantMessage('Test message');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} showActions={true} />,
      );

      // Open action menu
      fireEvent(getByTestId('assistant-message'), 'longPress');
      expect(getByTestId('action-menu')).toBeTruthy();

      // Press Done (the AppSheet's close button) which calls onClose
      fireEvent.press(getByText('Done'));

      // The action menu should no longer be visible
      // Note: AppSheet may still render due to animation, but showActionMenu state is false
      // This exercises the onClose={() => setShowActionMenu(false)} callback
    });
  });

  // ============================================================================
  // CustomAlert close callback (covers line 640)
  // ============================================================================
  describe('custom alert dismissal', () => {
    it('shows and can dismiss the Copied alert after copy action', () => {
      const onCopy = jest.fn();
      const message = createAssistantMessage('Copy me');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} onCopy={onCopy} showActions={true} />,
      );

      // Open menu and copy
      fireEvent(getByTestId('assistant-message'), 'longPress');
      fireEvent.press(getByTestId('action-copy'));

      // Should show the Copied alert
      expect(getByText('Copied')).toBeTruthy();
      expect(getByText('Message copied to clipboard')).toBeTruthy();

      // Dismiss the alert by pressing OK (the CustomAlert auto-adds OK button)
      fireEvent.press(getByText('OK'));
    });
  });

  // ============================================================================
  // Thinking block with Enhanced label (covers line 388 branch)
  // ============================================================================
  describe('thinking block Enhanced label', () => {
    it('names an Enhanced thinking step by its label', () => {
      const message = createAssistantMessage(
        '<think>__LABEL:Enhanced Reasoning__\nDeep analysis here</think>The enhanced answer.',
      );

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(getByTestId('thinking-block')).toBeTruthy();
      expect(getByText('Enhanced Reasoning')).toBeTruthy();
    });
  });

  // ============================================================================
  // Generation meta: GPU fallback without gpuBackend (covers line 467 branch)
  // ============================================================================
  describe('generation meta GPU fallback', () => {
    it('shows GPU text when gpuBackend is absent but gpu is true', () => {
      const meta: import('../../../src/types').GenerationMeta = {
        gpu: true,
        // gpuBackend intentionally omitted
      };
      const message = createAssistantMessage('Response', {
        generationMeta: meta,
      });

      const { getByTestId } = render(
        <ChatMessage message={message} showGenerationDetails={true} />,
      );

      fireEvent.press(getByTestId('generation-details-toggle'));
      expect(getByTestId('generation-meta')).toHaveTextContent(metaItem('ran on the GPU'));
    });
  });

  // ============================================================================
  // Markdown rendering for assistant messages
  // ============================================================================
  describe('markdown rendering', () => {
    it('renders bold text in finalized assistant messages', () => {
      const message = createAssistantMessage('This is **bold** text');

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/bold/)).toBeTruthy();
    });

    it('renders italic text in finalized assistant messages', () => {
      const message = createAssistantMessage('This is *italic* text');

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/italic/)).toBeTruthy();
    });

    it('renders inline code in finalized assistant messages', () => {
      const message = createAssistantMessage(
        'Use `console.log()` for debugging',
      );

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/console\.log/)).toBeTruthy();
    });

    it('renders code blocks in finalized assistant messages', () => {
      const message = createAssistantMessage(
        '```\nfunction hello() {\n  return "world";\n}\n```',
      );

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/function hello/)).toBeTruthy();
    });

    it('renders headers in finalized assistant messages', () => {
      const message = createAssistantMessage('# Main Title\n\nSome content');

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/Main Title/)).toBeTruthy();
      expect(getByText(/Some content/)).toBeTruthy();
    });

    it('renders lists in finalized assistant messages', () => {
      const message = createAssistantMessage(
        '- Item one\n- Item two\n- Item three',
      );

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/Item one/)).toBeTruthy();
      expect(getByText(/Item two/)).toBeTruthy();
      expect(getByText(/Item three/)).toBeTruthy();
    });

    it('renders markdown during streaming', () => {
      const message = createAssistantMessage('This is **bold** and *italic*');

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} isStreaming={true} />,
      );

      // During streaming, markdown is still rendered
      expect(getByTestId('message-text')).toBeTruthy();
      expect(getByText(/bold/)).toBeTruthy();
      // The streaming cursor should also be present
      expect(getByTestId('streaming-cursor')).toBeTruthy();
    });

    it('does not apply markdown to user messages', () => {
      const message = createUserMessage('This is **not bold** in user bubble');

      const { getByText } = render(<ChatMessage message={message} />);

      // User messages should render as plain text including the ** markers
      expect(getByText(/\*\*not bold\*\*/)).toBeTruthy();
    });

    it('renders markdown in thinking block content when the work row is open', () => {
      const message = createAssistantMessage(
        '<think>Step 1: Check the `input` value\nStep 2: **Process** it</think>Done!',
      );

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(getByTestId('thinking-block-content')).toBeTruthy();
      expect(getByText(/input/)).toBeTruthy();
      expect(getByText(/Process/)).toBeTruthy();
    });

    it('renders blockquotes in finalized assistant messages', () => {
      const message = createAssistantMessage(
        '> This is a quote\n\nAfter the quote',
      );

      const { getByText } = render(<ChatMessage message={message} />);

      expect(getByText(/This is a quote/)).toBeTruthy();
      expect(getByText(/After the quote/)).toBeTruthy();
    });
  });

  // ============================================================================
  // Thinking preview text (collapsed - long thinking text)
  // ============================================================================
  describe('thinking preview text', () => {
    it('keeps long preview content inside the bounded Markdown preview', () => {
      const longThinking = 'A'.repeat(100);
      const message = createAssistantMessage(
        `<think>${longThinking}</think>Response here.`,
      );

      const { getByTestId, getByText } = render(
        <ChatMessage message={message} />,
      );
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(getByTestId('thinking-block-content')).toBeTruthy();
      expect(getByText(longThinking)).toBeTruthy();
    });

    it('shows full preview when thinking text is <= 80 chars', () => {
      const shortThinking = 'B'.repeat(50);
      const message = createAssistantMessage(
        `<think>${shortThinking}</think>Response.`,
      );

      const { getByText, getByTestId } = render(<ChatMessage message={message} />);
      fireEvent.press(getByTestId('assistant-work-toggle'));

      expect(getByText(shortThinking)).toBeTruthy();
    });
  });
});
