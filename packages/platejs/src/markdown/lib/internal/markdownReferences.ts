import type { Plugin as UnifiedPlugin } from 'unified';

import type {
  Definition,
  FootnoteDefinition,
  FootnoteReference,
  Image,
  Link,
  Parent,
  Root,
  RootContent,
} from '../mdast';
import type { MarkdownDiagnostic } from '../types';
import { walkMdast } from './walkMdast';

const rootsWithDefinitions = new WeakSet<Root>();

export const hasMarkdownDefinitions = (tree: Root): boolean =>
  rootsWithDefinitions.has(tree);

// Matches `micromark-util-normalize-identifier` (CommonMark 4.7): collapse ASCII
// whitespace only, trim leading/trailing ASCII space, then fold Unicode case.
const normalizeReferenceIdentifier = (value: string): string =>
  value
    .replaceAll(/[\t\n\r ]+/g, ' ')
    .replace(/^ | $/g, '')
    .toLowerCase()
    .toUpperCase();

/**
 * Resolve reference-style links and images against their definitions in linear
 * time without requiring `unified`. When `unwrapUnresolved` is enabled (direct
 * `decodeMdast`), an unresolved `linkReference` unwraps to its children and
 * an unresolved `imageReference` falls back to its alt text while reporting a
 * `markdown-unsupported-node` diagnostic.
 */
export const resolveMarkdownReferences = (
  tree: Root,
  options?: Readonly<{
    initialCharacters?: number;
    lossPolicy?: 'allow' | 'reject';
    maxCharacters?: number;
    normalize?: boolean;
    report?: (diagnostic: MarkdownDiagnostic) => void;
    unwrapUnresolved?: boolean;
  }>
): void => {
  const keyOf = options?.normalize
    ? normalizeReferenceIdentifier
    : (value: string) => value;
  const maxCharacters = options?.maxCharacters;
  let totalCharacters = options?.initialCharacters ?? 0;
  let characterLimitExceeded = false;

  const chargeResolvedDefinition = (definition: Definition): boolean => {
    if (maxCharacters === undefined) return true;
    totalCharacters += definition.url.length + (definition.title?.length ?? 0);
    if (totalCharacters > maxCharacters) {
      if (!characterLimitExceeded) {
        characterLimitExceeded = true;
        options?.report?.({
          actual: totalCharacters,
          code: 'markdown-limit-exceeded',
          limit: 'maxCharacters',
          maximum: maxCharacters,
          message: `Markdown AST exceeds ${maxCharacters} characters.`,
          severity: 'error',
        });
      }

      return false;
    }

    return true;
  };

  const definitions = new Map<string, Definition>();
  const footnotes = new Map<string, string>();

  walkMdast(
    tree,
    (node): node is Definition | FootnoteDefinition =>
      node.type === 'definition' || node.type === 'footnoteDefinition',
    (node) => {
      const key = keyOf(node.identifier);
      if (node.type === 'definition') {
        if (!definitions.has(key)) {
          definitions.set(key, node);
        }
      } else if (!footnotes.has(key)) {
        footnotes.set(key, node.label ?? node.identifier);
      }
    }
  );
  if (definitions.size > 0 || footnotes.size > 0) {
    rootsWithDefinitions.add(tree);
  }
  if (
    definitions.size === 0 &&
    footnotes.size === 0 &&
    !options?.unwrapUnresolved
  ) {
    return;
  }

  const rewrite = (parent: { children: Parent['children'] }): void => {
    if (characterLimitExceeded) return;
    const next: RootContent[] = [];

    for (const child of parent.children) {
      if (characterLimitExceeded) return;
      if (child.type === 'definition') continue;
      if (child.type === 'footnoteReference') {
        const label = footnotes.get(keyOf(child.identifier));
        if (label !== undefined) child.label = label;
      }
      if (child.type === 'linkReference') {
        rewrite(child);
        if (characterLimitExceeded) return;
        const definition = definitions.get(keyOf(child.identifier));

        if (definition) {
          if (!chargeResolvedDefinition(definition)) return;
          const resolved: Link = {
            children: child.children,
            position: child.position,
            title: definition.title,
            type: 'link',
            url: definition.url,
          };

          next.push(resolved);
          continue;
        }
        if (options?.unwrapUnresolved) {
          options.report?.({
            action: 'unwrapped',
            code: 'markdown-unsupported-node',
            impact: 'lossy',
            message: `Markdown link reference "${child.identifier}" has no matching definition and was unwrapped.`,
            nodeType: 'linkReference',
            owner: 'markdown',
            phase: 'parse',
            severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
          });
          for (const grandchild of child.children) {
            next.push(grandchild);
          }
          continue;
        }
        next.push(child);
        continue;
      }
      if (child.type === 'imageReference') {
        const definition = definitions.get(keyOf(child.identifier));

        if (definition) {
          if (!chargeResolvedDefinition(definition)) return;
          const resolved: Image = {
            alt: child.alt,
            position: child.position,
            title: definition.title,
            type: 'image',
            url: definition.url,
          };

          next.push(resolved);
          continue;
        }
        if (options?.unwrapUnresolved) {
          options.report?.({
            action: child.alt ? 'replaced' : 'dropped',
            code: 'markdown-unsupported-node',
            impact: 'lossy',
            message: `Markdown image reference "${child.identifier}" has no matching definition.`,
            nodeType: 'imageReference',
            owner: 'markdown',
            phase: 'parse',
            severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
          });
          if (child.alt) next.push({ type: 'text', value: child.alt });
          continue;
        }
        next.push(child);
        continue;
      }
      if ('children' in child) rewrite(child);
      next.push(child);
    }

    parent.children = next;
  };

  rewrite(tree);
};

/**
 * Resolve reference-style links and images against their definitions within
 * one conversion. micromark only creates a reference when its definition
 * exists, so every reference resolves; definitions carry no content of their
 * own and are consumed.
 */
export const remarkResolveMarkdownReferences: UnifiedPlugin<[], Root> =
  () => (tree) => {
    resolveMarkdownReferences(tree);
  };

const normalizeFootnoteLabel = (label: string) =>
  label.replaceAll(/\s+/g, ' ').trim().toLowerCase();

/**
 * Give each distinct footnote label a spelling that stays distinct after
 * CommonMark label normalization (`A` and `a` would otherwise merge), and
 * report references whose definition is missing from the output.
 */
export const allocateMarkdownFootnoteLabels = (
  tree: Root,
  reportUnresolved: (label: string) => void
) => {
  const nodes: Array<FootnoteDefinition | FootnoteReference> = [];

  walkMdast(
    tree,
    (node): node is FootnoteDefinition | FootnoteReference =>
      node.type === 'footnoteDefinition' || node.type === 'footnoteReference',
    (node) => {
      nodes.push(node);
    }
  );
  if (nodes.length === 0) return;

  const labels = new Map<string, string>();
  const taken = new Set<string>();

  for (const node of nodes) {
    if (labels.has(node.identifier)) continue;
    let label = node.identifier;

    for (let suffix = 2; taken.has(normalizeFootnoteLabel(label)); suffix++) {
      label = `${node.identifier}-${suffix}`;
    }
    labels.set(node.identifier, label);
    taken.add(normalizeFootnoteLabel(label));
  }

  const defined = new Set(
    nodes
      .filter((node) => node.type === 'footnoteDefinition')
      .map((node) => node.identifier)
  );

  for (const node of nodes) {
    const label = labels.get(node.identifier) ?? node.identifier;

    if (node.type === 'footnoteReference' && !defined.has(node.identifier)) {
      reportUnresolved(node.identifier);
    }
    node.identifier = label;
    node.label = label;
  }
};
