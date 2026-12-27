import { isPlainRecord } from '../internal/engine-kit';
import {
  type TemplateFieldValue,
  type FlattenedFieldEntry,
  type TemplateCompileProblem,
  type TemplateNodeTypes,
  findUnbalancedBraces,
  TOKEN_RE,
  formatScalarForText,
  formatFieldForFlattenedText,
  foldFieldConditionForSurvivingTargets,
  coalesceAdjacentTextLeaves,
  type TemplateCompileInput,
  type TemplateCompileResult,
  resolveTypes,
  resolveLimits,
  createSafeScope,
  cloneJsonValue,
  remapFieldConditionRefs,
  fitsTemplateFieldValue,
  makeEmptyParagraph,
  isTextLeaf,
  collectFieldIdsInSubtree,
} from './fields';
import {
  BLOCKED_TEMPLATE_KEYS,
  readScopePath,
  evaluateTemplateCondition,
  type ResolvedTemplateLimits,
  type TemplateMissingPolicy,
  isSafeTemplatePath,
  type TemplateDocumentInput,
  type TemplateClauseRule,
  isTemplateClauseRule,
} from './template-core';

type PendingFlattenEntry = Readonly<{
  field: Record<string, unknown>;
  path: ReadonlyArray<number | string>;
  value: TemplateFieldValue;
}>;

type TemplateCompileState = {
  flattenedFields: number;
  flattenedValues: Map<string, FlattenedFieldEntry>;
  limits: ResolvedTemplateLimits;
  maxTotalTextLength: number;
  missingPolicy: TemplateMissingPolicy;
  outputNodes: number;
  pendingFlatten: Map<string, PendingFlattenEntry>;
  prefilledFields: number;
  prefillValues: Record<string, TemplateFieldValue>;
  problems: TemplateCompileProblem[];
  substitutedTokens: number;
  totalOutputTextChars: number;
  types: TemplateNodeTypes;
};

function chargeCompiledTextChars(
  state: TemplateCompileState,
  chars: number,
  path: ReadonlyArray<number | string>
): boolean {
  state.totalOutputTextChars += chars;
  if (state.totalOutputTextChars > state.maxTotalTextLength) {
    state.problems.push({
      code: 'limit-exceeded',
      detail: `Total compiled text exceeded ${state.maxTotalTextLength} characters.`,
      path,
    });
    return false;
  }
  return true;
}

function countCompiledNode(
  state: TemplateCompileState,
  path: ReadonlyArray<number | string>
): boolean {
  state.outputNodes += 1;
  if (state.outputNodes > state.limits.maxOutputNodes) {
    state.problems.push({
      code: 'limit-exceeded',
      detail: `Compiled output exceeded ${state.limits.maxOutputNodes} nodes.`,
      path,
    });
    return false;
  }
  return true;
}

function substituteTemplateText(
  state: TemplateCompileState,
  text: string,
  scope: Readonly<Record<string, unknown>>,
  path: ReadonlyArray<number | string>
): string {
  if (findUnbalancedBraces(text)) {
    state.problems.push({
      code: 'invalid-token',
      detail: 'Unclosed or malformed {{variable}} token in text.',
      path,
    });
    return text;
  }

  TOKEN_RE.lastIndex = 0;
  const chunks: string[] = [];
  let totalLen = 0;
  let lastIndex = 0;
  let exceeded = false;
  let match = TOKEN_RE.exec(text);

  while (match !== null) {
    const prefix = text.slice(lastIndex, match.index);
    if (prefix.length > 0) {
      totalLen += prefix.length;
      if (totalLen > state.limits.maxTextLength) {
        exceeded = true;
        break;
      }
      chunks.push(prefix);
    }

    const fullMatch = match[0];
    const rawPath = match[1] ?? '';
    const trimmed = rawPath.trim();
    let replacement = '';

    if (!isSafeTemplatePath(trimmed)) {
      const invalidToken: string = trimmed;
      state.problems.push({
        code: 'invalid-token',
        detail: `Invalid template token "${invalidToken}".`,
        path,
      });
      replacement = fullMatch;
    } else {
      const resolved = readScopePath(scope, trimmed);
      if (
        !resolved.found ||
        resolved.value === undefined ||
        resolved.value === null
      ) {
        if (state.missingPolicy === 'error') {
          state.problems.push({
            code: 'missing-variable',
            detail: `Missing template variable "${trimmed}".`,
            path,
          });
          replacement = '';
        } else if (state.missingPolicy === 'keep') {
          replacement = fullMatch;
        } else {
          state.substitutedTokens += 1;
          replacement = '';
        }
      } else {
        state.substitutedTokens += 1;
        const remaining = Math.max(0, state.limits.maxTextLength - totalLen);
        replacement = formatScalarForText(resolved.value, remaining, () => {
          exceeded = true;
        });
        if (exceeded) break;
      }
    }

    totalLen += replacement.length;
    if (totalLen > state.limits.maxTextLength) {
      exceeded = true;
      break;
    }
    if (replacement.length > 0) chunks.push(replacement);
    lastIndex = match.index + fullMatch.length;
    match = TOKEN_RE.exec(text);
  }

  if (!exceeded && lastIndex < text.length) {
    const tail = text.slice(lastIndex);
    totalLen += tail.length;
    if (totalLen > state.limits.maxTextLength) {
      exceeded = true;
    } else {
      chunks.push(tail);
    }
  }

  if (exceeded) {
    state.problems.push({
      code: 'limit-exceeded',
      detail: `Substituted text length exceeded ${state.limits.maxTextLength} characters.`,
      path,
    });
    return chunks.join('').slice(0, state.limits.maxTextLength);
  }
  const joined = chunks.join('');
  if (!chargeCompiledTextChars(state, joined.length, path)) {
    return '';
  }
  return joined;
}

function inspectCompiledUniqueness(
  state: TemplateCompileState,
  compiledChildren: readonly unknown[],
  compiledRoots: Readonly<Record<string, readonly unknown[]>> | undefined
): Set<string> {
  const survivingFieldIds = new Set<string>();
  const seenNodeIds = new Set<string>();

  const inspectUnique = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isPlainRecord(node)) continue;
      const path = [...basePath, i];
      if (typeof node.id === 'string' && node.id.length > 0) {
        if (seenNodeIds.has(node.id)) {
          state.problems.push({
            code: 'duplicate-node-id',
            detail: `Duplicate element id "${node.id}" in compiled output.`,
            path,
          });
        } else {
          seenNodeIds.add(node.id);
        }
      }
      if (node.type === state.types.field && typeof node.fieldId === 'string') {
        if (survivingFieldIds.has(node.fieldId)) {
          state.problems.push({
            code: 'duplicate-field-id',
            detail: `Duplicate fieldId "${node.fieldId}" in compiled output.`,
            path,
          });
        } else {
          survivingFieldIds.add(node.fieldId);
        }
      }
      if (Array.isArray(node.children)) {
        inspectUnique(node.children, [...path, 'children']);
      }
    }
  };

  inspectUnique(compiledChildren, ['children']);
  if (compiledRoots) {
    for (const [rootKey, rootNodes] of Object.entries(compiledRoots)) {
      inspectUnique(rootNodes, ['roots', rootKey]);
    }
  }

  return survivingFieldIds;
}

function runConditionFoldPass(
  state: TemplateCompileState,
  survivingFieldIds: Set<string>,
  compiledChildren: readonly unknown[],
  compiledRoots: Readonly<Record<string, readonly unknown[]>> | undefined
): {
  finalChildren: unknown[];
  finalRoots: Record<string, unknown[]> | undefined;
} {
  let foldChangedAny = false;

  const flattenPending = (
    fieldId: string,
    pending: PendingFlattenEntry
  ): Record<string, unknown> => {
    let flatExceeded = false;
    const flatText = formatFieldForFlattenedText(
      pending.field,
      pending.value,
      state.limits.maxTextLength,
      () => {
        flatExceeded = true;
      }
    );
    if (flatExceeded || flatText.length > state.limits.maxTextLength) {
      state.problems.push({
        code: 'limit-exceeded',
        detail: `Flattened field text exceeded ${state.limits.maxTextLength} characters.`,
        path: pending.path,
      });
    } else {
      chargeCompiledTextChars(state, flatText.length, pending.path);
    }
    survivingFieldIds.delete(fieldId);
    delete state.prefillValues[fieldId];
    state.pendingFlatten.delete(fieldId);
    state.flattenedValues.set(fieldId, {
      kind:
        typeof pending.field.kind === 'string' ? pending.field.kind : undefined,
      value: pending.value,
    });
    state.flattenedFields += 1;
    state.prefilledFields = Math.max(0, state.prefilledFields - 1);
    foldChangedAny = true;
    return { text: flatText.slice(0, state.limits.maxTextLength) };
  };

  const foldConditionsOnce = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>
  ): unknown[] => {
    const mapped = nodes.flatMap((node, idx) => {
      if (!isPlainRecord(node)) return [node];
      const path = [...basePath, idx];
      if (node.type === state.types.field && typeof node.fieldId === 'string') {
        const pending = state.pendingFlatten.get(node.fieldId);
        if (node.condition !== undefined) {
          const folded = foldFieldConditionForSurvivingTargets(
            node.condition,
            survivingFieldIds,
            state.flattenedValues
          );
          if (folded.kind === 'always-false') {
            survivingFieldIds.delete(node.fieldId);
            delete state.prefillValues[node.fieldId];
            state.pendingFlatten.delete(node.fieldId);
            foldChangedAny = true;
            return [];
          }
          if (folded.kind === 'always-true') {
            if (pending) {
              return [flattenPending(node.fieldId, pending)];
            }
            const nextField = { ...node };
            delete nextField.condition;
            return [nextField];
          }
          const nextField = { ...node, condition: folded.condition };
          return [nextField];
        }
        if (pending) {
          return [flattenPending(node.fieldId, pending)];
        }
        return [node];
      }
      if (Array.isArray(node.children)) {
        const hadChildren = node.children.length > 0;
        const nextChildren = foldConditionsOnce(node.children, [
          ...path,
          'children',
        ]);
        if (hadChildren && nextChildren.length === 0) {
          return [{ ...node, children: [{ text: '' }] }];
        }
        return [{ ...node, children: nextChildren }];
      }
      return [node];
    });
    return coalesceAdjacentTextLeaves(
      mapped,
      state.limits.maxTextLength,
      () => {
        state.problems.push({
          code: 'limit-exceeded',
          detail: `Coalesced text leaf exceeded ${state.limits.maxTextLength} characters.`,
          path: basePath,
        });
      }
    );
  };

  let finalChildren: unknown[] = [...compiledChildren];
  const finalRoots: Record<string, unknown[]> | undefined = compiledRoots
    ? Object.fromEntries(
        Object.entries(compiledRoots).map(([rootKey, rootNodes]) => [
          rootKey,
          [...rootNodes],
        ])
      )
    : undefined;

  const maxFoldPasses = survivingFieldIds.size + state.pendingFlatten.size + 2;
  for (let pass = 0; pass <= maxFoldPasses; pass += 1) {
    foldChangedAny = false;
    finalChildren = foldConditionsOnce(finalChildren, ['children']);
    if (finalRoots) {
      for (const [rootKey, rootNodes] of Object.entries(finalRoots)) {
        finalRoots[rootKey] = foldConditionsOnce(rootNodes ?? [], [
          'roots',
          rootKey,
        ]);
      }
    }
    if (!foldChangedAny) break;
  }

  return { finalChildren, finalRoots };
}

/**
 * Compile a Plate template against input data at freeze time:
 * - Prunes false `if`/`elseIf`/`else` clauses completely and strips `templateRule`.
 * - Expands `repeat` table rows/blocks in isolated scopes with deterministic
 *   `${id}__r${index}`, `${fieldId}__r${index}`, and `${name}__r${index}` minting.
 * - Substitutes inline `{{var}}` tokens (coalescing identical-mark text leaves).
 * - Leaves `compiledBaseline` (`document`) unanswered for `applyFieldValues` and
 *   returns `prefillSubmission` for `prefillRole` (default `'app'`), unless
 *   `flattenPrefilled: true` is requested for display/export snapshots.
 * - Normalizes emptied tables/containers so `EditorStatic` / `assertDocument` accepts output.
 */
export function compileTemplate(
  template: TemplateDocumentInput,
  input: TemplateCompileInput
): TemplateCompileResult {
  const types = resolveTypes(input.types);
  const limits = resolveLimits(input.limits);
  const missingPolicy: TemplateMissingPolicy = input.missingPolicy ?? 'blank';
  const prefillRole = input.prefillRole ?? 'app';
  const flattenPrefilled = input.flattenPrefilled === true;
  const forbiddenTargets = new Set([
    types.summary,
    types.tableCell,
    types.tableHeaderCell,
  ]);

  const state: TemplateCompileState = {
    flattenedFields: 0,
    flattenedValues: new Map(),
    limits,
    maxTotalTextLength: Math.max(
      limits.maxTextLength,
      limits.maxTextLength * 20
    ),
    missingPolicy,
    outputNodes: 0,
    pendingFlatten: new Map(),
    prefilledFields: 0,
    prefillValues: Object.create(null) as Record<string, TemplateFieldValue>,
    problems: [],
    substitutedTokens: 0,
    totalOutputTextChars: 0,
    types,
  };

  const seenRoleAuthoredName = new Map<
    string,
    Readonly<{ fromRepeat: boolean; repeatBlockKey: string }>
  >();
  const seenRoleFinalName = new Map<
    string,
    Readonly<{
      fromRepeat: boolean;
      repeatBlockKey: string;
      signature: string;
    }>
  >();
  let prunedBranches = 0;
  let expandedRows = 0;

  const rootScope = createSafeScope(input.data);

  const compileElement = (
    node: Record<string, unknown>,
    scope: Readonly<Record<string, unknown>>,
    suffix: string,
    intraRowRenames: ReadonlyMap<string, string>,
    path: ReadonlyArray<number | string>,
    depth: number,
    repeatBlockKey = ''
  ): Record<string, unknown> | null => {
    if (depth > limits.maxDepth) {
      state.problems.push({
        code: 'limit-exceeded',
        detail: `Template compilation depth exceeded ${limits.maxDepth}.`,
        path,
      });
      return null;
    }
    if (!countCompiledNode(state, path)) return null;

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node)) {
      if (
        BLOCKED_TEMPLATE_KEYS.has(key) ||
        key === 'templateRule' ||
        key === 'children'
      ) {
        continue;
      }
      out[key] = cloneJsonValue(node[key], limits.maxDepth, depth + 1, () => {
        state.problems.push({
          code: 'limit-exceeded',
          detail: `Property value depth exceeded ${limits.maxDepth}.`,
          path: [...path, key],
        });
      });
    }

    if (suffix && typeof out.id === 'string' && out.id.length > 0) {
      out.id = `${out.id}${suffix}`;
    }

    if (out.type === types.field && typeof out.fieldId === 'string') {
      const authoredFieldId = out.fieldId;
      const authoredName = typeof out.name === 'string' ? out.name : undefined;
      const finalFieldId = suffix
        ? `${authoredFieldId}${suffix}`
        : authoredFieldId;
      const finalName =
        suffix && authoredName ? `${authoredName}${suffix}` : authoredName;
      const fromRepeat = suffix.length > 0;
      out.fieldId = finalFieldId;
      if (finalName !== undefined) {
        out.name = finalName;
      }
      if (out.condition !== undefined && intraRowRenames.size > 0) {
        out.condition = remapFieldConditionRefs(out.condition, intraRowRenames);
      }

      if (typeof out.role === 'string' && authoredName) {
        const authoredKey = `${out.role}\u0000${authoredName}`;
        const prevAuthored = seenRoleAuthoredName.get(authoredKey);
        if (prevAuthored) {
          if (
            prevAuthored.fromRepeat !== fromRepeat ||
            (fromRepeat && prevAuthored.repeatBlockKey !== repeatBlockKey)
          ) {
            state.problems.push({
              code: 'duplicate-field-id',
              detail: `Repeat field name "${authoredName}" for role "${out.role}" collides with another field.`,
              path,
            });
          }
        } else {
          seenRoleAuthoredName.set(authoredKey, {
            fromRepeat,
            repeatBlockKey,
          });
        }

        if (finalName) {
          const finalKey = `${out.role}\u0000${finalName}`;
          const signature = JSON.stringify({
            condition: out.condition ?? null,
            kind: out.kind ?? null,
            max: out.max ?? null,
            min: out.min ?? null,
            options: out.options ?? null,
          });
          const prevFinal = seenRoleFinalName.get(finalKey);
          if (prevFinal) {
            const sameRepeatGroup =
              prevFinal.fromRepeat &&
              fromRepeat &&
              prevFinal.repeatBlockKey === repeatBlockKey &&
              prevFinal.signature === signature;
            if ((prevFinal.fromRepeat || fromRepeat) && !sameRepeatGroup) {
              state.problems.push({
                code: 'duplicate-field-id',
                detail: `Generated repeat field name "${finalName}" for role "${out.role}" collides with another field.`,
                path,
              });
            }
          } else {
            seenRoleFinalName.set(finalKey, {
              fromRepeat,
              repeatBlockKey,
              signature,
            });
          }
        }
      }

      if (out.role === prefillRole && authoredName) {
        const resolved = readScopePath(scope, authoredName);
        if (
          resolved.found &&
          resolved.value !== undefined &&
          resolved.value !== null &&
          fitsTemplateFieldValue(out, resolved.value)
        ) {
          const val = Array.isArray(resolved.value)
            ? [...resolved.value]
            : resolved.value;

          if (flattenPrefilled) {
            if (out.condition !== undefined) {
              // Defer flattening until condition folding determines applicability.
              state.pendingFlatten.set(finalFieldId, {
                field: { ...out },
                path,
                value: val,
              });
              state.prefillValues[finalFieldId] = val;
              state.prefilledFields += 1;
            } else {
              let flatExceeded = false;
              const flatText = formatFieldForFlattenedText(
                out,
                val,
                limits.maxTextLength,
                () => {
                  flatExceeded = true;
                }
              );
              if (flatExceeded || flatText.length > limits.maxTextLength) {
                state.problems.push({
                  code: 'limit-exceeded',
                  detail: `Flattened field text exceeded ${limits.maxTextLength} characters.`,
                  path,
                });
                return { text: flatText.slice(0, limits.maxTextLength) };
              }
              if (!chargeCompiledTextChars(state, flatText.length, path)) {
                return { text: '' };
              }
              state.flattenedValues.set(finalFieldId, {
                kind: typeof out.kind === 'string' ? out.kind : undefined,
                value: val,
              });
              state.flattenedFields += 1;
              return { text: flatText };
            }
          } else {
            state.prefillValues[finalFieldId] = val;
            state.prefilledFields += 1;
          }
        } else if (
          missingPolicy === 'error' &&
          out.required === true &&
          (!resolved.found ||
            resolved.value === undefined ||
            resolved.value === null)
        ) {
          state.problems.push({
            code: 'missing-variable',
            detail: `Missing required prefill variable "${authoredName}".`,
            path,
          });
        }
      }

      // Never leave field.value set in compiledBaseline so applyFieldValues stays valid.
      delete out.value;
    }

    if (Array.isArray(node.children)) {
      const compiledChildren = compileNodeList(
        node.children,
        scope,
        suffix,
        intraRowRenames,
        [...path, 'children'],
        depth + 1,
        repeatBlockKey
      );

      const nodeType = typeof out.type === 'string' ? out.type : '';
      if (nodeType === types.table) {
        const rows = compiledChildren.filter(
          (child) => isPlainRecord(child) && child.type === types.tableRow
        );
        if (rows.length === 0) {
          return null;
        }
        out.children = rows;
      } else if (nodeType === types.tableRow) {
        const cells = compiledChildren.filter(
          (child) =>
            isPlainRecord(child) &&
            (child.type === types.tableCell ||
              child.type === types.tableHeaderCell)
        );
        if (cells.length === 0) {
          return null;
        }
        out.children = cells;
      } else if (
        nodeType === types.tableCell ||
        nodeType === types.tableHeaderCell
      ) {
        out.children =
          compiledChildren.length > 0
            ? compiledChildren
            : [makeEmptyParagraph(types.paragraph)];
      } else if (nodeType === types.details) {
        const summaryChild = compiledChildren.find(
          (child) => isPlainRecord(child) && child.type === types.summary
        );
        const bodyChildren = compiledChildren.filter(
          (child) => !(isPlainRecord(child) && child.type === types.summary)
        );
        if (!summaryChild) {
          return null;
        }
        out.children =
          bodyChildren.length > 0
            ? [summaryChild, ...bodyChildren]
            : [summaryChild, makeEmptyParagraph(types.paragraph)];
      } else if (compiledChildren.length === 0) {
        if (out.type === types.field) {
          out.children = [{ text: '' }];
        } else {
          return null;
        }
      } else {
        out.children = compiledChildren;
      }
    }

    return out;
  };

  const compileNodeList = (
    nodes: readonly unknown[],
    scope: Readonly<Record<string, unknown>>,
    suffix: string,
    intraRowRenames: ReadonlyMap<string, string>,
    basePath: ReadonlyArray<number | string>,
    depth: number,
    repeatBlockKey = ''
  ): unknown[] => {
    const coalesced = coalesceAdjacentTextLeaves(nodes);
    const result: unknown[] = [];
    let prevBranchMatched: boolean | null = null;

    for (let i = 0; i < coalesced.length; i += 1) {
      const node = coalesced[i];
      const path = [...basePath, i];

      if (isTextLeaf(node)) {
        prevBranchMatched = null;
        if (!countCompiledNode(state, path)) break;
        const nextLeaf: Record<string, unknown> = {};
        for (const key of Object.keys(node)) {
          if (!BLOCKED_TEMPLATE_KEYS.has(key)) {
            nextLeaf[key] =
              key === 'text'
                ? substituteTemplateText(state, node.text, scope, path)
                : cloneJsonValue(node[key], limits.maxDepth, depth + 1, () => {
                    state.problems.push({
                      code: 'limit-exceeded',
                      detail: `Text leaf property depth exceeded ${limits.maxDepth}.`,
                      path: [...path, key],
                    });
                  });
          }
        }
        result.push(nextLeaf);
        continue;
      }

      if (!isPlainRecord(node)) {
        prevBranchMatched = null;
        continue;
      }

      const hasRawRule =
        Object.hasOwn(node, 'templateRule') && node.templateRule !== undefined;
      let rule: TemplateClauseRule | null = null;

      if (hasRawRule) {
        const nodeType = typeof node.type === 'string' ? node.type : '';
        if (forbiddenTargets.has(nodeType)) {
          state.problems.push({
            code: 'forbidden-rule-target',
            detail: `templateRule is not allowed on "${nodeType}" elements.`,
            path,
          });
          prevBranchMatched = null;
          continue;
        }
        if (!isTemplateClauseRule(node.templateRule, limits)) {
          state.problems.push({
            code: 'invalid-rule',
            detail: 'Malformed templateRule payload.',
            path,
          });
          prevBranchMatched = null;
          continue;
        }
        rule = node.templateRule;
      }

      // Evaluate conditional if / elseIf / else chain before repeat expansion.
      if (rule?.if) {
        const matched = evaluateTemplateCondition(rule.if, scope);
        prevBranchMatched = matched;
        if (!matched) {
          prunedBranches += 1;
          continue;
        }
      } else if (rule?.elseIf) {
        if (prevBranchMatched === null) {
          state.problems.push({
            code: 'orphan-branch',
            detail:
              'elseIf branch must immediately follow an if or elseIf sibling.',
            path,
          });
          continue;
        }
        if (prevBranchMatched) {
          prunedBranches += 1;
          continue;
        }
        const matched = evaluateTemplateCondition(rule.elseIf, scope);
        prevBranchMatched = matched;
        if (!matched) {
          prunedBranches += 1;
          continue;
        }
      } else if (rule?.else) {
        if (prevBranchMatched === null) {
          state.problems.push({
            code: 'orphan-branch',
            detail:
              'else branch must immediately follow an if or elseIf sibling.',
            path,
          });
          continue;
        }
        if (prevBranchMatched) {
          prevBranchMatched = null;
          prunedBranches += 1;
          continue;
        }
        prevBranchMatched = null;
      } else {
        prevBranchMatched = null;
      }

      // Evaluate repeat only after any conditional branch on the node matched.
      if (rule?.repeat) {
        const resolved = readScopePath(scope, rule.repeat);
        let items: readonly unknown[];
        if (
          !resolved.found ||
          resolved.value === undefined ||
          resolved.value === null
        ) {
          if (missingPolicy === 'error') {
            state.problems.push({
              code: 'missing-variable',
              detail: `Missing repeat array "${rule.repeat}".`,
              path,
            });
            continue;
          }
          items = [];
        } else if (!Array.isArray(resolved.value)) {
          state.problems.push({
            code: 'invalid-repeat-data',
            detail: `Repeat key "${rule.repeat}" must be an array.`,
            path,
          });
          continue;
        } else {
          items = resolved.value;
        }

        if (items.length > limits.maxRepeatItems) {
          state.problems.push({
            code: 'limit-exceeded',
            detail: `Repeat "${rule.repeat}" item count (${items.length}) exceeded ${limits.maxRepeatItems}.`,
            path,
          });
          continue;
        }

        const alias = rule.as ?? 'item';
        const subtreeFieldIds = new Set<string>();
        collectFieldIdsInSubtree(
          node,
          types.field,
          subtreeFieldIds,
          limits.maxDepth,
          depth
        );

        const nextRepeatBlockKey = `${repeatBlockKey ? `${repeatBlockKey}/` : ''}${path.join('.')}`;
        for (let rowIndex = 0; rowIndex < items.length; rowIndex += 1) {
          const itemValue = items[rowIndex];
          const rowSuffix = `${suffix}__r${rowIndex}`;
          const rowScope = createSafeScope(
            isPlainRecord(itemValue) ? itemValue : null,
            scope
          );
          rowScope[alias] = itemValue;

          const rowRenames = new Map<string, string>(intraRowRenames);
          for (const fid of subtreeFieldIds) {
            rowRenames.set(fid, `${fid}${rowSuffix}`);
          }

          const compiledRow = compileElement(
            node,
            rowScope,
            rowSuffix,
            rowRenames,
            [...path, `r${rowIndex}`],
            depth,
            nextRepeatBlockKey
          );
          if (compiledRow) {
            result.push(compiledRow);
            expandedRows += 1;
          }
        }
        continue;
      }

      const compiled = compileElement(
        node,
        scope,
        suffix,
        intraRowRenames,
        path,
        depth,
        repeatBlockKey
      );
      if (compiled) {
        result.push(compiled);
      }
    }

    const coalescedResult = coalesceAdjacentTextLeaves(result);
    for (const item of coalescedResult) {
      if (
        isPlainRecord(item) &&
        typeof item.text === 'string' &&
        item.text.length > limits.maxTextLength
      ) {
        state.problems.push({
          code: 'limit-exceeded',
          detail: `Coalesced text leaf exceeded ${limits.maxTextLength} characters.`,
          path: basePath,
        });
        item.text = item.text.slice(0, limits.maxTextLength);
      }
    }
    return coalescedResult;
  };

  if (!isPlainRecord(template) || !Array.isArray(template.children)) {
    return {
      ok: false,
      problems: [
        {
          code: 'invalid-rule',
          detail: 'Template document must have a children array.',
        },
      ],
    };
  }

  const compiledChildrenRaw = compileNodeList(
    template.children,
    rootScope,
    '',
    new Map(),
    ['children'],
    0
  );
  const compiledChildren =
    compiledChildrenRaw.length > 0
      ? compiledChildrenRaw
      : countCompiledNode(state, ['children', 0])
        ? [makeEmptyParagraph(types.paragraph)]
        : [];

  let compiledRoots: Record<string, readonly unknown[]> | undefined;
  if (isPlainRecord(template.roots)) {
    compiledRoots = {};
    for (const [rootKey, rootNodes] of Object.entries(template.roots)) {
      if (BLOCKED_TEMPLATE_KEYS.has(rootKey)) continue;
      if (!Array.isArray(rootNodes)) continue;
      const compiledRoot = compileNodeList(
        rootNodes,
        rootScope,
        '',
        new Map(),
        ['roots', rootKey],
        0
      );
      compiledRoots[rootKey] =
        compiledRoot.length > 0
          ? compiledRoot
          : countCompiledNode(state, ['roots', rootKey, 0])
            ? [makeEmptyParagraph(types.paragraph)]
            : [];
    }
  }

  const survivingFieldIds = inspectCompiledUniqueness(
    state,
    compiledChildren,
    compiledRoots
  );
  const { finalChildren, finalRoots } = runConditionFoldPass(
    state,
    survivingFieldIds,
    compiledChildren,
    compiledRoots
  );

  const [firstProblem, ...restProblems] = state.problems;
  if (firstProblem) {
    return {
      ok: false,
      problems: [firstProblem, ...restProblems],
    };
  }

  const cloneBudgetExceeded = (section: string) => () => {
    state.problems.push({
      code: 'limit-exceeded',
      detail: `Template ${section} nesting depth exceeded ${limits.maxDepth * 2}.`,
      path: [section],
    });
  };
  const clonedMeta =
    template.meta !== undefined
      ? (cloneJsonValue(
          template.meta,
          limits.maxDepth * 2,
          0,
          cloneBudgetExceeded('meta')
        ) as Readonly<Record<string, unknown>>)
      : undefined;
  const clonedRecords =
    template.records !== undefined
      ? (cloneJsonValue(
          template.records,
          limits.maxDepth * 2,
          0,
          cloneBudgetExceeded('records')
        ) as Readonly<Record<string, unknown>>)
      : undefined;

  const [metaFirstProblem, ...metaRestProblems] = state.problems;
  if (metaFirstProblem) {
    return {
      ok: false,
      problems: [metaFirstProblem, ...metaRestProblems],
    };
  }

  const document: TemplateDocumentInput = {
    children: finalChildren,
    ...(clonedMeta !== undefined ? { meta: clonedMeta } : {}),
    ...(clonedRecords !== undefined ? { records: clonedRecords } : {}),
    ...(finalRoots !== undefined ? { roots: finalRoots } : {}),
  };

  return {
    document,
    ok: true,
    prefillSubmission: {
      role: prefillRole,
      values: state.prefillValues,
    },
    stats: {
      expandedRows,
      flattenedFields: state.flattenedFields,
      outputNodes: state.outputNodes,
      prefilledFields: state.prefilledFields,
      prunedBranches,
      substitutedTokens: state.substitutedTokens,
    },
  };
}
