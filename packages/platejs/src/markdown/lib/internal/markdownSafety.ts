import {
  decideInterchangeUrl,
  isScriptCapableUrl,
  isScriptUrl,
} from '../../../interchange';
import type { Nodes, Parent, Root, RootContent } from '../mdast';
import type { MarkdownDiagnostic, MarkdownSourceLocation } from '../types';
import { isGfmAlertText } from './markdownEscapes';

type MarkdownSafetyOptions = Readonly<{
  lossPolicy: 'allow' | 'reject';
  phase: 'parse' | 'serialize';
  report: (diagnostic: MarkdownDiagnostic) => void;
  sourceLocation?: (node: RootContent) => MarkdownSourceLocation | undefined;
}>;

const isUnsafe = (role: 'image' | 'navigation', url: string) => {
  const decision = decideInterchangeUrl(role, url);

  return !decision.ok && decision.reason !== 'empty';
};

/**
 * Remove destinations no reader or page may act on from standard link, image
 * and definition syntax. Parsing runs this before any mapping reads the tree;
 * serializing runs it on the emitted tree. A link keeps its label and an image
 * its alt text; an empty destination is unresolved, not unsafe.
 */
export const cleanMarkdownDestinations = (
  tree: Root,
  { lossPolicy, phase, report, sourceLocation }: MarkdownSafetyOptions
) => {
  // A link or definition keeps its label, so losing its destination warns
  // under every policy; a lost image follows the loss policy.
  const reportRemoval = (
    node: RootContent,
    impact: 'lossless' | 'lossy',
    message: string
  ) =>
    report({
      code: 'markdown-unsafe-content',
      impact,
      message,
      nodeType: node.type,
      phase,
      severity:
        impact === 'lossless' || lossPolicy === 'allow' || node.type !== 'image'
          ? 'warning'
          : 'error',
      source: sourceLocation?.(node),
    });
  const clean = (parent: { children: Parent['children'] }) => {
    parent.children = parent.children.flatMap((child): RootContent[] => {
      if (child.type === 'link' && isUnsafe('navigation', child.url)) {
        reportRemoval(
          child,
          isScriptCapableUrl(child.url) ? 'lossless' : 'lossy',
          'Markdown link destination is not safe to open and was removed; its label was kept.'
        );
        clean(child);

        return child.children;
      }
      if (child.type === 'definition' && isUnsafe('navigation', child.url)) {
        reportRemoval(
          child,
          isScriptCapableUrl(child.url) ? 'lossless' : 'lossy',
          'Markdown link definition is not safe to open and was removed; its references read as text.'
        );

        return [];
      }
      if (child.type === 'image' && isUnsafe('image', child.url)) {
        // A script source never rendered, so only its alt text was visible.
        reportRemoval(
          child,
          isScriptUrl(child.url) ? 'lossless' : 'lossy',
          child.alt
            ? 'Markdown image source is not an allowed image source; the image was removed and its alt text kept.'
            : 'Markdown image source is not an allowed image source; the image was removed.'
        );

        return child.alt ? [{ type: 'text', value: child.alt }] : [];
      }
      if ('children' in child) clean(child);

      return [child];
    });
    // An unwrapped label joins the text around it.
    parent.children = parent.children.reduce<Parent['children']>(
      (children, child) => {
        const previous = children.at(-1);

        if (
          previous?.type === 'text' &&
          child.type === 'text' &&
          !isGfmAlertText(previous)
        ) {
          children[children.length - 1] = {
            ...previous,
            value: previous.value + child.value,
          };
        } else {
          (children as Nodes[]).push(child);
        }

        return children;
      },
      []
    );
  };

  clean(tree);
};

export type MarkdownReader = (source: string) => Root;

const INLINE_MARKUP_AFTER_LT =
  /[A-Za-z][A-Za-z\d-]*(?:\s*\/?>|\s+[A-Za-z_:])|\/[A-Za-z][A-Za-z\d-]*\s*>|!(?:--|[A-Za-z]|\[CDATA\[)|\?|[A-Za-z][A-Za-z\d+.-]{1,31}:[^\0- <>]*(?:>|$)/
    .source;
const MARKUP_LT = new RegExp(`<(?=${INLINE_MARKUP_AFTER_LT})`, 'g');
const MARKUP_LT_TEST = new RegExp(`<(?=${INLINE_MARKUP_AFTER_LT})`);
const TO_END_TAG_LINE =
  /^([\t ]{0,3})<(?=(?:pre|script|style|textarea)(?:[\s>]|$))/im;
const TEX_INDENT = '    ';
const TEXT_LINE = /^(?=.*\S)/gm;
const INDENTED_TEXT_LINE = /^ {4}(?=.*\S)/gm;

const isIndentedTex = (value: string) => {
  const lines = value.split('\n').filter((line) => /\S/.test(line));

  return lines.length > 0 && lines.every((line) => line.startsWith(TEX_INDENT));
};

const isBlankIndentedTex = (value: string) =>
  value.startsWith('\n') && isIndentedTex(value.slice(1));

const hasUnsafeBlockMathTag = (value: string) => {
  if (!value.includes('<')) return false;

  return MARKUP_LT_TEST.test(`${value}\n$$`) || TO_END_TAG_LINE.test(value);
};

const isEscapedBlankMath = (value: string): boolean => {
  if (!isBlankIndentedTex(value)) return false;

  const unwrapped = value.slice(1).replaceAll(INDENTED_TEXT_LINE, '');

  return hasUnsafeBlockMathTag(unwrapped) || isEscapedBlankMath(unwrapped);
};

/**
 * A reader without math reads `$…$` and a `$$` block as Markdown text, where
 * TeX such as `<img src=x onerror=alert(1)>` is raw HTML and
 * `<javascript:alert(1)>` is a link. Inline TeX containing a `<` that could
 * start a tag or autolink writes a space after `<`; block `$$` TeX prefixes
 * a blank line and indents every non-blank line by four spaces so every line
 * reads as an indented code block while round-tripping losslessly. Multi-block
 * `$$` TeX without markup tags indents each text line by four spaces.
 */
export const writeMathSafely = (node: Nodes, read: MarkdownReader) => {
  if (node.type === 'inlineMath' && node.value.includes('<')) {
    const after = '$';
    const written = `${node.value}${after}`;

    if (MARKUP_LT_TEST.test(written)) {
      node.value = written.replaceAll(MARKUP_LT, '< ').slice(0, -after.length);
    }
  }
  if (node.type === 'math') {
    if (hasUnsafeBlockMathTag(node.value) || isEscapedBlankMath(node.value)) {
      node.value = `\n${node.value.replaceAll(TEXT_LINE, TEX_INDENT)}`;
    } else {
      const [first, ...rest] = read(`$$\n${node.value}\n$$`).children;

      if (
        (/\S/.test(node.value) &&
          (first?.type !== 'paragraph' || rest.length > 0)) ||
        isIndentedTex(node.value)
      ) {
        const indented = node.value.replaceAll(TEXT_LINE, TEX_INDENT);

        node.value = isEscapedBlankMath(indented) ? `\n${indented}` : indented;
      }
    }
  }
  if ('children' in node) {
    for (const child of node.children) writeMathSafely(child, read);
  }
};

export const readMathSafely = (node: Nodes) => {
  if (node.type === 'math') {
    if (isEscapedBlankMath(node.value)) {
      node.value = node.value.slice(1).replaceAll(INDENTED_TEXT_LINE, '');
    } else if (isIndentedTex(node.value)) {
      node.value = node.value.replaceAll(INDENTED_TEXT_LINE, '');
    }
  }
  if ('children' in node) node.children.forEach(readMathSafely);
};
