import {
  defineIndex,
  type EditorIndex,
  type Path,
  type ReadElement,
  type RootKey,
} from '../index';
import {
  collectConditionVariables,
  evaluateTemplateCondition,
  isPlainTemplateObject,
  isSafeTemplatePath,
  isSafeTemplateSegment,
  isTemplateClauseRule,
  isTemplateCondition,
  isTemplateTextLeaf,
  scanLocatedInlineTokens,
} from './scope';
import type {
  TemplateClauseSlot,
  TemplateCondition,
  TemplateConditionalSlot,
  TemplateRepeatSlot,
  TemplateSlotAdapter,
  TemplateValueKind,
  TemplateVariableSlot,
} from './types';

/** Serialize a `(root, path)` tuple into a deterministic map key. */
export const templatePathKey = (root: RootKey, path: Path): string =>
  `${root}:${path.join('.')}`;

const readElementProp = (
  node: ReadElement | Readonly<Record<string, unknown>>,
  key: string
): unknown => (node as Readonly<Record<string, unknown>>)[key];

/**
 * Default schema-neutral slot adapter recognizing:
 * - `variableRef` (`type === 'variableRef'` or `templateSlot.kind === 'variable'`)
 * - `conditionalBlock` (`templateRule` with `if`/`elseIf`/`else`, `type === 'conditionalBlock'`, or `templateSlot.kind === 'conditional'`)
 * - `repeatBlock` (`templateRule.repeat`, `type === 'repeatBlock'`, or `templateSlot.kind === 'repeat'`)
 * - `clauseRef` (`type === 'clauseRef'`, `clauseId`, or `templateSlot.kind === 'clause'`)
 * - Inline `{{var}}` tokens inside coalesced identical-mark text runs.
 */
export const DEFAULT_TEMPLATE_SLOT_ADAPTER: TemplateSlotAdapter = Object.freeze(
  {
    getClauseSlot: (node): TemplateClauseSlot | null => {
      const slotMeta = readElementProp(node, 'templateSlot');

      if (
        isPlainTemplateObject(slotMeta) &&
        slotMeta.kind === 'clause' &&
        typeof slotMeta.clauseId === 'string' &&
        slotMeta.clauseId.length > 0
      ) {
        const nodeId = readElementProp(node, 'id');
        const slotId =
          typeof slotMeta.slotId === 'string' && slotMeta.slotId.length > 0
            ? slotMeta.slotId
            : typeof nodeId === 'string' && nodeId.length > 0
              ? nodeId
              : slotMeta.clauseId;

        return Object.freeze({
          clauseId: slotMeta.clauseId,
          ...(slotMeta.locked === true ? { locked: true } : {}),
          slotId,
          ...(typeof slotMeta.sourceDocId === 'string'
            ? { sourceDocId: slotMeta.sourceDocId }
            : {}),
          ...(typeof slotMeta.version === 'string'
            ? { version: slotMeta.version }
            : {}),
        });
      }

      const type = readElementProp(node, 'type');
      const clauseId = readElementProp(node, 'clauseId');

      if (
        (type === 'clauseRef' || type === 'clause') &&
        typeof clauseId === 'string' &&
        clauseId.length > 0
      ) {
        const explicitSlotId =
          readElementProp(node, 'slotId') ??
          readElementProp(node, 'clauseOccurrenceId') ??
          readElementProp(node, 'id');
        const slotId =
          typeof explicitSlotId === 'string' && explicitSlotId.length > 0
            ? explicitSlotId
            : clauseId;
        const sourceDocId = readElementProp(node, 'sourceDocId');
        const version =
          readElementProp(node, 'clauseVersion') ??
          readElementProp(node, 'version');
        const locked = readElementProp(node, 'locked');

        return Object.freeze({
          clauseId,
          ...(locked === true ? { locked: true } : {}),
          slotId,
          ...(typeof sourceDocId === 'string' ? { sourceDocId } : {}),
          ...(typeof version === 'string' ? { version } : {}),
        });
      }

      return null;
    },

    getConditionalSlot: (node): TemplateConditionalSlot | null => {
      const slotMeta = readElementProp(node, 'templateSlot');

      if (isPlainTemplateObject(slotMeta) && slotMeta.kind === 'conditional') {
        const { branch } = slotMeta;

        if (branch === 'else') {
          return Object.freeze({
            branch: 'else',
            ...(typeof slotMeta.slotId === 'string'
              ? { slotId: slotMeta.slotId }
              : {}),
          });
        }
        if (
          (branch === 'if' || branch === 'elseIf') &&
          isTemplateCondition(slotMeta.condition)
        ) {
          return Object.freeze({
            branch,
            condition: slotMeta.condition,
            ...(typeof slotMeta.slotId === 'string'
              ? { slotId: slotMeta.slotId }
              : {}),
          });
        }
      }

      const rule = readElementProp(node, 'templateRule');

      if (isTemplateClauseRule(rule)) {
        if (rule.if) {
          return Object.freeze({
            branch: 'if',
            condition: rule.if,
            ...(rule.slotId ? { slotId: rule.slotId } : {}),
          });
        }
        if (rule.elseIf) {
          return Object.freeze({
            branch: 'elseIf',
            condition: rule.elseIf,
            ...(rule.slotId ? { slotId: rule.slotId } : {}),
          });
        }
        if (rule.else) {
          return Object.freeze({
            branch: 'else',
            ...(rule.slotId ? { slotId: rule.slotId } : {}),
          });
        }
      }

      if (readElementProp(node, 'type') === 'conditionalBlock') {
        const branch = readElementProp(node, 'branch');
        const condition = readElementProp(node, 'condition');
        const slotId =
          readElementProp(node, 'slotId') ?? readElementProp(node, 'id');

        if (branch === 'else') {
          return Object.freeze({
            branch: 'else',
            ...(typeof slotId === 'string' ? { slotId } : {}),
          });
        }
        if (
          (branch === 'if' || branch === 'elseIf' || branch === undefined) &&
          isTemplateCondition(condition)
        ) {
          return Object.freeze({
            branch: branch === 'elseIf' ? 'elseIf' : 'if',
            condition,
            ...(typeof slotId === 'string' ? { slotId } : {}),
          });
        }
      }

      return null;
    },

    getRepeatSlot: (node): TemplateRepeatSlot | null => {
      const slotMeta = readElementProp(node, 'templateSlot');

      if (
        isPlainTemplateObject(slotMeta) &&
        slotMeta.kind === 'repeat' &&
        typeof slotMeta.collection === 'string' &&
        isSafeTemplatePath(slotMeta.collection)
      ) {
        const nodeId = readElementProp(node, 'id');
        const slotId =
          typeof slotMeta.slotId === 'string' && slotMeta.slotId.length > 0
            ? slotMeta.slotId
            : typeof nodeId === 'string' && nodeId.length > 0
              ? nodeId
              : `repeat:${slotMeta.collection}`;

        return Object.freeze({
          ...(typeof slotMeta.as === 'string' &&
          isSafeTemplateSegment(slotMeta.as)
            ? { as: slotMeta.as }
            : {}),
          collection: slotMeta.collection,
          ...(typeof slotMeta.keyBy === 'string' &&
          isSafeTemplatePath(slotMeta.keyBy)
            ? { keyBy: slotMeta.keyBy }
            : {}),
          slotId,
        });
      }

      const rule = readElementProp(node, 'templateRule');

      if (isTemplateClauseRule(rule) && rule.repeat) {
        const nodeId = readElementProp(node, 'id');
        const slotId =
          rule.slotId ??
          (typeof nodeId === 'string' && nodeId.length > 0
            ? nodeId
            : `repeat:${rule.repeat}`);

        return Object.freeze({
          ...(rule.as ? { as: rule.as } : {}),
          collection: rule.repeat,
          ...(rule.keyBy ? { keyBy: rule.keyBy } : {}),
          slotId,
        });
      }

      if (readElementProp(node, 'type') === 'repeatBlock') {
        const collection =
          readElementProp(node, 'collection') ??
          readElementProp(node, 'repeat');

        if (typeof collection === 'string' && isSafeTemplatePath(collection)) {
          const asAlias = readElementProp(node, 'as');
          const keyBy = readElementProp(node, 'keyBy');
          const explicitSlotId =
            readElementProp(node, 'slotId') ?? readElementProp(node, 'id');
          const slotId =
            typeof explicitSlotId === 'string' && explicitSlotId.length > 0
              ? explicitSlotId
              : `repeat:${collection}`;

          return Object.freeze({
            ...(typeof asAlias === 'string' && isSafeTemplateSegment(asAlias)
              ? { as: asAlias }
              : {}),
            collection,
            ...(typeof keyBy === 'string' && isSafeTemplatePath(keyBy)
              ? { keyBy }
              : {}),
            slotId,
          });
        }
      }

      return null;
    },

    getVariableSlot: (node): TemplateVariableSlot | null => {
      const slotMeta = readElementProp(node, 'templateSlot');

      if (
        isPlainTemplateObject(slotMeta) &&
        slotMeta.kind === 'variable' &&
        typeof slotMeta.path === 'string' &&
        isSafeTemplatePath(slotMeta.path)
      ) {
        const nodeId = readElementProp(node, 'id');
        const slotId =
          typeof slotMeta.slotId === 'string' && slotMeta.slotId.length > 0
            ? slotMeta.slotId
            : typeof nodeId === 'string' && nodeId.length > 0
              ? nodeId
              : slotMeta.path;

        return Object.freeze({
          ...(typeof slotMeta.fallback === 'string'
            ? { fallback: slotMeta.fallback }
            : {}),
          ...(typeof slotMeta.format === 'string'
            ? { format: slotMeta.format }
            : {}),
          ...(typeof slotMeta.valueKind === 'string'
            ? { kind: slotMeta.valueKind as TemplateValueKind }
            : {}),
          path: slotMeta.path,
          ...(slotMeta.readOnly === true ? { readOnly: true } : {}),
          slotId,
        });
      }

      if (readElementProp(node, 'type') === 'variableRef') {
        const path =
          readElementProp(node, 'path') ??
          readElementProp(node, 'variable') ??
          readElementProp(node, 'name');

        if (typeof path === 'string' && isSafeTemplatePath(path)) {
          const explicitSlotId =
            readElementProp(node, 'slotId') ?? readElementProp(node, 'id');
          const slotId =
            typeof explicitSlotId === 'string' && explicitSlotId.length > 0
              ? explicitSlotId
              : path;
          const fallback = readElementProp(node, 'fallback');
          const format = readElementProp(node, 'format');
          const kind = readElementProp(node, 'kind');
          const readOnly = readElementProp(node, 'readOnly');

          return Object.freeze({
            ...(typeof fallback === 'string' ? { fallback } : {}),
            ...(typeof format === 'string' ? { format } : {}),
            ...(typeof kind === 'string'
              ? { kind: kind as TemplateValueKind }
              : {}),
            path,
            ...(readOnly === true ? { readOnly: true } : {}),
            slotId,
          });
        }
      }

      return null;
    },

    inlineTokens: true,
  }
);

/** Indexed conditional block entry including its sibling-chain head and variable dependencies. */
export type IndexedConditionalSlot = Readonly<{
  branch: 'else' | 'elseIf' | 'if';
  chainHeadIndex: number;
  chainHeadPath: Path;
  condition?: TemplateCondition;
  deps: readonly string[];
  nodeId?: string;
  orphan: boolean;
  parentPath: Path;
  path: Path;
  siblingIndex: number;
  slotId?: string;
}>;

/** Indexed variable element entry (`variableRef`). */
type IndexedVariableSlot = Readonly<{
  nodeId?: string;
  path: Path;
  slot: TemplateVariableSlot;
}>;

/** Indexed text block containing one or more inline `{{var}}` tokens. */
type IndexedInlineTokenBlock = Readonly<{
  nodeId?: string;
  path: Path;
  variablePaths: readonly string[];
}>;

/** Indexed repeat block entry. */
type IndexedRepeatSlot = Readonly<{
  nodeId?: string;
  path: Path;
  slot: TemplateRepeatSlot;
}>;

/** Indexed clause transclusion entry. */
type IndexedClauseSlot = Readonly<{
  nodeId?: string;
  path: Path;
  slot: TemplateClauseSlot;
}>;

/** Immutable document slot index computed incrementally by `#2` `defineIndex`. */
export type TemplateSlotIndexSnapshot = Readonly<{
  clauses: readonly IndexedClauseSlot[];
  conditionals: readonly IndexedConditionalSlot[];
  inlineTokenBlocks: readonly IndexedInlineTokenBlock[];
  repeats: readonly IndexedRepeatSlot[];
  topLevelTextHostCount: number;
  variables: readonly IndexedVariableSlot[];
}>;

/**
 * Shared sibling-chain conditional evaluator used identically by live projection,
 * `#4` `createTemplateLens`, and frozen `freezeTemplate` to guarantee parity.
 */
export const evaluateConditionalSiblings = (
  siblings: readonly unknown[],
  scope: Readonly<Record<string, unknown>>,
  adapter: TemplateSlotAdapter
): ReadonlyArray<
  Readonly<{
    active: boolean;
    orphan: boolean;
    slot: TemplateConditionalSlot;
  } | null>
> => {
  const results: Array<
    Readonly<{
      active: boolean;
      orphan: boolean;
      slot: TemplateConditionalSlot;
    } | null>
  > = new Array(siblings.length).fill(null);

  let chainActive = false;
  let chainMatched = false;

  for (let i = 0; i < siblings.length; i += 1) {
    const sibling = siblings[i];

    if (isTemplateTextLeaf(sibling) || !isPlainTemplateObject(sibling)) {
      chainActive = false;
      chainMatched = false;
      continue;
    }

    const cond = adapter.getConditionalSlot?.(sibling) ?? null;

    if (!cond) {
      chainActive = false;
      chainMatched = false;
      continue;
    }

    if (cond.branch === 'if') {
      const matched = cond.condition
        ? evaluateTemplateCondition(cond.condition, scope)
        : false;

      chainActive = true;
      chainMatched = matched;
      results[i] = Object.freeze({
        active: matched,
        orphan: false,
        slot: cond,
      });
    } else if (cond.branch === 'elseIf') {
      if (!chainActive) {
        results[i] = Object.freeze({ active: false, orphan: true, slot: cond });
        continue;
      }
      if (chainMatched) {
        results[i] = Object.freeze({
          active: false,
          orphan: false,
          slot: cond,
        });
      } else {
        const matched = cond.condition
          ? evaluateTemplateCondition(cond.condition, scope)
          : false;

        chainMatched = matched;
        results[i] = Object.freeze({
          active: matched,
          orphan: false,
          slot: cond,
        });
      }
    } else {
      if (!chainActive) {
        results[i] = Object.freeze({ active: false, orphan: true, slot: cond });
        continue;
      }
      const matched = !chainMatched;

      chainActive = false;
      chainMatched = false;
      results[i] = Object.freeze({
        active: matched,
        orphan: false,
        slot: cond,
      });
    }
  }

  return results;
};

/** Check whether a block subtree contains at least one text leaf. */
const hasTextLeaf = (node: unknown): boolean => {
  if (isTemplateTextLeaf(node)) return true;
  if (!isPlainTemplateObject(node) || !Array.isArray(node.children)) {
    return false;
  }
  for (const child of node.children) {
    if (hasTextLeaf(child)) return true;
  }

  return false;
};

/** Walk a root's children array once to build `TemplateSlotIndexSnapshot`. */
const scanTemplateSlots = (
  children: readonly unknown[],
  adapter: TemplateSlotAdapter
): TemplateSlotIndexSnapshot => {
  const variables: IndexedVariableSlot[] = [];
  const inlineTokenBlocks: IndexedInlineTokenBlock[] = [];
  const conditionals: IndexedConditionalSlot[] = [];
  const repeats: IndexedRepeatSlot[] = [];
  const clauses: IndexedClauseSlot[] = [];
  let topLevelTextHostCount = 0;

  for (const child of children) {
    if (hasTextLeaf(child)) topLevelTextHostCount += 1;
  }

  const visitSiblings = (
    siblings: readonly unknown[],
    parentPath: Path
  ): void => {
    let chainHeadIndex = -1;
    let chainOpen = false;
    let chainDeps: string[] = [];

    for (let i = 0; i < siblings.length; i += 1) {
      const sibling = siblings[i];

      if (isTemplateTextLeaf(sibling) || !isPlainTemplateObject(sibling)) {
        chainOpen = false;
        chainHeadIndex = -1;
        chainDeps = [];
        continue;
      }

      const path = [...parentPath, i];
      const nodeId =
        typeof sibling.id === 'string' && sibling.id.length > 0
          ? sibling.id
          : undefined;

      const cond = adapter.getConditionalSlot?.(sibling) ?? null;

      if (cond) {
        if (cond.branch === 'if') {
          chainOpen = true;
          chainHeadIndex = i;
          chainDeps = cond.condition
            ? [...collectConditionVariables(cond.condition)]
            : [];
          conditionals.push(
            Object.freeze({
              branch: 'if',
              chainHeadIndex: i,
              chainHeadPath: path,
              ...(cond.condition ? { condition: cond.condition } : {}),
              deps: Object.freeze([...chainDeps]),
              ...(nodeId ? { nodeId } : {}),
              orphan: false,
              parentPath,
              path,
              siblingIndex: i,
              ...(cond.slotId ? { slotId: cond.slotId } : {}),
            })
          );
        } else if (cond.branch === 'elseIf') {
          const ownDeps = cond.condition
            ? collectConditionVariables(cond.condition)
            : [];
          const mergedDeps = [...new Set([...chainDeps, ...ownDeps])];

          if (chainOpen) chainDeps = mergedDeps;
          conditionals.push(
            Object.freeze({
              branch: 'elseIf',
              chainHeadIndex: chainOpen ? chainHeadIndex : i,
              chainHeadPath: chainOpen ? [...parentPath, chainHeadIndex] : path,
              ...(cond.condition ? { condition: cond.condition } : {}),
              deps: Object.freeze(mergedDeps),
              ...(nodeId ? { nodeId } : {}),
              orphan: !chainOpen,
              parentPath,
              path,
              siblingIndex: i,
              ...(cond.slotId ? { slotId: cond.slotId } : {}),
            })
          );
        } else {
          conditionals.push(
            Object.freeze({
              branch: 'else',
              chainHeadIndex: chainOpen ? chainHeadIndex : i,
              chainHeadPath: chainOpen ? [...parentPath, chainHeadIndex] : path,
              deps: Object.freeze([...chainDeps]),
              ...(nodeId ? { nodeId } : {}),
              orphan: !chainOpen,
              parentPath,
              path,
              siblingIndex: i,
              ...(cond.slotId ? { slotId: cond.slotId } : {}),
            })
          );
          chainOpen = false;
          chainHeadIndex = -1;
          chainDeps = [];
        }
      } else {
        chainOpen = false;
        chainHeadIndex = -1;
        chainDeps = [];
      }

      const repeat = adapter.getRepeatSlot?.(sibling) ?? null;

      if (repeat) {
        repeats.push(
          Object.freeze({
            ...(nodeId ? { nodeId } : {}),
            path,
            slot: repeat,
          })
        );
      }

      const clause = adapter.getClauseSlot?.(sibling) ?? null;

      if (clause) {
        clauses.push(
          Object.freeze({
            ...(nodeId ? { nodeId } : {}),
            path,
            slot: clause,
          })
        );
      }

      const variable = adapter.getVariableSlot?.(sibling) ?? null;

      if (variable) {
        variables.push(
          Object.freeze({
            ...(nodeId ? { nodeId } : {}),
            path,
            slot: variable,
          })
        );
      }

      const childList = sibling.children;

      if (Array.isArray(childList)) {
        if (adapter.inlineTokens !== false) {
          const tokens = scanLocatedInlineTokens(childList);

          if (tokens.length > 0) {
            const varPaths = [
              ...new Set(tokens.filter((t) => t.valid).map((t) => t.path)),
            ];

            inlineTokenBlocks.push(
              Object.freeze({
                ...(nodeId ? { nodeId } : {}),
                path,
                variablePaths: Object.freeze(varPaths),
              })
            );
          }
        }
        visitSiblings(childList, path);
      }
    }
  };

  visitSiblings(children, []);

  return Object.freeze({
    clauses: Object.freeze(clauses),
    conditionals: Object.freeze(conditionals),
    inlineTokenBlocks: Object.freeze(inlineTokenBlocks),
    repeats: Object.freeze(repeats),
    topLevelTextHostCount,
    variables: Object.freeze(variables),
  });
};

/** Create an internal `#2` `defineIndex` indexing template slots incrementally over an editor's document tree. */
export const createTemplateSlotIndex = (
  adapter: TemplateSlotAdapter = DEFAULT_TEMPLATE_SLOT_ADAPTER,
  root: RootKey = 'main'
): EditorIndex<TemplateSlotIndexSnapshot> =>
  defineIndex<TemplateSlotIndexSnapshot>(`template.slots:${root}`, {
    compute: (ctx) => {
      const doc = ctx.value();
      const children: readonly unknown[] =
        root === 'main'
          ? doc.children
          : doc.roots && Object.hasOwn(doc.roots, root)
            ? (doc.roots[root] ?? [])
            : [];

      return scanTemplateSlots(children, adapter);
    },
  });
