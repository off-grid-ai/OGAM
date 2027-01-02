import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Clipboard, Linking, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import Icon from 'react-native-vector-icons/Feather';
import Markdown, { MarkdownIt } from '@ronradtke/react-native-markdown-display';
import { preprocessChatMarkdown, safeChatExternalUrl } from '@offgrid/sync';
import { plainMath, plainMathCommands } from '../utils/visibleMessages';
import { useTheme } from '../theme';
import { scaleTextStyles, useTextSize } from '../theme/textSize';
import { Pressable } from './Touchable';
import type { ThemeColors } from '../theme';
import { TYPOGRAPHY, SPACING, RADIUS } from '../constants';

// No typographer: it curls quotes and swaps -- and (c), so JSON or a command would not show as it was written.
const chatMarkdownParser = MarkdownIt({ typographer: false, linkify: true });

/**
 * Escape asterisks used as multiplication operators (digit*digit) so
 * markdown-it doesn't treat them as emphasis markers.
 * Lookahead handles chains like 5*5*5*5 in a single pass.
 */
export function preprocessMarkdown(text: string): string {
  return dropDanglingBold(plainMathSpans(preprocessChatMarkdown(text)));
}

/** Code is shown as written: fenced blocks (an open one too, while it streams) and `inline`. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/;
/** $…$ as maths is written: nothing but the maths touches the signs, and no digit follows. "$5 or $10" is two prices. */
const INLINE_MATH = /(?<![\\$\w])\$(?![\s$])([^$\n]*[^$\s\\])\$(?![\d$])/g;
const looksLikeMath = (inner: string) => /\\[a-zA-Z]|[=+^<>×÷]/.test(inner) || /^[A-Za-z]$/.test(inner);

/**
 * Maths a model writes as LaTeX ("$$37 \\times 43$$", "\\mathbf{1,591}") reads as text ("37 × 43", "1,591"), with
 * or without its dollar signs. A price like "$5" stays as it is, and so does code.
 */
function plainMathSpans(text: string): string {
  return text
    .split(CODE)
    .map((part, index) => (index % 2 ? part : plainMathProse(part)))
    .join('');
}

function plainMathProse(text: string): string {
  return plainMathCommands(
    text
      // Two dollar signs, or a line between two, hold nothing but maths.
      .replace(/\$\$([^$]+)\$\$/g, (_whole, inner: string) => plainMath(inner.trim()))
      .replace(/^([ \t]*)\$(?!\s)([^$\n]*[^$\s])\$[ \t]*$/gm, (_whole, indent: string, inner: string) => indent + plainMath(inner))
      .replace(INLINE_MATH, (whole, inner: string) => (looksLikeMath(inner) ? plainMath(inner) : whole))
      .replace(/\\\((.+?)\\\)/g, (_whole, inner: string) => plainMath(inner))
      .replace(/\\\[([\s\S]+?)\\\]/g, (_whole, inner: string) => plainMath(inner)),
  );
}

/**
 * A reply cut off mid-bold (Stop, or still streaming) ends with an unclosed `**`, which markdown
 * shows as raw asterisks ("**Yamuna"). An odd count means the last marker never closes: drop it.
 */
export function dropDanglingBold(text: string): string {
  const markers = text.match(/(?<!\\)\*\*/g);
  if (!markers || markers.length % 2 === 0) return text;
  const at = text.lastIndexOf('**');
  return text.slice(0, at) + text.slice(at + 2);
}

/** Custom link rule — renders as inline Text so it wraps correctly inside list items */
function createLinkRule(onPress: (url: string) => void) {
  return (node: any, children: any, ...[, styles]: any[]) => (
    <Text
      key={node.key}
      accessibilityRole="link"
      style={styles.link}
      onPress={() => onPress(node.attributes?.href ?? '')}
    >
      {children}
    </Text>
  );
}

/** Drop the trailing newline markdown-it appends to code blocks. */
function trimTrailingNewline(content: string): string {
  return typeof content === 'string' && content.endsWith('\n')
    ? content.slice(0, -1)
    : content;
}

/** Code in a reply, with a button that copies just the code. */
const CodeBlock: React.FC<{ code: string; style: StyleProp<TextStyle> }> = ({ code, style }) => {
  const { colors } = useTheme();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <View>
      <Text style={[style, codeBlockStyles.code]} selectable>{code}</Text>
      <Pressable
        style={codeBlockStyles.copy}
        hitSlop={SPACING.sm}
        onPress={() => { Clipboard.setString(code); setCopied(true); }}
        accessibilityRole="button"
        accessibilityLabel={copied ? 'Copied' : 'Copy code'}
        testID="copy-code"
      >
        <Icon name={copied ? 'check' : 'copy'} size={14} color={copied ? colors.primary : colors.textSecondary} />
      </Pressable>
    </View>
  );
};

const codeBlockStyles = StyleSheet.create({
  // Room for the button, so no line runs under it.
  code: { paddingRight: SPACING.xxl + SPACING.sm },
  copy: { position: 'absolute', top: SPACING.sm, right: 0, padding: SPACING.sm },
});

/**
 * Make rendered text selectable so users can long-press to select and copy
 * partial text (selectable propagates to nested inline Text). `textgroup` wraps
 * all paragraph/inline text; fence/code_block cover code so it can be copied too.
 */
const selectableRules = {
  // rest-param signature (node, children, parent, styles, inheritedStyles) keeps
  // within the param limit while matching the markdown lib's rule API.
  textgroup: (node: any, children: any, ...[, styles]: any[]) => (
    <Text key={node.key} style={styles.textgroup} selectable>
      {children}
    </Text>
  ),
  fence: (
    node: any,
    _children: any,
    ...[, styles, inheritedStyles = {}]: any[]
  ) => (
    <CodeBlock key={node.key} code={trimTrailingNewline(node.content)} style={[inheritedStyles, styles.fence]} />
  ),
  code_block: (
    node: any,
    _children: any,
    ...[, styles, inheritedStyles = {}]: any[]
  ) => (
    <CodeBlock key={node.key} code={trimTrailingNewline(node.content)} style={[inheritedStyles, styles.code_block]} />
  ),
};

interface MarkdownTextProps {
  children: string;
  dimmed?: boolean;
  compact?: boolean;
  /** Handles app links (e.g. document citations) before the external-URL fallback. */
  onAppLink?: (url: string) => boolean;
}

export function MarkdownText({ children, dimmed, compact, onAppLink }: MarkdownTextProps) {
  const { colors } = useTheme();
  const textSize = useTextSize();
  const markdownStyles = useMemo(
    () => scaleTextStyles(createMarkdownStyles(colors, dimmed, compact), textSize),
    [colors, compact, dimmed, textSize],
  );

  const handleLinkPress = useCallback((url: string) => {
    if (onAppLink?.(url)) return false;
    const safeUrl = safeChatExternalUrl(url);
    if (safeUrl) void Linking.openURL(safeUrl);
    return false;
  }, [onAppLink]);

  const processed = useMemo(() => preprocessMarkdown(children), [children]);
  const rules = useMemo(
    () => ({ link: createLinkRule(handleLinkPress), ...selectableRules }),
    [handleLinkPress],
  );

  return (
    <Markdown
      style={markdownStyles}
      markdownit={chatMarkdownParser}
      onLinkPress={handleLinkPress}
      rules={rules}
    >
      {processed}
    </Markdown>
  );
}

function createMarkdownStyles(
  colors: ThemeColors,
  dimmed?: boolean,
  compact?: boolean,
) {
  const textColor = dimmed ? colors.textSecondary : colors.text;
  const bodyTypography = compact ? TYPOGRAPHY.bodySmall : TYPOGRAPHY.body;
  const lineHeight = compact ? 18 : 20;

  return {
    body: {
      ...bodyTypography,
      color: textColor,
      lineHeight,
      flexShrink: 1,
    },
    heading1: {
      ...TYPOGRAPHY.h2,
      fontWeight: '500' as const,
      color: textColor,
      marginTop: SPACING.sm,
      marginBottom: SPACING.xs,
    },
    heading2: {
      ...TYPOGRAPHY.h2,
      color: textColor,
      marginTop: SPACING.sm,
      marginBottom: SPACING.xs,
    },
    heading3: {
      ...TYPOGRAPHY.h3,
      fontWeight: '500' as const,
      color: textColor,
      marginTop: SPACING.xs,
      marginBottom: SPACING.xxs,
    },
    heading4: {
      ...TYPOGRAPHY.h3,
      color: textColor,
      marginTop: SPACING.xs,
      marginBottom: SPACING.xxs,
    },
    strong: {
      fontWeight: '500' as const,
    },
    em: {
      fontStyle: 'italic' as const,
    },
    s: {
      textDecorationLine: 'line-through' as const,
    },
    code_inline: {
      ...TYPOGRAPHY.code,
      backgroundColor: colors.surfaceLight,
      color: colors.primary,
      paddingHorizontal: SPACING.xs,
      paddingVertical: 1,
      borderRadius: RADIUS.xs,
      // Override default border
      borderWidth: 0,
    },
    fence: {
      ...TYPOGRAPHY.code,
      backgroundColor: colors.surfaceLight,
      color: textColor,
      borderRadius: RADIUS.md,
      padding: SPACING.md,
      marginVertical: SPACING.sm,
      borderWidth: 0,
    },
    code_block: {
      ...TYPOGRAPHY.code,
      backgroundColor: colors.surfaceLight,
      color: textColor,
      borderRadius: RADIUS.md,
      padding: SPACING.md,
      marginVertical: SPACING.sm,
      borderWidth: 0,
    },
    blockquote: {
      borderLeftWidth: 3,
      borderLeftColor: colors.primary,
      paddingLeft: SPACING.md,
      marginLeft: 0,
      marginVertical: SPACING.sm,
      backgroundColor: colors.surfaceLight,
      borderRadius: 0,
      paddingVertical: SPACING.xs,
    },
    bullet_list: {
      marginVertical: SPACING.xs,
    },
    ordered_list: {
      marginVertical: SPACING.xs,
    },
    list_item: {
      marginVertical: SPACING.xs,
    },
    // Tables
    table: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: RADIUS.sm,
      marginVertical: SPACING.sm,
    },
    thead: {
      backgroundColor: colors.surfaceLight,
    },
    th: {
      padding: SPACING.sm,
      borderWidth: 0.5,
      borderColor: colors.border,
      fontWeight: '500' as const,
    },
    td: {
      padding: SPACING.sm,
      borderWidth: 0.5,
      borderColor: colors.border,
    },
    tr: {
      borderBottomWidth: 0.5,
      borderColor: colors.border,
    },
    hr: {
      backgroundColor: colors.border,
      height: 1,
      marginVertical: SPACING.md,
    },
    link: {
      color: colors.text,
      textDecorationLine: 'underline' as const,
    },
    paragraph: {
      marginTop: 0,
      marginBottom: compact ? 0 : SPACING.sm,
    },
    // Image (unlikely in LLM text but handle gracefully)
    image: {
      borderRadius: RADIUS.md,
    },
  };
}
