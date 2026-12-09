import {
  collectFieldIdsInSubtree,
  evaluateScopeWithFormulas,
  instantiateTemplate,
  remapConditionRefs,
  substituteText,
} from './instantiate';
import {
  BLOCKED_TEMPLATE_KEYS,
  buildCoalescedTextRuns,
  cloneTemplateJson,
  createSafeScope,
  deriveTemplateNodeId,
  formatTemplateValue,
  isPlainTemplateObject,
  isTemplateTextLeaf,
  readScopePath,
  resolveTemplateLimits,
} from './scope';
import {
  DEFAULT_TEMPLATE_SLOT_ADAPTER,
  evaluateConditionalSiblings,
} from './slots';
import type {
  FreezeTemplateInput,
  FreezeTemplateResult,
  TemplateDocumentInput,
  TemplateMailMergeBatchResult,
  TemplateMailMergeOptions,
  TemplateMailMergePacket,
  TemplateMailMergeRow,
  TemplateProblem,
} from './types';

/**
 * Compile a template into a deterministic frozen snapshot (for mail-merge packets,
 * static export, DOCX export, or signing baselines).
 *
 * - Evaluates conditions with the exact same sibling-chain solver as live projection & `#4` lens
 * - Prunes inactive conditional branches and strips authoring rules
 * - Expands `repeatBlock` collections deterministically using `idSeed` (or legacy `__r${index}` suffix)
 * - Substitutes `variableRef` elements and coalesced identical-mark `{{var}}` tokens
 * - Resolves linked `clauseRef` blocks via optional `clauseResolver`
 */
export const freezeTemplate = (
  template: TemplateDocumentInput,
  input: FreezeTemplateInput
): FreezeTemplateResult => {
  const adapter = input.adapter ?? DEFAULT_TEMPLATE_SLOT_ADAPTER;
  const limits = resolveTemplateLimits(input.limits);
  const missingPolicy = input.missingPolicy ?? 'blank';
  const formatValue = input.formatValue ?? formatTemplateValue;
  const idSeed = input.idSeed ?? 'freeze';
  const idStrategy = input.idStrategy ?? 'seeded';
  const { hooks } = input;
  const { clauseResolver } = input;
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

  const rootScope = evaluateScopeWithFormulas(
    input.data,
    input.formulas,
    problems
  );

  const counters = {
    expandedRows: 0,
    outputNodes: 0,
    prunedBranches: 0,
    resolvedClauses: 0,
    substitutedTokens: 0,
    totalChars: 0,
  };

  const mintId = (
    originalId: string,
    repeatCtx: Readonly<{
      index: number;
      itemKey: string;
      kind: 'field' | 'id';
      slotId: string;
    }> | null
  ): string => {
    if (!repeatCtx) return originalId;
    if (idStrategy === 'suffix') {
      return `${originalId}__r${repeatCtx.index}`;
    }

    return deriveTemplateNodeId(
      idSeed,
      repeatCtx.slotId,
      repeatCtx.itemKey,
      repeatCtx.kind,
      originalId
    );
  };

  const freezeElement = (
    node: Record<string, unknown>,
    scope: Readonly<Record<string, unknown>>,
    repeatCtx: Readonly<{
      index: number;
      itemKey: string;
      slotId: string;
    }> | null,
    intraRowRenames: ReadonlyMap<string, string>,
    path: ReadonlyArray<number | string>,
    depth: number
  ): Record<string, unknown> | null => {
    if (depth > limits.maxDepth) {
      problems.push(
        Object.freeze({
          code: 'limit-exceeded',
          detail: `Template freeze depth exceeded ${limits.maxDepth}.`,
          path,
        })
      );

      return null;
    }

    counters.outputNodes += 1;
    if (counters.outputNodes > limits.maxOutputNodes) {
      problems.push(
        Object.freeze({
          code: 'limit-exceeded',
          detail: `Frozen output node count exceeded ${limits.maxOutputNodes}.`,
          path,
        })
      );

      return null;
    }

    // Substitute inline `variableRef` slot to plain text leaf wrapper if configured,
    // or freeze its formatted text into children.
    const varSlot = adapter.getVariableSlot?.(node) ?? null;

    if (varSlot && node.type === 'variableRef') {
      const { found, value } = readScopePath(scope, varSlot.path);
      const text =
        found && value !== undefined && value !== null
          ? formatValue(value, varSlot.format)
          : missingPolicy === 'error'
            ? (() => {
                problems.push(
                  Object.freeze({
                    code: 'missing-variable',
                    detail: `Missing variable "${varSlot.path}".`,
                    path,
                  })
                );

                return '';
              })()
            : (varSlot.fallback ??
              (missingPolicy === 'keep' ? `{{${varSlot.path}}}` : ''));

      counters.substitutedTokens += 1;

      return { text };
    }

    const out: Record<string, unknown> = {};

    for (const key of Object.keys(node)) {
      if (
        BLOCKED_TEMPLATE_KEYS.has(key) ||
        key === 'templateRule' ||
        key === 'children'
      ) {
        continue;
      }
      out[key] = cloneTemplateJson(
        node[key],
        limits.maxDepth,
        depth + 1,
        () => {
          problems.push(
            Object.freeze({
              code: 'limit-exceeded',
              detail: `Property value depth exceeded ${limits.maxDepth}.`,
              path: [...path, key],
            })
          );
        }
      );
    }

    if (repeatCtx && typeof out.id === 'string' && out.id.length > 0) {
      out.id = mintId(out.id, { ...repeatCtx, kind: 'id' });
    }
    if (
      repeatCtx &&
      typeof out.fieldId === 'string' &&
      out.fieldId.length > 0
    ) {
      out.fieldId = mintId(out.fieldId, { ...repeatCtx, kind: 'field' });
    }
    if (out.condition !== undefined && intraRowRenames.size > 0) {
      out.condition = remapConditionRefs(out.condition, intraRowRenames);
    }

    if (Array.isArray(node.children)) {
      out.children = freezeChildren(
        node.children,
        scope,
        repeatCtx,
        intraRowRenames,
        path,
        depth + 1
      );
    }

    let finalNode: Record<string, unknown> | null = out;

    if (hooks?.onElement && finalNode) {
      finalNode = hooks.onElement(finalNode, {
        intraRowRenames,
        ...(repeatCtx
          ? {
              itemIndex: repeatCtx.index,
              itemKey: repeatCtx.itemKey,
              repeatSlotId: repeatCtx.slotId,
            }
          : {}),
        path,
        scope,
      });
    }

    if (hooks?.onFinalizeContainer && finalNode) {
      finalNode = hooks.onFinalizeContainer(finalNode);
    }

    return finalNode;
  };

  const freezeChildren = (
    children: readonly unknown[],
    scope: Readonly<Record<string, unknown>>,
    repeatCtx: Readonly<{
      index: number;
      itemKey: string;
      slotId: string;
    }> | null,
    intraRowRenames: ReadonlyMap<string, string>,
    parentPath: ReadonlyArray<number | string>,
    depth: number
  ): unknown[] => {
    const out: unknown[] = [];

    // Pre-coalesce identical-mark text leaves so split tokens resolve identically to live projection.
    const coalescedRuns = buildCoalescedTextRuns(children);
    const runByStartIndex = new Map(
      coalescedRuns.map((run) => [run.startChildIndex, run])
    );

    const condEvals = evaluateConditionalSiblings(children, scope, adapter);

    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const childPath = [...parentPath, i];

      if (isTemplateTextLeaf(child)) {
        const run = runByStartIndex.get(i);

        // Consumed by an earlier coalesced run
        if (!run) continue;
        const firstLeaf = cloneTemplateJson(
          child,
          limits.maxDepth,
          depth
        ) as Record<string, unknown>;
        const nextText =
          adapter.inlineTokens === false
            ? run.text
            : substituteText(
                run.text,
                scope,
                missingPolicy,
                formatValue,
                childPath,
                problems,
                counters,
                limits.maxTextLength
              );

        firstLeaf.text = nextText;
        out.push(firstLeaf);
        i = run.endChildIndex;
        continue;
      }

      if (!isPlainTemplateObject(child)) continue;

      if (
        child.templateRule !== undefined &&
        typeof child.type === 'string' &&
        hooks?.forbiddenRuleTargets?.has(child.type)
      ) {
        problems.push(
          Object.freeze({
            code: 'forbidden-rule-target',
            detail: `Element type "${String(child.type)}" cannot carry templateRule.`,
            path: childPath,
          })
        );
        continue;
      }

      const condEval = condEvals[i];

      if (condEval) {
        if (condEval.orphan) {
          problems.push(
            Object.freeze({
              code: 'orphan-branch',
              detail: `Orphan "${condEval.slot.branch}" branch without preceding "if" sibling.`,
              path: childPath,
            })
          );
          continue;
        }
        if (!condEval.active) {
          counters.prunedBranches += 1;
          continue;
        }
      }

      // Resolve linked clauseRef via optional clauseResolver
      const clauseSlot = adapter.getClauseSlot?.(child) ?? null;

      if (clauseSlot && child.type === 'clauseRef' && clauseResolver) {
        const entry = clauseResolver(clauseSlot.clauseId, clauseSlot.version);

        if (!entry) {
          problems.push(
            Object.freeze({
              code: 'clause-not-found',
              detail: `Clause "${clauseSlot.clauseId}" could not be resolved.`,
              path: childPath,
            })
          );
          continue;
        }
        counters.resolvedClauses += 1;
        const resolvedNodes = freezeChildren(
          entry.blocks,
          scope,
          {
            index: 0,
            itemKey: clauseSlot.slotId,
            slotId: `clause:${clauseSlot.clauseId}`,
          },
          new Map(),
          childPath,
          depth
        );

        for (const rn of resolvedNodes) out.push(rn);
        continue;
      }

      const repeatSlot = adapter.getRepeatSlot?.(child) ?? null;

      if (repeatSlot) {
        const colRes = readScopePath(scope, repeatSlot.collection);

        if (
          !colRes.found ||
          colRes.value === undefined ||
          colRes.value === null
        ) {
          if (missingPolicy === 'error') {
            problems.push(
              Object.freeze({
                code: 'missing-variable',
                detail: `Missing repeat collection "${repeatSlot.collection}".`,
                path: childPath,
              })
            );
          }
          continue;
        }
        if (!Array.isArray(colRes.value)) {
          problems.push(
            Object.freeze({
              code: 'invalid-repeat-data',
              detail: `Repeat collection "${repeatSlot.collection}" must be an array.`,
              path: childPath,
            })
          );
          continue;
        }
        if (colRes.value.length > limits.maxRepeatItems) {
          problems.push(
            Object.freeze({
              code: 'limit-exceeded',
              detail: `Repeat collection "${repeatSlot.collection}" exceeded maxRepeatItems (${limits.maxRepeatItems}).`,
              path: childPath,
            })
          );
          continue;
        }

        const templateFieldIds = new Set<string>();

        collectFieldIdsInSubtree(child, templateFieldIds, limits.maxDepth);

        for (let idx = 0; idx < colRes.value.length; idx += 1) {
          const item = colRes.value[idx];
          let itemKey = String(idx);

          if (repeatSlot.keyBy && isPlainTemplateObject(item)) {
            const kRes = readScopePath(item, repeatSlot.keyBy);

            if (
              kRes.found &&
              (typeof kRes.value === 'string' || typeof kRes.value === 'number')
            ) {
              itemKey = String(kRes.value);
            }
          }

          const rowScope: Record<string, unknown> = Object.create(null);

          Object.assign(rowScope, scope);
          if (repeatSlot.as) {
            rowScope[repeatSlot.as] = item;
          } else if (isPlainTemplateObject(item)) {
            Object.assign(rowScope, createSafeScope(item));
          }
          rowScope.$index = idx;

          const rowCtx = {
            index: idx,
            itemKey,
            slotId: repeatSlot.slotId,
          };
          const rowRenames = new Map<string, string>(intraRowRenames);

          for (const fid of templateFieldIds) {
            rowRenames.set(fid, mintId(fid, { ...rowCtx, kind: 'field' }));
          }

          const frozenRow = freezeElement(
            child,
            rowScope,
            rowCtx,
            rowRenames,
            [...childPath, idx],
            depth
          );

          if (frozenRow) {
            out.push(frozenRow);
            counters.expandedRows += 1;
          }
        }
        continue;
      }

      const frozen = freezeElement(
        child,
        scope,
        repeatCtx,
        intraRowRenames,
        childPath,
        depth
      );

      if (frozen) out.push(frozen);
    }

    return out;
  };

  const frozenChildren = freezeChildren(
    template.children,
    rootScope,
    null,
    new Map(),
    [],
    0
  );

  let frozenRoots: Record<string, readonly unknown[]> | undefined;

  if (template.roots && isPlainTemplateObject(template.roots)) {
    frozenRoots = {};
    for (const rootKey of Object.keys(template.roots)) {
      if (
        BLOCKED_TEMPLATE_KEYS.has(rootKey) ||
        !Object.hasOwn(template.roots, rootKey)
      ) {
        continue;
      }
      const rootNodes = template.roots[rootKey];

      if (Array.isArray(rootNodes)) {
        frozenRoots[rootKey] = freezeChildren(
          rootNodes,
          rootScope,
          null,
          new Map(),
          [rootKey],
          0
        );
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

  const document: TemplateDocumentInput = Object.freeze({
    children: Object.freeze(frozenChildren),
    ...(template.meta
      ? {
          meta: cloneTemplateJson(template.meta, limits.maxDepth) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    ...(template.records
      ? {
          records: cloneTemplateJson(
            template.records,
            limits.maxDepth
          ) as Readonly<Record<string, unknown>>,
        }
      : {}),
    ...(frozenRoots ? { roots: frozenRoots } : {}),
  });

  return Object.freeze({
    document,
    ok: true,
    stats: Object.freeze({
      expandedRows: counters.expandedRows,
      outputNodes: counters.outputNodes,
      prunedBranches: counters.prunedBranches,
      resolvedClauses: counters.resolvedClauses,
      substitutedTokens: counters.substitutedTokens,
    }),
  });
};

/**
 * Deterministic batch mail-merge over N recipients keyed by `recipientId`.
 * Rejects duplicate `recipientId`s and derives injective per-packet seeds via
 * length-prefixed `deriveTemplateNodeId(batchSeed, 'packet', row.recipientId)`.
 */
export const runTemplateMailMerge = (
  template: TemplateDocumentInput,
  rows: readonly TemplateMailMergeRow[],
  options: TemplateMailMergeOptions = {}
): TemplateMailMergeBatchResult => {
  const limits = resolveTemplateLimits(options.limits);
  const baseSeed = options.idSeed ?? 'merge';
  const mode = options.mode ?? 'frozen';
  const batchProblems: TemplateProblem[] = [];

  if (!Array.isArray(rows)) {
    return Object.freeze({
      failed: 0,
      ok: false,
      packets: Object.freeze([]),
      problems: Object.freeze([
        Object.freeze({
          code: 'invalid-rule',
          detail: 'Mail-merge rows must be an array.',
        }),
      ]),
      succeeded: 0,
    });
  }

  if (rows.length > limits.maxRows) {
    return Object.freeze({
      failed: rows.length,
      ok: false,
      packets: Object.freeze([]),
      problems: Object.freeze([
        Object.freeze({
          code: 'limit-exceeded',
          detail: `Mail-merge row count (${rows.length}) exceeded maxRows (${limits.maxRows}).`,
        }),
      ]),
      succeeded: 0,
    });
  }

  const seenRecipients = new Set<string>();
  const packets: TemplateMailMergePacket[] = [];
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];

    if (
      !row ||
      typeof row.recipientId !== 'string' ||
      row.recipientId.length === 0
    ) {
      failed += 1;
      const prob: TemplateProblem = Object.freeze({
        code: 'invalid-rule',
        detail: `Mail-merge row ${i} is missing a non-empty recipientId.`,
        path: [i],
      });

      packets.push(
        Object.freeze({
          ok: false,
          problems: Object.freeze([prob]),
          recipientId: '',
          ...(row?.recipientLabel
            ? { recipientLabel: row.recipientLabel }
            : {}),
          rowIndex: i,
          seed: '',
        })
      );
      continue;
    }

    if (seenRecipients.has(row.recipientId)) {
      failed += 1;
      const prob: TemplateProblem = Object.freeze({
        code: 'duplicate-key',
        detail: `Duplicate mail-merge recipientId "${row.recipientId}".`,
        path: [i],
      });

      batchProblems.push(prob);
      packets.push(
        Object.freeze({
          ok: false,
          problems: Object.freeze([prob]),
          recipientId: row.recipientId,
          ...(row.recipientLabel ? { recipientLabel: row.recipientLabel } : {}),
          rowIndex: i,
          seed: '',
        })
      );
      continue;
    }
    seenRecipients.add(row.recipientId);

    const packetSeed = deriveTemplateNodeId(
      baseSeed,
      'packet',
      row.recipientId
    );
    const clonedData = (cloneTemplateJson(row.data, limits.maxDepth) ??
      {}) as Readonly<Record<string, unknown>>;

    const res =
      mode === 'live'
        ? instantiateTemplate(template, {
            ...(options.adapter ? { adapter: options.adapter } : {}),
            data: clonedData,
            ...(options.formulas ? { formulas: options.formulas } : {}),
            idSeed: packetSeed,
            limits,
          })
        : freezeTemplate(template, {
            ...(options.adapter ? { adapter: options.adapter } : {}),
            ...(options.clauseResolver
              ? { clauseResolver: options.clauseResolver }
              : {}),
            data: clonedData,
            ...(options.formatValue
              ? { formatValue: options.formatValue }
              : {}),
            ...(options.formulas ? { formulas: options.formulas } : {}),
            ...(options.hooks ? { hooks: options.hooks } : {}),
            idSeed: packetSeed,
            ...(options.idStrategy ? { idStrategy: options.idStrategy } : {}),
            limits,
            ...(options.missingPolicy
              ? { missingPolicy: options.missingPolicy }
              : {}),
          });

    if (res.ok) {
      succeeded += 1;
      packets.push(
        Object.freeze({
          document: res.document,
          ok: true,
          recipientId: row.recipientId,
          ...(row.recipientLabel ? { recipientLabel: row.recipientLabel } : {}),
          rowIndex: i,
          seed: packetSeed,
        })
      );
    } else {
      failed += 1;
      packets.push(
        Object.freeze({
          ok: false,
          problems: res.problems,
          recipientId: row.recipientId,
          ...(row.recipientLabel ? { recipientLabel: row.recipientLabel } : {}),
          rowIndex: i,
          seed: packetSeed,
        })
      );
    }
  }

  return Object.freeze({
    failed,
    ok: failed === 0 && batchProblems.length === 0,
    packets: Object.freeze(packets),
    problems: Object.freeze(batchProblems),
    succeeded,
  });
};
