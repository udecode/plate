import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type Path,
} from '../../../core';
import type {
  DocxBlockProps,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import {
  type ListElement,
  type ListStyleScheme,
  resolveElementListStyle,
} from '../../internal/listAndTableHelpers.internal';
import type {
  ChildrenLocation,
  DocxListItem,
  NodeLocation,
  PendingInline,
} from './compileAstTypes';
import type { ReviewRun } from './reviewProjection';
import type { DocxRunStyle } from './styles';

export const SHARED_BLOCK_PROP_KEYS = [
  'align',
  'firstLineIndentPx',
  'indentEndPx',
  'indentPx',
  'keepLines',
  'keepNext',
  'lineHeight',
  'pageBreakAfter',
  'pageBreakBefore',
  'spaceAfterPx',
  'spaceBeforePx',
  'tabStops',
  'widowControl',
] as const satisfies ReadonlyArray<Exclude<keyof DocxBlockProps, 'bookmark'>>;

const BLOCK_PROP_KEYS = [
  ...SHARED_BLOCK_PROP_KEYS,
  'bookmark',
] as const satisfies ReadonlyArray<keyof DocxBlockProps>;

export const copyDefinedKeys = <
  TTarget extends object,
  K extends keyof TTarget,
>(
  target: TTarget,
  source: Readonly<Partial<Pick<TTarget, K>>>,
  keys: readonly K[],
  overwrite = true
): void => {
  for (const key of keys) {
    const value = source[key];

    if (value !== undefined && (overwrite || target[key] === undefined)) {
      target[key] = value;
    }
  }
};

export const resolveSyntaxStyle = (
  className: string,
  syntax: Readonly<Record<string, DocxRunStyle>> | undefined
): DocxRunStyle | undefined => {
  if (!syntax) return undefined;
  const rawTokens = className
    .split(/\s+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (rawTokens.length === 0) return undefined;
  const stripped = rawTokens.map((token) =>
    token.startsWith('hljs-') ? token.slice(5) : token
  );

  // Highest specificity: full dot-joined compound tokens first, then single tokens.
  const candidates: string[] = [];

  if (stripped.length > 1) {
    candidates.push(stripped.join('.'), rawTokens.join('.'));
    for (let i = 0; i < stripped.length - 1; i += 1) {
      candidates.push(`${stripped[i]}.${stripped[i + 1]}`);
    }
  }
  for (let i = stripped.length - 1; i >= 0; i -= 1) {
    candidates.push(stripped[i]);
    if (rawTokens[i] !== stripped[i]) candidates.push(rawTokens[i]);
  }

  for (const key of candidates) {
    const style = syntax[key];

    if (style) return style;
  }

  return undefined;
};

export const listItemOf = (
  listInstalled: boolean,
  ordinal: () => number,
  element: ElementNode,
  list: DocxListItem['list'],
  defaultLevelStyles?: ListStyleScheme
): DocxListItem | undefined => {
  if (!listInstalled) return undefined;
  const listElement = element as ListElement;
  const base = {
    level: Math.max(0, (listElement.indent ?? 1) - 1),
    levels: listElement.listLevels,
    list,
  };
  const explicitStyle =
    typeof listElement.listStyle === 'string' &&
    listElement.listStyle.length > 0
      ? listElement.listStyle
      : undefined;

  switch (listElement.listType) {
    case 'bulleted': {
      return {
        ...base,
        marker: {
          ...(explicitStyle !== undefined ? { explicitStyle } : {}),
          kind: 'bulleted',
          style:
            resolveElementListStyle(listElement, defaultLevelStyles) ?? 'disc',
        },
      };
    }
    case 'numbered': {
      return {
        ...base,
        marker: {
          ...(explicitStyle !== undefined ? { explicitStyle } : {}),
          kind: 'numbered',
          number: ordinal(),
          restart: listElement.listRestart !== undefined,
          style:
            resolveElementListStyle(listElement, defaultLevelStyles) ??
            'decimal',
        },
      };
    }
    case 'task': {
      return {
        ...base,
        marker: {
          checked: listElement.checked === true,
          kind: 'task',
          strikethrough: listElement.listStyle !== 'no-strikethrough',
        },
      };
    }
    default: {
      return undefined;
    }
  }
};

export const mergeMarks = (
  base: DocxRunMarks | undefined,
  extra: DocxRunMarks | undefined
): DocxRunMarks | undefined => {
  if (!base) return extra;
  if (!extra) return base;

  return { ...base, ...extra };
};

export const mergeBlockProps = (
  target: DocxBlockProps,
  extra: DocxBlockProps | null
): DocxBlockProps => {
  if (!extra) return target;
  const merged: { -readonly [K in keyof DocxBlockProps]: DocxBlockProps[K] } = {
    ...target,
  };

  copyDefinedKeys(merged, extra, BLOCK_PROP_KEYS);

  return merged;
};

export const mergeInlineMarks = (
  inlines: PendingInline[],
  marks: DocxRunMarks
): PendingInline[] =>
  inlines.map((inline) => {
    if (inline.kind === 'text') {
      return { ...inline, marks: mergeMarks(marks, inline.marks) };
    }
    if (inline.kind === 'link') {
      return { ...inline, children: mergeInlineMarks(inline.children, marks) };
    }

    return inline;
  });

const REVIEWABLE_INLINE_KINDS = new Set([
  'footnoteReference',
  'inlineEquation',
  'inlineImage',
  'lineBreak',
  'mention',
  'text',
  'wordField',
]);

type ReviewableInlineLike =
  | Readonly<{ children: readonly ReviewableInlineLike[]; kind: 'link' }>
  | Readonly<{ kind: string; reviewRun?: ReviewRun }>;

export function attachReviewRunToInlines<T extends ReviewableInlineLike>(
  inlines: T[],
  reviewRun: ReviewRun | undefined
): T[];
export function attachReviewRunToInlines<T extends ReviewableInlineLike>(
  inlines: readonly T[],
  reviewRun: ReviewRun | undefined
): readonly T[];
export function attachReviewRunToInlines<T extends ReviewableInlineLike>(
  inlines: readonly T[],
  reviewRun: ReviewRun | undefined
): readonly T[] {
  if (!reviewRun) return inlines;

  return inlines.map((inline) => {
    if (inline.kind === 'link' && 'children' in inline) {
      return {
        ...inline,
        children: attachReviewRunToInlines(inline.children, reviewRun),
      };
    }
    if (REVIEWABLE_INLINE_KINDS.has(inline.kind)) {
      return 'reviewRun' in inline && inline.reviewRun
        ? inline
        : { ...inline, reviewRun };
    }

    return inline;
  });
}

export const indexStoryTree = (
  nodes: readonly Descendant[],
  root: string,
  parentPath: Path,
  nodeLocations: WeakMap<object, NodeLocation>,
  childrenLocations: WeakMap<readonly Descendant[], ChildrenLocation>
) => {
  childrenLocations.set(nodes, { parentPath, root });
  nodes.forEach((node, index) => {
    const path = [...parentPath, index];

    nodeLocations.set(node, { path, root });
    if (isElementNode(node)) {
      indexStoryTree(
        node.children,
        root,
        path,
        nodeLocations,
        childrenLocations
      );
    }
  });
};
