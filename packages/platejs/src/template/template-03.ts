import {
  BLOCKED_KEYS,
  collectConditionVars,
  type FlattenedFieldEntry,
  isPlainObject,
  isSafeTemplatePath,
  isTemplateClauseRule,
  readScopePath,
  type ResolvedTemplateLimits,
  resolveLimits,
  resolveTypes,
  type TemplateCompileOptions,
  type TemplateCompileProblem,
  type TemplateCondition,
  type TemplateDocumentInput,
  type TemplateFieldSummary,
  type TemplateFieldValue,
  type TemplateMissingPolicy,
  type TemplateNodeTypes,
  type TemplateRepeatSummary,
  type TemplateSchemaSummary,
  TOKEN_RE,
} from './template-01';
import {
  coalesceAdjacentTextLeaves,
  extractFieldConditionRefs,
  extractTextTokens,
  findUnbalancedBraces,
  foldFieldConditionForSurvivingTargets,
  formatFieldForFlattenedText,
  formatScalarForText,
  isTextLeaf,
} from './template-02';

/**
 * Inspect a Plate template document without mounting an editor, returning its
 * fields, condition variables, `{{var}}` tokens, repeat schemas, roles, locked
 * block count, and structural problems.
 */
export function extractTemplateSchema(
  template: TemplateDocumentInput,
  options?: TemplateCompileOptions
): TemplateSchemaSummary {
  const types = resolveTypes(options?.types);
  const limits = resolveLimits(options?.limits);
  const forbiddenTargets = new Set([
    types.summary,
    types.tableCell,
    types.tableHeaderCell,
  ]);

  const fields: TemplateFieldSummary[] = [];
  const fieldScopeMap = new Map<
    string,
    { inConditional: boolean; repeatKey?: string }
  >();
  const conditionVars = new Set<string>();
  const tokenVars = new Set<string>();
  const roles = new Set<string>();
  const repeatMap = new Map<
    string,
    {
      aliases: Set<string>;
      as: string;
      bareVariables: Set<string>;
      fieldNames: Set<string>;
      itemVariables: Set<string>;
    }
  >();
  const problems: TemplateCompileProblem[] = [];
  const seenFieldIds = new Set<string>();
  const allFieldConditions: Array<{
    fieldId: string;
    inConditional: boolean;
    path: ReadonlyArray<number | string>;
    refs: readonly string[];
    repeatKey?: string;
  }> = [];
  let lockedBlockCount = 0;

  const walkChildren = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>,
    inConditional: boolean,
    repeatContext: { as: string; key: string } | null,
    depth: number
  ) => {
    if (depth > limits.maxDepth) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Template nesting depth exceeded ${limits.maxDepth}.`,
        path: basePath,
      });
      return;
    }

    const coalesced = coalesceAdjacentTextLeaves(nodes);
    let inBranchChain = false;

    for (let i = 0; i < coalesced.length; i += 1) {
      const node = coalesced[i];
      const path = [...basePath, i];

      if (isTextLeaf(node)) {
        inBranchChain = false;
        const foundTokens = extractTextTokens(node.text, path, problems);
        for (const token of foundTokens) {
          if (
            repeatContext &&
            (token === repeatContext.as ||
              token.startsWith(`${repeatContext.as}.`))
          ) {
            const subKey = token.slice(repeatContext.as.length + 1);
            if (subKey) {
              repeatMap.get(repeatContext.key)?.itemVariables.add(subKey);
            }
          } else {
            if (repeatContext) {
              repeatMap.get(repeatContext.key)?.bareVariables.add(token);
            }
            tokenVars.add(token);
          }
        }
        continue;
      }

      if (!isPlainObject(node)) {
        inBranchChain = false;
        continue;
      }

      if (node.locked === true) {
        lockedBlockCount += 1;
      }

      let nextInConditional = inConditional;
      let nextRepeatContext = repeatContext;
      const hasRawRule =
        Object.hasOwn(node, 'templateRule') && node.templateRule !== undefined;

      if (hasRawRule) {
        const nodeType = typeof node.type === 'string' ? node.type : '';
        if (forbiddenTargets.has(nodeType)) {
          problems.push({
            code: 'forbidden-rule-target',
            detail: `templateRule is not allowed on "${nodeType}" elements.`,
            path,
          });
        }
        if (!isTemplateClauseRule(node.templateRule, limits)) {
          problems.push({
            code: 'invalid-rule',
            detail: 'Malformed templateRule payload.',
            path,
          });
          inBranchChain = false;
        } else {
          const rule = node.templateRule;
          const recordCondVars = (expr: TemplateCondition) => {
            const found = new Set<string>();
            collectConditionVars(expr, found);
            for (const v of found) {
              if (
                repeatContext &&
                (v === repeatContext.as || v.startsWith(`${repeatContext.as}.`))
              ) {
                const subKey = v.slice(repeatContext.as.length + 1);
                if (subKey) {
                  repeatMap.get(repeatContext.key)?.itemVariables.add(subKey);
                }
              } else {
                if (repeatContext) {
                  repeatMap.get(repeatContext.key)?.bareVariables.add(v);
                }
                conditionVars.add(v);
              }
            }
          };

          if (rule.if) {
            inBranchChain = true;
            nextInConditional = true;
            recordCondVars(rule.if);
          } else if (rule.elseIf) {
            if (!inBranchChain) {
              problems.push({
                code: 'orphan-branch',
                detail:
                  'elseIf branch must immediately follow an if or elseIf sibling.',
                path,
              });
            }
            inBranchChain = true;
            nextInConditional = true;
            recordCondVars(rule.elseIf);
          } else if (rule.else) {
            if (!inBranchChain) {
              problems.push({
                code: 'orphan-branch',
                detail:
                  'else branch must immediately follow an if or elseIf sibling.',
                path,
              });
            }
            inBranchChain = false;
            nextInConditional = true;
          } else {
            inBranchChain = false;
          }

          if (rule.repeat) {
            const alias = rule.as ?? 'item';
            let entry = repeatMap.get(rule.repeat);
            if (!entry) {
              entry = {
                aliases: new Set<string>([alias]),
                as: alias,
                bareVariables: new Set<string>(),
                fieldNames: new Set<string>(),
                itemVariables: new Set<string>(),
              };
              repeatMap.set(rule.repeat, entry);
            } else {
              entry.aliases.add(alias);
            }
            nextRepeatContext = { as: alias, key: rule.repeat };
          }
        }
      } else {
        inBranchChain = false;
      }

      if (node.type === types.field && typeof node.fieldId === 'string') {
        const { fieldId } = node;
        if (seenFieldIds.has(fieldId)) {
          problems.push({
            code: 'duplicate-field-id',
            detail: `Duplicate fieldId "${fieldId}".`,
            path,
          });
        } else {
          seenFieldIds.add(fieldId);
        }

        const role = typeof node.role === 'string' ? node.role : '';
        if (role) roles.add(role);

        const name = typeof node.name === 'string' ? node.name : undefined;
        if (name && nextRepeatContext) {
          repeatMap.get(nextRepeatContext.key)?.fieldNames.add(name);
        }

        const optionsList = Array.isArray(node.options)
          ? node.options
              .filter(
                (opt): opt is { label: string; value: string } =>
                  isPlainObject(opt) &&
                  typeof opt.label === 'string' &&
                  typeof opt.value === 'string'
              )
              .map((opt) => ({ label: opt.label, value: opt.value }))
          : undefined;

        fields.push({
          fieldId,
          inConditionalBranch: nextInConditional,
          ...(nextRepeatContext ? { inRepeatKey: nextRepeatContext.key } : {}),
          kind: typeof node.kind === 'string' ? node.kind : 'text',
          label: typeof node.label === 'string' ? node.label : fieldId,
          ...(name ? { name } : {}),
          ...(optionsList ? { options: optionsList } : {}),
          required: node.required === true,
          role,
        });

        fieldScopeMap.set(fieldId, {
          inConditional: nextInConditional,
          repeatKey: nextRepeatContext?.key,
        });

        const refs = extractFieldConditionRefs(node.condition);
        if (refs.length > 0) {
          allFieldConditions.push({
            fieldId,
            inConditional: nextInConditional,
            path,
            refs,
            repeatKey: nextRepeatContext?.key,
          });
        }
      }

      if (Array.isArray(node.children)) {
        walkChildren(
          node.children,
          [...path, 'children'],
          nextInConditional,
          nextRepeatContext,
          depth + 1
        );
      }
    }
  };

  if (Array.isArray(template?.children)) {
    walkChildren(template.children, ['children'], false, null, 0);
  }
  if (isPlainObject(template?.roots)) {
    for (const [rootKey, rootNodes] of Object.entries(template.roots)) {
      if (BLOCKED_KEYS.has(rootKey)) continue;
      if (Array.isArray(rootNodes)) {
        walkChildren(rootNodes, ['roots', rootKey], false, null, 0);
      }
    }
  }

  for (const cond of allFieldConditions) {
    for (const ref of cond.refs) {
      const targetScope = fieldScopeMap.get(ref);
      if (!targetScope) continue;
      if (
        (targetScope.inConditional && !cond.inConditional) ||
        (targetScope.repeatKey && targetScope.repeatKey !== cond.repeatKey)
      ) {
        problems.push({
          code: 'dangling-condition-ref',
          detail: `Field "${cond.fieldId}" condition targets "${ref}" inside a conditional or repeat block.`,
          path: cond.path,
        });
      }
    }
  }

  for (const field of fields) {
    if (field.inRepeatKey) {
      const candidate = `${field.fieldId}__r0`;
      if (seenFieldIds.has(candidate)) {
        problems.push({
          code: 'duplicate-field-id',
          detail: `Authored fieldId "${candidate}" collides with repeated field "${field.fieldId}".`,
        });
      }
    }
  }

  const prefillRole = options?.prefillRole ?? 'app';
  const allVariables = new Set<string>([...conditionVars, ...tokenVars]);
  for (const field of fields) {
    if (field.name && !field.inRepeatKey && field.role === prefillRole) {
      allVariables.add(field.name);
    }
  }

  const repeats: TemplateRepeatSummary[] = [...repeatMap.entries()].map(
    ([key, entry]) => ({
      ...(entry.aliases.size > 1 ? { aliases: [...entry.aliases].sort() } : {}),
      as: entry.as,
      ...(entry.bareVariables.size > 0
        ? { bareVariables: [...entry.bareVariables].sort() }
        : {}),
      fieldNames: [...entry.fieldNames].sort(),
      itemVariables: [...entry.itemVariables].sort(),
      key,
    })
  );

  return {
    conditionVariables: [...conditionVars].sort(),
    fields,
    lockedBlockCount,
    problems,
    repeats,
    roles: [...roles].sort(),
    tokenVariables: [...tokenVars].sort(),
    variables: [...allVariables].sort(),
  };
}

type PendingFlattenEntry = Readonly<{
  field: Record<string, unknown>;
  path: ReadonlyArray<number | string>;
  value: TemplateFieldValue;
}>;

export type TemplateCompileState = {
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

export function chargeCompiledTextChars(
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

export function countCompiledNode(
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

export function substituteTemplateText(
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

export function inspectCompiledUniqueness(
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
      if (!isPlainObject(node)) continue;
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

export function runConditionFoldPass(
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
      if (!isPlainObject(node)) return [node];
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
