import { isPlainRecord } from '../internal/engine-kit';
import {
  type TemplateCompileOptions,
  type TemplateSchemaSummary,
  resolveTypes,
  resolveLimits,
  type TemplateFieldSummary,
  type TemplateCompileProblem,
  coalesceAdjacentTextLeaves,
  isTextLeaf,
  extractTextTokens,
  collectConditionVars,
  extractFieldConditionRefs,
  type TemplateRepeatSummary,
} from './fields';
import {
  BLOCKED_TEMPLATE_KEYS,
  type TemplateDocumentInput,
  isTemplateClauseRule,
  type TemplateCondition,
} from './template-core';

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

      if (!isPlainRecord(node)) {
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
                  isPlainRecord(opt) &&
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
  if (isPlainRecord(template?.roots)) {
    for (const [rootKey, rootNodes] of Object.entries(template.roots)) {
      if (BLOCKED_TEMPLATE_KEYS.has(rootKey)) continue;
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
