import type { Root } from '../mdast';
import type { MarkdownAstDecodeLimits, MarkdownDiagnostic } from '../types';
import {
  assertMdastRootShape,
  assertPlainObject,
  cloneMdxAttributes,
  cloneTableNode,
  optionalReferenceType,
  readBoundedDenseArray,
  readOptionalBoolean,
  readOptionalString,
  readOwn,
  requireString,
} from './markdownAstGuards';

export {
  assertMdastRootShape,
  resolveMdastDecodeLimits,
} from './markdownAstGuards';
export {
  createFrontmatterMdastNode,
  extractLeadingFrontmatterFromMdast,
  prependFrontmatterNode,
} from './markdownFrontmatter';

const SIMPLE_CONTAINERS = new Set([
  'blockquote',
  'delete',
  'emphasis',
  'paragraph',
  'root',
  'strong',
  'tableCell',
  'tableRow',
]);

const LITERAL_LEAVES = new Set([
  'html',
  'inlineCode',
  'inlineMath',
  'math',
  'text',
  'toml',
  'yaml',
]);

type UniformNodeSpec = Readonly<{
  hasChildren?: true;
  hasReferenceType?: true;
  optionalBooleans?: readonly string[];
  optionalNullableBooleans?: readonly string[];
  optionalNullableStrings?: readonly string[];
  optionalStrings?: readonly string[];
  requiredStrings?: readonly string[];
}>;

const UNIFORM_NODE_SPECS: Record<string, UniformNodeSpec> = {
  code: {
    optionalNullableStrings: ['lang', 'meta'],
    requiredStrings: ['value'],
  },
  definition: {
    optionalNullableStrings: ['label', 'title'],
    requiredStrings: ['identifier', 'url'],
  },
  footnoteDefinition: {
    hasChildren: true,
    optionalNullableStrings: ['label'],
    requiredStrings: ['identifier'],
  },
  footnoteReference: {
    optionalNullableStrings: ['label'],
    requiredStrings: ['identifier'],
  },
  image: {
    optionalNullableStrings: ['alt', 'title'],
    requiredStrings: ['url'],
  },
  imageReference: {
    hasReferenceType: true,
    optionalNullableStrings: ['alt', 'label'],
    requiredStrings: ['identifier'],
  },
  link: {
    hasChildren: true,
    optionalNullableStrings: ['title'],
    requiredStrings: ['url'],
  },
  linkReference: {
    hasChildren: true,
    hasReferenceType: true,
    optionalNullableStrings: ['label'],
    requiredStrings: ['identifier'],
  },
  listItem: {
    hasChildren: true,
    optionalNullableBooleans: ['checked', 'spread'],
  },
  wikilink: {
    optionalBooleans: ['embed'],
    optionalStrings: ['alias', 'blockId', 'heading'],
    requiredStrings: ['target'],
  },
};

type CloneFrame =
  | Readonly<{
      depth: number;
      expectedChildType?: string;
      kind: 'enter';
      parentChildren: unknown[];
      raw: unknown;
    }>
  | Readonly<{
      kind: 'exit';
      node: object;
    }>;

export type ClonedMdastResult = Readonly<{
  characters: number;
  root: Root;
}>;

const cloneUniformNode = (
  obj: Record<string, unknown>,
  type: string,
  spec: UniformNodeSpec,
  checkNodes: (delta: number) => boolean,
  addChars: (value: string | null | undefined) => boolean
): Readonly<{
  cloned: Record<string, unknown>;
  rawChildren: unknown[] | null;
}> | null => {
  const cloned: Record<string, unknown> = { type };

  for (const key of spec.requiredStrings ?? []) {
    const value = requireString(obj, key, type);

    if (!addChars(value)) return null;
    cloned[key] = value;
  }
  for (const key of spec.optionalNullableStrings ?? []) {
    const value = readOptionalString(obj, key, type, true);

    if (!addChars(value)) return null;
    if (value !== undefined) cloned[key] = value;
  }
  for (const key of spec.optionalStrings ?? []) {
    const value = readOptionalString(obj, key, type, false);

    if (!addChars(value)) return null;
    if (value !== undefined) cloned[key] = value;
  }
  for (const key of spec.optionalNullableBooleans ?? []) {
    const value = readOptionalBoolean(obj, key, type, true);

    if (value !== undefined) cloned[key] = value;
  }
  for (const key of spec.optionalBooleans ?? []) {
    const value = readOptionalBoolean(obj, key, type, false);

    if (value !== undefined) cloned[key] = value;
  }
  if (spec.hasReferenceType) {
    const referenceType = optionalReferenceType(obj, type);

    if (referenceType !== undefined) cloned.referenceType = referenceType;
  }
  let rawChildren: unknown[] | null = null;

  if (spec.hasChildren) {
    rawChildren = readBoundedDenseArray(
      readOwn(obj, 'children'),
      `Markdown AST "${type}" children`,
      checkNodes
    );
    if (!rawChildren) return null;
    cloned.children = [];
  }

  return { cloned, rawChildren };
};

/**
 * Validate and deep-clone an untrusted `mdast.Root` iteratively into fresh
 * plain objects without mutating caller inputs. Strips `data` and `position`,
 * rejects non-plain objects, malformed per-kind shapes, getters, and cycles
 * with `TypeError`, and enforces `maxNodes` (including projected padded table
 * cells, attributes, and alignments), `maxDepth`, and `maxCharacters` with
 * `markdown-limit-exceeded` diagnostics.
 */
export const cloneValidatedMdast = (
  root: unknown,
  limits: MarkdownAstDecodeLimits,
  report: (diagnostic: MarkdownDiagnostic) => void
): ClonedMdastResult | null => {
  const rootObj = assertMdastRootShape(root);

  let totalNodes = 0;
  let totalCharacters = 0;

  const checkNodes = (delta: number): boolean => {
    totalNodes += delta;
    if (totalNodes > limits.maxNodes) {
      report({
        actual: totalNodes,
        code: 'markdown-limit-exceeded',
        limit: 'maxNodes',
        maximum: limits.maxNodes,
        message: `Markdown AST exceeds ${limits.maxNodes} syntax nodes.`,
        severity: 'error',
      });

      return false;
    }

    return true;
  };

  const addChars = (value: string | null | undefined): boolean => {
    if (!value) return true;
    totalCharacters += value.length;
    if (totalCharacters > limits.maxCharacters) {
      report({
        actual: totalCharacters,
        code: 'markdown-limit-exceeded',
        limit: 'maxCharacters',
        maximum: limits.maxCharacters,
        message: `Markdown AST exceeds ${limits.maxCharacters} characters.`,
        severity: 'error',
      });

      return false;
    }

    return true;
  };

  if (!checkNodes(1)) return null;

  const ancestors = new Set<object>();
  const holder: unknown[] = [];
  const stack: CloneFrame[] = [
    { depth: 0, kind: 'enter', parentChildren: holder, raw: rootObj },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();

    if (!frame) break;
    if (frame.kind === 'exit') {
      ancestors.delete(frame.node);
      continue;
    }

    const obj = assertPlainObject(frame.raw, 'Markdown AST node');

    if (ancestors.has(obj)) {
      throw new TypeError('Markdown AST cannot contain cycles.');
    }
    if (frame.depth > limits.maxDepth) {
      report({
        actual: frame.depth,
        code: 'markdown-limit-exceeded',
        limit: 'maxDepth',
        maximum: limits.maxDepth,
        message: `Markdown AST depth exceeds ${limits.maxDepth}.`,
        severity: 'error',
      });

      return null;
    }

    const type = readOwn(obj, 'type');

    if (typeof type !== 'string' || type.length === 0) {
      throw new TypeError(
        'Markdown AST node requires a non-empty string "type".'
      );
    }
    if (!addChars(type)) return null;
    if (frame.expectedChildType && type !== frame.expectedChildType) {
      throw new TypeError(
        `Markdown AST expected "${frame.expectedChildType}" child, got "${type}".`
      );
    }

    let cloned: Record<string, unknown>;
    let rawChildren: unknown[] | null = null;
    let nextExpectedChildType: string | undefined;

    if (SIMPLE_CONTAINERS.has(type)) {
      rawChildren = readBoundedDenseArray(
        readOwn(obj, 'children'),
        `Markdown AST "${type}" children`,
        checkNodes
      );
      if (!rawChildren) return null;
      cloned = { children: [], type };
    } else if (LITERAL_LEAVES.has(type)) {
      const value = requireString(obj, 'value', type);

      if (!addChars(value)) return null;
      cloned = { type, value };
    } else if (type === 'break' || type === 'thematicBreak') {
      cloned = { type };
    } else if (Object.hasOwn(UNIFORM_NODE_SPECS, type)) {
      const uniform = cloneUniformNode(
        obj,
        type,
        UNIFORM_NODE_SPECS[type],
        checkNodes,
        addChars
      );

      if (!uniform) return null;
      ({ cloned, rawChildren } = uniform);
    } else {
      switch (type) {
        case 'heading': {
          const depth = readOwn(obj, 'depth');

          if (
            typeof depth !== 'number' ||
            !Number.isInteger(depth) ||
            depth < 1 ||
            depth > 6
          ) {
            throw new TypeError(
              'Markdown AST "heading" node requires integer "depth" between 1 and 6.'
            );
          }
          rawChildren = readBoundedDenseArray(
            readOwn(obj, 'children'),
            'Markdown AST "heading" children',
            checkNodes
          );
          if (!rawChildren) return null;
          cloned = { children: [], depth, type };
          break;
        }
        case 'list': {
          const ordered = readOptionalBoolean(obj, 'ordered', type, true);
          const spread = readOptionalBoolean(obj, 'spread', type, true);
          const start = readOwn(obj, 'start');

          if (
            start !== undefined &&
            start !== null &&
            (typeof start !== 'number' || !Number.isSafeInteger(start))
          ) {
            throw new TypeError(
              'Markdown AST "list" node "start" must be a safe integer or null.'
            );
          }
          rawChildren = readBoundedDenseArray(
            readOwn(obj, 'children'),
            'Markdown AST "list" children',
            checkNodes
          );
          if (!rawChildren) return null;
          nextExpectedChildType = 'listItem';
          cloned = {
            children: [],
            ...(ordered === undefined ? {} : { ordered }),
            ...(spread === undefined ? {} : { spread }),
            ...(start === undefined ? {} : { start }),
            type,
          };
          break;
        }
        case 'mdxJsxFlowElement':
        case 'mdxJsxTextElement': {
          const name = readOptionalString(obj, 'name', type, true);

          if (name === undefined) {
            throw new TypeError(
              `Markdown AST "${type}" node requires string or null "name".`
            );
          }
          if (!addChars(name)) return null;
          const attributes = cloneMdxAttributes(
            readOwn(obj, 'attributes'),
            type,
            checkNodes,
            addChars
          );

          if (!attributes) return null;
          rawChildren = readBoundedDenseArray(
            readOwn(obj, 'children'),
            `Markdown AST "${type}" children`,
            checkNodes
          );
          if (!rawChildren) return null;
          cloned = { attributes, children: [], name, type };
          break;
        }
        case 'table': {
          const table = cloneTableNode(
            obj,
            limits,
            () => totalNodes,
            checkNodes
          );

          if (!table) return null;
          ({ cloned, rawChildren } = table);
          nextExpectedChildType = 'tableRow';
          break;
        }
        default: {
          // Unknown valid node kinds reduce to `{ type }` so untrusted fields
          // never reach decoders; `convertNodesDeserialize` reports them.
          const rawUnknownChildren = readOwn(obj, 'children');

          if (
            rawUnknownChildren !== undefined &&
            !readBoundedDenseArray(
              rawUnknownChildren,
              `Markdown AST "${type}" children`,
              checkNodes
            )
          ) {
            return null;
          }
          cloned = { type };
          break;
        }
      }
    }

    if (type === 'tableRow') {
      nextExpectedChildType = 'tableCell';
    }

    frame.parentChildren.push(cloned);

    if (rawChildren && rawChildren.length > 0) {
      ancestors.add(obj);
      stack.push({ kind: 'exit', node: obj });
      const targetChildren = cloned.children as unknown[];

      for (let index = rawChildren.length - 1; index >= 0; index--) {
        stack.push({
          depth: frame.depth + 1,
          expectedChildType: nextExpectedChildType,
          kind: 'enter',
          parentChildren: targetChildren,
          raw: rawChildren[index],
        });
      }
    }
  }

  return {
    characters: totalCharacters,
    root: (holder[0] as Root | undefined) ?? {
      children: [],
      type: 'root',
    },
  };
};
