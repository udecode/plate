import type { EditorJsonValue } from '../index';
import {
  buildVariableRecordPayload,
  TEMPLATE_REPEAT_INSTANCE_RECORD_SET,
  TEMPLATE_VARIABLE_RECORD_SET,
} from './records';
import {
  BLOCKED_TEMPLATE_KEYS,
  cloneTemplateJson,
  computeTemplateSubtreeDigest,
  createSafeScope,
  deriveTemplateNodeId,
  INLINE_TOKEN_RE,
  isPlainTemplateObject,
  isSafeTemplatePath,
  isTemplateTextLeaf,
  readScopePath,
  resolveTemplateLimits,
} from './scope';
import { DEFAULT_TEMPLATE_SLOT_ADAPTER } from './slots';
import type {
  InstantiateTemplateInput,
  InstantiateTemplateResult,
  TemplateDocumentInput,
  TemplateProblem,
  TemplateVariableFormula,
} from './types';

export const evaluateScopeWithFormulas = (
  baseData: Readonly<Record<string, unknown>>,
  formulas: readonly TemplateVariableFormula[] | undefined,
  problems: TemplateProblem[]
): Record<string, unknown> => {
  const scope = createSafeScope(baseData);

  if (!formulas || formulas.length === 0) return scope;

  const byPath = new Map(formulas.map((f) => [f.path, f]));
  const memo = new Map<string, unknown>();

  const evalPath = (path: string, visiting: Set<string>): unknown => {
    if (memo.has(path)) return memo.get(path);
    const formula = byPath.get(path);

    if (!formula) return readScopePath(scope, path).value;
    if (visiting.has(path)) {
      problems.push(
        Object.freeze({
          code: 'cycle',
          detail: `Circular formula dependency at "${path}".`,
        })
      );

      return undefined;
    }

    visiting.add(path);
    const val = formula.compute((dep) => evalPath(dep, visiting));

    visiting.delete(path);
    memo.set(path, val);
    scope[path] = val;

    return val;
  };

  for (const formula of formulas) {
    evalPath(formula.path, new Set());
  }

  return scope;
};

export const collectFieldIdsInSubtree = (
  node: unknown,
  out: Set<string>,
  maxDepth: number,
  depth = 0
): void => {
  if (depth > maxDepth || !isPlainTemplateObject(node)) return;
  if (typeof node.fieldId === 'string' && node.fieldId.length > 0) {
    out.add(node.fieldId);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectFieldIdsInSubtree(child, out, maxDepth, depth + 1);
    }
  }
};

export const remapConditionRefs = (
  cond: unknown,
  renames: ReadonlyMap<string, string>,
  depth = 0
): unknown => {
  if (depth > 16 || !isPlainTemplateObject(cond)) return cond;
  if (typeof cond.ref === 'string' && renames.has(cond.ref)) {
    return { ...cond, ref: renames.get(cond.ref) };
  }
  if (Array.isArray(cond.all)) {
    return {
      ...cond,
      all: cond.all.map((c) => remapConditionRefs(c, renames, depth + 1)),
    };
  }
  if (Array.isArray(cond.any)) {
    return {
      ...cond,
      any: cond.any.map((c) => remapConditionRefs(c, renames, depth + 1)),
    };
  }

  return cond;
};

export const substituteText = (
  text: string,
  scope: Readonly<Record<string, unknown>>,
  missingPolicy: 'blank' | 'error' | 'keep',
  formatValue: (value: unknown, format?: string) => string,
  path: ReadonlyArray<number | string>,
  problems: TemplateProblem[],
  counters: { substitutedTokens: number; totalChars: number },
  maxTextLength: number
): string => {
  if (!text.includes('{{')) {
    counters.totalChars += text.length;

    return text;
  }

  INLINE_TOKEN_RE.lastIndex = 0;

  const replaced = text.replace(INLINE_TOKEN_RE, (full, rawExpr: string) => {
    const expr = rawExpr.trim();

    if (!isSafeTemplatePath(expr)) {
      problems.push(
        Object.freeze({
          code: 'invalid-token',
          detail: `Invalid template token "${full}".`,
          path,
        })
      );

      return full;
    }

    const { found, value } = readScopePath(scope, expr);

    if (!found || value === undefined || value === null) {
      if (missingPolicy === 'error') {
        problems.push(
          Object.freeze({
            code: 'missing-variable',
            detail: `Missing template variable "${expr}".`,
            path,
          })
        );
      }

      return missingPolicy === 'keep' ? full : '';
    }

    counters.substitutedTokens += 1;

    return formatValue(value);
  });

  if (replaced.length > maxTextLength) {
    problems.push(
      Object.freeze({
        code: 'limit-exceeded',
        detail: `Substituted text length exceeded ${maxTextLength}.`,
        path,
      })
    );
  }
  counters.totalChars += replaced.length;

  return replaced;
};

/**
 * Instantiate a live, identity-preserving template document from `template` + `data`.
 *
 * - Seeds `#1` `template.variable` records from `data` (and derived formulas)
 * - Derives deterministic `idSeed`-based block/slot/field IDs (zero `Math.random` / `Date.now`)
 * - Preserves `variableRef`, `conditionalBlock`, `repeatBlock`, and `clauseRef` slots and
 *   retains inactive conditional branches in CRDT truth so live `#5`/`#42` projection can
 *   toggle branches without deleting comments or tracked changes
 * - Optionally materializes keyed `repeatBlock` rows with `#1` `template.repeatInstance` records
 */
export const instantiateTemplate = (
  template: TemplateDocumentInput,
  input: InstantiateTemplateInput
): InstantiateTemplateResult => {
  const adapter = input.adapter ?? DEFAULT_TEMPLATE_SLOT_ADAPTER;
  const limits = resolveTemplateLimits(input.limits);
  const problems: TemplateProblem[] = [];

  if (!template || !Array.isArray(template.children)) {
    const err: readonly [TemplateProblem] = Object.freeze([
      Object.freeze({
        code: 'invalid-rule' as const,
        detail: 'Template document must include a children array.',
      }),
    ]);

    return Object.freeze({ ok: false, problems: err });
  }

  if (typeof input.idSeed !== 'string' || input.idSeed.length === 0) {
    const err: readonly [TemplateProblem] = Object.freeze([
      Object.freeze({
        code: 'invalid-rule' as const,
        detail:
          'instantiateTemplate requires a non-empty deterministic idSeed.',
      }),
    ]);

    return Object.freeze({ ok: false, problems: err });
  }

  const scope = evaluateScopeWithFormulas(input.data, input.formulas, problems);
  const { idSeed } = input;
  const materializeRepeats = input.materializeRepeats === true;

  let totalNodes = 0;
  let materializedRepeatRows = 0;

  const repeatInstances: Record<string, Record<string, EditorJsonValue>> = {};

  const cloneWithSeededIds = (
    node: unknown,
    path: ReadonlyArray<number | string>,
    depth: number,
    idScopeSegments: ReadonlyArray<number | string>,
    stripRule = false
  ): unknown => {
    if (depth > limits.maxDepth) {
      problems.push(
        Object.freeze({
          code: 'limit-exceeded',
          detail: `Template depth exceeded ${limits.maxDepth}.`,
          path,
        })
      );

      return null;
    }

    if (isTemplateTextLeaf(node)) {
      return cloneTemplateJson(node, limits.maxDepth, depth);
    }

    if (!isPlainTemplateObject(node)) return node;

    totalNodes += 1;
    if (totalNodes > limits.maxOutputNodes) {
      problems.push(
        Object.freeze({
          code: 'limit-exceeded',
          detail: `Output node count exceeded ${limits.maxOutputNodes}.`,
          path,
        })
      );

      return null;
    }

    const out: Record<string, unknown> = {};

    for (const key of Object.keys(node)) {
      if (BLOCKED_TEMPLATE_KEYS.has(key) || key === 'children') continue;
      if (stripRule && key === 'templateRule') continue;
      if (key === 'id' && typeof node.id === 'string' && node.id.length > 0) {
        out.id = deriveTemplateNodeId(
          idSeed,
          ...idScopeSegments,
          'id',
          node.id
        );
        continue;
      }
      if (
        key === 'fieldId' &&
        typeof node.fieldId === 'string' &&
        node.fieldId.length > 0
      ) {
        out.fieldId = deriveTemplateNodeId(
          idSeed,
          ...idScopeSegments,
          'field',
          node.fieldId
        );
        continue;
      }
      out[key] = cloneTemplateJson(node[key], limits.maxDepth, depth + 1);
    }

    if (out.id === undefined && depth === 0) {
      out.id = deriveTemplateNodeId(
        idSeed,
        ...idScopeSegments,
        'path',
        path.join('.')
      );
    }

    if (Array.isArray(node.children)) {
      out.children = processList(
        node.children,
        path,
        depth + 1,
        idScopeSegments,
        stripRule
      );
    }

    return out;
  };

  const processList = (
    nodes: readonly unknown[],
    parentPath: ReadonlyArray<number | string>,
    depth: number,
    idScopeSegments: ReadonlyArray<number | string>,
    stripRule = false
  ): unknown[] => {
    const out: unknown[] = [];

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const nodePath = [...parentPath, i];
      const cloned = cloneWithSeededIds(
        node,
        nodePath,
        depth,
        idScopeSegments,
        stripRule
      );

      if (cloned !== null) out.push(cloned);

      if (
        materializeRepeats &&
        !stripRule &&
        isPlainTemplateObject(node) &&
        !('text' in node)
      ) {
        const repeat = adapter.getRepeatSlot?.(node) ?? null;

        if (repeat) {
          const collectionRes = readScopePath(scope, repeat.collection);

          if (collectionRes.found && Array.isArray(collectionRes.value)) {
            const bounded = collectionRes.value.slice(0, limits.maxRepeatItems);
            const seenKeys = new Set<string>();

            for (let idx = 0; idx < bounded.length; idx += 1) {
              const item = bounded[idx];
              let itemKey = String(idx);

              if (repeat.keyBy && isPlainTemplateObject(item)) {
                const kRes = readScopePath(item, repeat.keyBy);

                if (
                  kRes.found &&
                  (typeof kRes.value === 'string' ||
                    typeof kRes.value === 'number')
                ) {
                  itemKey = String(kRes.value);
                }
              }

              if (seenKeys.has(itemKey)) {
                problems.push(
                  Object.freeze({
                    code: 'duplicate-key',
                    detail: `Duplicate repeat itemKey "${itemKey}" in "${repeat.collection}".`,
                    path: nodePath,
                  })
                );
                continue;
              }
              seenKeys.add(itemKey);

              const rowScope = [
                ...idScopeSegments,
                'rep',
                repeat.slotId,
                itemKey,
              ];
              const rowNode = cloneWithSeededIds(
                node,
                [...nodePath, idx],
                depth,
                rowScope,
                true
              );

              if (isPlainTemplateObject(rowNode)) {
                const rowId =
                  typeof rowNode.id === 'string'
                    ? rowNode.id
                    : deriveTemplateNodeId(idSeed, ...rowScope, 'row');

                rowNode.id = rowId;
                repeatInstances[rowId] = {
                  initialDigest: computeTemplateSubtreeDigest(rowNode),
                  itemKey,
                  slotId: repeat.slotId,
                };
                out.push(rowNode);
                materializedRepeatRows += 1;
              }
            }
          }
        }
      }
    }

    return out;
  };

  const children = processList(template.children, [], 0, ['main']);
  let roots: Record<string, readonly unknown[]> | undefined;

  if (template.roots && isPlainTemplateObject(template.roots)) {
    roots = {};
    for (const rootKey of Object.keys(template.roots)) {
      if (
        BLOCKED_TEMPLATE_KEYS.has(rootKey) ||
        !Object.hasOwn(template.roots, rootKey)
      ) {
        continue;
      }
      const rootNodes = template.roots[rootKey];

      if (Array.isArray(rootNodes)) {
        roots[rootKey] = processList(rootNodes, [rootKey], 0, [
          'root',
          rootKey,
        ]);
      }
    }
  }

  if (problems.length > 0) {
    return Object.freeze({
      ok: false,
      problems: Object.freeze(
        problems as [TemplateProblem, ...TemplateProblem[]]
      ),
    });
  }

  const nextRecords: Record<string, unknown> = template.records
    ? (cloneTemplateJson(template.records, limits.maxDepth) as Record<
        string,
        unknown
      >)
    : {};

  const varRecords: Record<string, EditorJsonValue> = isPlainTemplateObject(
    nextRecords[TEMPLATE_VARIABLE_RECORD_SET.name]
  )
    ? {
        ...(nextRecords[TEMPLATE_VARIABLE_RECORD_SET.name] as Record<
          string,
          EditorJsonValue
        >),
      }
    : {};

  let seededVariables = 0;

  for (const key of Object.keys(scope)) {
    if (!isSafeTemplatePath(key)) continue;
    const val = cloneTemplateJson(scope[key], limits.maxDepth);

    if (val === undefined) continue;
    varRecords[key] = buildVariableRecordPayload(key, val as EditorJsonValue);
    seededVariables += 1;
  }

  nextRecords[TEMPLATE_VARIABLE_RECORD_SET.name] = varRecords;

  if (Object.keys(repeatInstances).length > 0) {
    nextRecords[TEMPLATE_REPEAT_INSTANCE_RECORD_SET.name] = repeatInstances;
  }

  const document: TemplateDocumentInput = Object.freeze({
    children: Object.freeze(children),
    ...(template.meta
      ? {
          meta: cloneTemplateJson(template.meta, limits.maxDepth) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    records: nextRecords,
    ...(roots ? { roots } : {}),
  });

  return Object.freeze({
    document,
    ok: true,
    stats: Object.freeze({
      materializedRepeatRows,
      seededVariables,
      totalNodes,
    }),
  });
};
