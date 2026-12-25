import type { Value } from 'platejs';

import { createHugeDocumentValue } from '@/registry/examples/values/huge-document-value';

import type { EditorPerfWorkloadId } from '../workloads';

const DENSE_TEXT_SEGMENTS = [
  'Alpha segment.',
  'Beta segment.',
  'Gamma segment.',
  'Delta segment.',
  'Epsilon segment.',
  'Zeta segment.',
];

type MarkedWorkloadSpec = Readonly<{
  cacheKey: string;
  markKey:
    | 'bold'
    | 'code'
    | 'highlight'
    | 'italic'
    | 'kbd'
    | 'script'
    | 'strikethrough'
    | 'underline';
  markValue?: 'sub' | 'sup' | true;
  text: string;
}>;

const MARKED_WORKLOAD_SPECS: Record<
  | 'huge-bold'
  | 'huge-code'
  | 'huge-highlight'
  | 'huge-italic'
  | 'huge-kbd'
  | 'huge-script'
  | 'huge-strikethrough'
  | 'huge-underline',
  MarkedWorkloadSpec
> = {
  'huge-bold': {
    cacheKey: 'bold',
    markKey: 'bold',
    text: 'Bold benchmark copy. This forces intrinsic mark components without changing the element path.',
  },
  'huge-code': {
    cacheKey: 'code',
    markKey: 'code',
    text: 'Code benchmark copy. This forces intrinsic code components without changing the element path.',
  },
  'huge-highlight': {
    cacheKey: 'highlight',
    markKey: 'highlight',
    text: 'Highlight benchmark copy. This forces intrinsic mark components without changing the element path.',
  },
  'huge-italic': {
    cacheKey: 'italic',
    markKey: 'italic',
    text: 'Italic benchmark copy. This forces intrinsic mark components without changing the element path.',
  },
  'huge-kbd': {
    cacheKey: 'kbd',
    markKey: 'kbd',
    text: 'Kbd benchmark copy. This forces a hard-affinity intrinsic mark component without changing the element path.',
  },
  'huge-script': {
    cacheKey: 'script',
    markKey: 'script',
    markValue: 'sub',
    text: 'Script benchmark copy. This forces an enum-valued mark renderer without changing the element path.',
  },
  'huge-strikethrough': {
    cacheKey: 'strikethrough',
    markKey: 'strikethrough',
    text: 'Strikethrough benchmark copy. This forces an intrinsic mark component without changing the element path.',
  },
  'huge-underline': {
    cacheKey: 'underline',
    markKey: 'underline',
    text: 'Underline benchmark copy. This forces an intrinsic mark component without changing the element path.',
  },
};

const mixedBlockDocumentCache = new Map<number, Value>();
const paragraphDocumentCache = new Map<number, Value>();
const headingDocumentCache = new Map<number, Value>();
const blockquoteDocumentCache = new Map<number, Value>();
const markDocumentCache = new Map<string, Value>();
const denseTextDocumentCache = new Map<number, Value>();
const denseInlinePropsDocumentCache = new Map<number, Value>();
const fallbackParagraphDocumentCache = new Map<number, Value>();

export function cloneValue(value: Value): Value {
  return value.map((node) => structuredClone(node));
}

function buildMixedBlockValue(blocks: number): Value {
  const cachedValue = mixedBlockDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = createHugeDocumentValue({ blocks, engine: 'plate' });

  mixedBlockDocumentCache.set(blocks, value);

  return cloneValue(value);
}

function buildParagraphValue(blocks: number): Value {
  const cachedValue = paragraphDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, () => ({
    children: [{ text: 'Huge document paragraph.' }],
    type: 'paragraph',
  })) as Value;

  paragraphDocumentCache.set(blocks, value);

  return cloneValue(value);
}

function buildHeadingValue(blocks: number): Value {
  const cachedValue = headingDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, (_, index) => ({
    children: [{ text: `Huge document heading ${index + 1}.` }],
    level: 1,
    type: 'heading',
  })) as Value;

  headingDocumentCache.set(blocks, value);

  return cloneValue(value);
}

function buildBlockquoteValue(blocks: number): Value {
  const cachedValue = blockquoteDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, () => ({
    children: [
      {
        text: 'Blockquote benchmark copy. This forces intrinsic element components instead of the fallback paragraph path.',
      },
    ],
    type: 'blockquote',
  })) as Value;

  blockquoteDocumentCache.set(blocks, value);

  return cloneValue(value);
}

function buildMarkedValue(blocks: number, spec: MarkedWorkloadSpec): Value {
  const resolvedCacheKey = `${spec.cacheKey}:${blocks}`;
  const cachedValue = markDocumentCache.get(resolvedCacheKey);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, () => ({
    children: [{ [spec.markKey]: spec.markValue ?? true, text: spec.text }],
    type: 'paragraph',
  })) as Value;

  markDocumentCache.set(resolvedCacheKey, value);

  return cloneValue(value);
}

function buildHorizontalRuleValue(blocks: number): Value {
  const resolvedCacheKey = `hr:${blocks}`;
  const cachedValue = markDocumentCache.get(resolvedCacheKey);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, () => ({
    children: [{ text: '' }],
    type: 'horizontalRule',
  })) as Value;

  markDocumentCache.set(resolvedCacheKey, value);

  return cloneValue(value);
}

function buildDenseTextValue(blocks: number): Value {
  const cachedValue = denseTextDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, (_, blockIndex) => ({
    children: DENSE_TEXT_SEGMENTS.map((segment, segmentIndex) => ({
      text: `${segment} ${blockIndex}-${segmentIndex} `,
    })),
    type: 'paragraph',
  })) as Value;

  denseTextDocumentCache.set(blocks, value);

  return cloneValue(value);
}

function buildDenseInlinePropsValue(blocks: number): Value {
  const cachedValue = denseInlinePropsDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = Array.from({ length: blocks }, (_, blockIndex) => ({
    children: DENSE_TEXT_SEGMENTS.map((segment, segmentIndex) => ({
      commentId: `comment-${blockIndex}-${segmentIndex}`,
      ...(segmentIndex % 2 === 0 ? { search: 'hit' } : {}),
      text: `${segment} ${blockIndex}-${segmentIndex} `,
      tokenCount: segment.length,
    })),
    type: 'paragraph',
  })) as Value;

  denseInlinePropsDocumentCache.set(blocks, value);

  return cloneValue(value);
}

function buildFallbackParagraphValue(blocks: number): Value {
  const cachedValue = fallbackParagraphDocumentCache.get(blocks);

  if (cachedValue) {
    return cloneValue(cachedValue);
  }

  const value = buildMixedBlockValue(blocks).map((node) => {
    const nextNode = structuredClone(node);

    return {
      ...nextNode,
      ...(nextNode.type === 'paragraph' ? { type: 'quote' } : {}),
    };
  }) as Value;

  fallbackParagraphDocumentCache.set(blocks, value);

  return cloneValue(value);
}

export function getEditorPerfWorkloadValue({
  blocks,
  workloadId,
}: {
  blocks: number;
  workloadId: EditorPerfWorkloadId;
}) {
  switch (workloadId) {
    case 'huge-paragraph': {
      return buildParagraphValue(blocks);
    }
    case 'huge-heading': {
      return buildHeadingValue(blocks);
    }
    case 'huge-blockquote': {
      return buildBlockquoteValue(blocks);
    }
    case 'huge-bold':
    case 'huge-code':
    case 'huge-highlight':
    case 'huge-italic':
    case 'huge-kbd':
    case 'huge-script':
    case 'huge-strikethrough':
    case 'huge-underline': {
      return buildMarkedValue(blocks, MARKED_WORKLOAD_SPECS[workloadId]);
    }
    case 'huge-hr': {
      return buildHorizontalRuleValue(blocks);
    }
    case 'huge-dense-text': {
      return buildDenseTextValue(blocks);
    }
    case 'huge-dense-inline-props': {
      return buildDenseInlinePropsValue(blocks);
    }
    case 'huge-paragraph-fallback': {
      return buildFallbackParagraphValue(blocks);
    }
    case 'huge-mixed-block': {
      return buildMixedBlockValue(blocks);
    }
  }

  throw new Error('Unknown editor performance workload.');
}
