import {
  CalcBudgetExceededError,
  type CalcGraph,
  calcNodeKey,
  type CalcNodeRef,
  createCalcGraph,
} from '../calc';
import { readAuthoredView } from '../core/authored-runtime';
import { isProposeOnlyView } from '../core/view-scope';
import type { Editor, NodeKey, Path, RootKey, Value } from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import {
  buildVariableRecordPayload,
  hasTemplateRecordSet,
  readEditorTemplateVariables,
  TEMPLATE_VARIABLE_RECORD_SET,
} from './records';
import { executeTemplateRemerge } from './remerge';
import {
  createSafeScope,
  evaluateTemplateCondition,
  formatTemplateValue,
  isPlainTemplateObject,
  isSafeTemplatePath,
  readScopePath,
  resolveTemplateLimits,
} from './scope';
import {
  createTemplateSlotIndex,
  DEFAULT_TEMPLATE_SLOT_ADAPTER,
  type IndexedConditionalSlot,
  type TemplateSlotIndexSnapshot,
  templatePathKey,
} from './slots';
import type {
  TemplateConditionalProjection,
  TemplateController,
  TemplateControllerOptions,
  TemplateMissingPolicy,
  TemplateProblem,
  TemplateProjectionMode,
  TemplateRemergeOptions,
  TemplateRemergeResult,
  TemplateRepeatItemProjection,
  TemplateRepeatProjection,
  TemplateSnapshot,
  TemplateVariableProjection,
} from './types';

export const TEMPLATE_CONTROLLER_INTERNALS = new WeakMap<
  TemplateController,
  Readonly<{
    getAffectedNodeKeysSince: (
      prevVersion: number
    ) => readonly NodeKey[] | null;
    getSlotIndex: () => TemplateSlotIndexSnapshot;
    subscribeChanges: (
      listener: (changedNodeKeys: readonly NodeKey[] | null) => void
    ) => () => void;
  }>
>();

const varRef = (path: string): CalcNodeRef => ({
  id: `var:${path}`,
  kind: 'custom',
});

const condRef = (key: string): CalcNodeRef => ({
  id: `cond:${key}`,
  kind: 'custom',
});

const slotCalcRef = (key: string): CalcNodeRef => ({
  id: `slot:${key}`,
  kind: 'custom',
});

const repeatCalcRef = (slotId: string): CalcNodeRef => ({
  id: `rep:${slotId}`,
  kind: 'custom',
});

const isEqualValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    a === null ||
    typeof b !== 'object' ||
    b === null
  ) {
    return false;
  }
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

const flattenDataPaths = (
  obj: Readonly<Record<string, unknown>>,
  prefix: string,
  out: Map<string, unknown>,
  maxDepth: number,
  depth = 0
): void => {
  if (depth > maxDepth) return;
  for (const key of Object.keys(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    const val = obj[key];

    out.set(full, val);
    if (isPlainTemplateObject(val)) {
      flattenDataPaths(val, full, out, maxDepth, depth + 1);
    }
  }
};

const resolveNodeKey = (
  editor: Editor,
  root: RootKey,
  path: Path
): NodeKey | undefined => {
  if (root === MAIN_ROOT_KEY) {
    return editor.key(path) ?? undefined;
  }
  try {
    return editor.key({ offset: 0, path, root }) ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * Create a live reactive template controller bound to an `Editor`.
 *
 * Indexes document slots via `#2` `defineIndex` and evaluates variables, derived
 * formulas, conditional chains, and keyed `repeatBlock` scopes incrementally via
 * `#29` `CalcGraph` with Salsa early cutoff, zero CRDT mutations on mode toggles
 * or external data updates, and targeted node-key invalidation.
 */
export const createTemplateController = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editorInput: Editor<V, TPlugins>,
  options: TemplateControllerOptions = {}
): TemplateController => {
  const editor = editorInput as unknown as Editor;
  const adapter = options.adapter ?? DEFAULT_TEMPLATE_SLOT_ADAPTER;
  const root: RootKey = options.root ?? MAIN_ROOT_KEY;
  const limits = resolveTemplateLimits(options.limits);
  const dataPrecedence = options.dataPrecedence ?? 'records';
  const missingPolicy: TemplateMissingPolicy = options.missingPolicy ?? 'blank';
  const formatFn = options.formatValue ?? formatTemplateValue;
  const formulas = options.formulas ?? [];
  const formulaByPath = new Map(formulas.map((f) => [f.path, f]));

  const slotIndex = createTemplateSlotIndex(adapter, root);

  let mode: TemplateProjectionMode = options.mode ?? 'author';
  let externalData: Record<string, unknown> = createSafeScope(options.data);
  let destroyed = false;
  let version = 0;
  let evalCount = 0;
  const calcGraph: CalcGraph<unknown> = createCalcGraph<unknown>({
    cycle: {
      mode: 'error',
      onCycle: () => ({ __templateCycle: true }),
    },
    equals: isEqualValue,
    maxWork: options.maxCalcWork ?? 200_000,
  });

  const registeredVarKeys = new Set<string>();
  const registeredSlotKeys = new Set<string>();
  const registeredCondKeys = new Set<string>();
  const registeredRepeatKeys = new Set<string>();

  let lastSlotIndexSnapshot: TemplateSlotIndexSnapshot =
    editor.read.index(slotIndex);
  let lastSnapshot: TemplateSnapshot | null = null;
  let lastChangedNodeKeys: readonly NodeKey[] | null = null;

  const listeners = new Set<() => void>();
  const changeListeners = new Set<
    (changed: readonly NodeKey[] | null) => void
  >();

  const buildMergedDataMap = (): Readonly<{
    flat: Map<string, unknown>;
    scope: Record<string, unknown>;
  }> => {
    const recVars = readEditorTemplateVariables(editor);
    const merged: Record<string, unknown> = Object.create(null);

    if (dataPrecedence === 'records') {
      Object.assign(merged, externalData);
      Object.assign(merged, recVars);
    } else {
      Object.assign(merged, recVars);
      Object.assign(merged, externalData);
    }

    const flat = new Map<string, unknown>();

    flattenDataPaths(merged, '', flat, limits.maxDepth);

    return { flat, scope: merged };
  };

  const syncGraphAndSnapshot = (forceAllNotify: boolean): void => {
    const prevSnapshot = lastSnapshot;
    const prevSlotSnap = lastSlotIndexSnapshot;
    const slotSnap = editor.read.index(slotIndex);

    lastSlotIndexSnapshot = slotSnap;
    const slotsChanged = slotSnap !== prevSlotSnap;

    const { flat, scope: rawScope } = buildMergedDataMap();
    const diagnostics: TemplateProblem[] = [];

    const readCalcValue = (
      get: (ref: CalcNodeRef) => unknown,
      path: string
    ): unknown => {
      if (formulaByPath.has(path) || registeredVarKeys.has(path)) {
        return get(varRef(path));
      }
      const rootSeg = path.split('.')[0];

      if (
        rootSeg &&
        (formulaByPath.has(rootSeg) || registeredVarKeys.has(rootSeg))
      ) {
        const rootVal = get(varRef(rootSeg));

        if (rootSeg === path) return rootVal;
        const tempScope = Object.create(null) as Record<string, unknown>;

        tempScope[rootSeg] = rootVal;

        return readScopePath(tempScope, path).value;
      }

      return readScopePath(rawScope, path).value;
    };

    const nextVarKeys = new Set<string>();

    for (const [k] of flat) {
      if (isSafeTemplatePath(k)) nextVarKeys.add(k);
    }
    for (const f of formulas) {
      if (isSafeTemplatePath(f.path)) nextVarKeys.add(f.path);
    }
    for (const v of slotSnap.variables) nextVarKeys.add(v.slot.path);
    for (const b of slotSnap.inlineTokenBlocks) {
      for (const p of b.variablePaths) nextVarKeys.add(p);
    }
    for (const c of slotSnap.conditionals) {
      for (const d of c.deps) nextVarKeys.add(d);
    }
    for (const r of slotSnap.repeats) nextVarKeys.add(r.slot.collection);

    calcGraph.batch(() => {
      for (const oldKey of registeredVarKeys) {
        if (!nextVarKeys.has(oldKey)) {
          calcGraph.removeNode(varRef(oldKey));
          registeredVarKeys.delete(oldKey);
        }
      }

      for (const key of nextVarKeys) {
        const formula = formulaByPath.get(key);

        if (formula) {
          if (!registeredVarKeys.has(key) || slotsChanged) {
            const declaredDeps = (formula.deps ?? []).map((d) => varRef(d));

            calcGraph.setFormula(varRef(key), {
              compute: (ctx) => {
                evalCount += 1;

                return formula.compute((depPath) =>
                  readCalcValue(ctx.read, depPath)
                );
              },
              ...(declaredDeps.length > 0 ? { deps: declaredDeps } : {}),
            });
            registeredVarKeys.add(key);
          }
        } else {
          const val = flat.has(key)
            ? flat.get(key)
            : readScopePath(rawScope, key).value;

          calcGraph.setInput(varRef(key), val);
          registeredVarKeys.add(key);
        }
      }

      if (slotsChanged || !prevSnapshot) {
        for (const k of registeredSlotKeys) {
          calcGraph.removeNode(slotCalcRef(k));
        }
        registeredSlotKeys.clear();
        for (const k of registeredCondKeys) calcGraph.removeNode(condRef(k));
        registeredCondKeys.clear();
        for (const k of registeredRepeatKeys) {
          calcGraph.removeNode(repeatCalcRef(k));
        }
        registeredRepeatKeys.clear();

        for (const v of slotSnap.variables) {
          const key = templatePathKey(root, v.path);

          registeredSlotKeys.add(key);
          calcGraph.setFormula(slotCalcRef(key), {
            compute: (ctx) => {
              evalCount += 1;
              const raw = readCalcValue(ctx.read, v.slot.path);
              const isCycle =
                isPlainTemplateObject(raw) && raw.__templateCycle === true;
              const missing = !isCycle && (raw === undefined || raw === null);
              const formatted = isCycle
                ? '#CYCLE!'
                : missing
                  ? (v.slot.fallback ??
                    (missingPolicy === 'keep' ? `{{${v.slot.path}}}` : ''))
                  : formatFn(raw, v.slot.format);

              return Object.freeze({
                cycle: isCycle,
                formattedValue: formatted,
                missing,
                rawValue: isCycle ? undefined : raw,
              });
            },
            deps: [varRef(v.slot.path)],
          });
        }

        const chainsByHead = new Map<string, IndexedConditionalSlot[]>();

        for (const cond of slotSnap.conditionals) {
          const headKey = templatePathKey(root, cond.chainHeadPath);
          let list = chainsByHead.get(headKey);

          if (!list) {
            list = [];
            chainsByHead.set(headKey, list);
          }
          list.push(cond);
        }

        for (const [headKey, chain] of chainsByHead) {
          const depPaths = [...new Set(chain.flatMap((c) => c.deps))];

          registeredCondKeys.add(headKey);
          calcGraph.setFormula(condRef(headKey), {
            compute: (ctx) => {
              evalCount += 1;
              const chainScope: Record<string, unknown> = Object.create(null);

              for (const dep of depPaths) {
                chainScope[dep] = readCalcValue(ctx.read, dep);
              }
              const statuses: boolean[] = [];
              let matched = false;

              for (const item of chain) {
                if (item.orphan) {
                  statuses.push(false);
                  continue;
                }
                if (item.branch === 'if') {
                  const ok = item.condition
                    ? evaluateTemplateCondition(item.condition, chainScope)
                    : false;

                  matched = ok;
                  statuses.push(ok);
                } else if (item.branch === 'elseIf') {
                  if (matched) {
                    statuses.push(false);
                  } else {
                    const ok = item.condition
                      ? evaluateTemplateCondition(item.condition, chainScope)
                      : false;

                    matched = ok;
                    statuses.push(ok);
                  }
                } else {
                  statuses.push(!matched);
                  matched = true;
                }
              }

              return Object.freeze(statuses);
            },
            deps: depPaths.map((d) => varRef(d)),
          });
        }

        for (const rep of slotSnap.repeats) {
          registeredRepeatKeys.add(rep.slot.slotId);
          calcGraph.setFormula(repeatCalcRef(rep.slot.slotId), {
            compute: (ctx) => {
              evalCount += 1;
              const raw = readCalcValue(ctx.read, rep.slot.collection);

              if (!Array.isArray(raw)) {
                return Object.freeze({
                  invalid: raw !== undefined && raw !== null,
                  items: Object.freeze([]),
                });
              }

              const bounded = raw.slice(0, limits.maxRepeatItems);
              const items: TemplateRepeatItemProjection[] = [];

              for (let i = 0; i < bounded.length; i += 1) {
                const item = bounded[i];
                let itemKey = String(i);

                if (rep.slot.keyBy && isPlainTemplateObject(item)) {
                  const kRes = readScopePath(item, rep.slot.keyBy);

                  if (
                    kRes.found &&
                    (typeof kRes.value === 'string' ||
                      typeof kRes.value === 'number')
                  ) {
                    itemKey = String(kRes.value);
                  }
                }
                const itemScope = Object.create(null) as Record<
                  string,
                  unknown
                >;

                if (rep.slot.as) {
                  itemScope[rep.slot.as] = item;
                } else if (isPlainTemplateObject(item)) {
                  Object.assign(itemScope, createSafeScope(item));
                }
                itemScope.$index = i;
                items.push(
                  Object.freeze({
                    index: i,
                    itemKey,
                    scope: Object.freeze(itemScope),
                    value: item,
                  })
                );
              }

              return Object.freeze({
                invalid: false,
                items: Object.freeze(items),
              });
            },
            deps: [varRef(rep.slot.collection)],
          });
        }
      }
    });

    let flushChangedKeys: ReadonlySet<string> = new Set();

    try {
      const flushResult = calcGraph.flush();

      flushChangedKeys = new Set(flushResult.changed.map(calcNodeKey));
      for (const cycleRef of flushResult.cycles) {
        diagnostics.push(
          Object.freeze({
            code: 'cycle',
            detail: `Circular template dependency detected at "${calcNodeKey(cycleRef)}".`,
          })
        );
      }
    } catch (error) {
      if (error instanceof CalcBudgetExceededError) {
        diagnostics.push(
          Object.freeze({
            code: 'calc-budget-exceeded',
            detail: error.message,
          })
        );
      } else {
        throw error;
      }
    }

    const resolvedVariables: Record<string, unknown> = Object.create(null);

    for (const key of nextVarKeys) {
      try {
        const val = calcGraph.get(varRef(key));

        if (!(isPlainTemplateObject(val) && val.__templateCycle === true)) {
          resolvedVariables[key] = val;
        }
      } catch {
        // Budget error already recorded in diagnostics
      }
    }

    const variableSlotsByNodeKey = new Map<
      NodeKey,
      TemplateVariableProjection
    >();

    for (const v of slotSnap.variables) {
      const pathKey = templatePathKey(root, v.path);
      const nodeKey = resolveNodeKey(editor, root, v.path);

      if (!nodeKey) continue;
      let val = {
        cycle: false,
        formattedValue: '',
        missing: true,
        rawValue: undefined as unknown,
      };

      try {
        const computed = calcGraph.get(slotCalcRef(pathKey)) as
          | typeof val
          | undefined;

        if (computed) val = computed;
      } catch {
        // Budget error recorded
      }

      if (val.missing && missingPolicy === 'error') {
        diagnostics.push(
          Object.freeze({
            code: 'missing-variable',
            detail: `Missing template variable "${v.slot.path}".`,
            path: v.path,
          })
        );
      }

      variableSlotsByNodeKey.set(
        nodeKey,
        Object.freeze({
          cycle: val.cycle,
          deps: Object.freeze([v.slot.path]),
          formattedValue: val.formattedValue,
          missing: val.missing,
          ...(v.nodeId ? { nodeId: v.nodeId } : {}),
          nodeKey,
          path: v.slot.path,
          rawValue: val.rawValue,
          slotId: v.slot.slotId,
        })
      );
    }

    const conditionalsByPathKey = new Map<
      string,
      TemplateConditionalProjection
    >();
    const inactiveNodeKeys = new Set<NodeKey>();
    const chainsByHead = new Map<string, IndexedConditionalSlot[]>();

    for (const cond of slotSnap.conditionals) {
      const headKey = templatePathKey(root, cond.chainHeadPath);
      let list = chainsByHead.get(headKey);

      if (!list) {
        list = [];
        chainsByHead.set(headKey, list);
      }
      list.push(cond);
    }

    let inactiveTopLevelTextHosts = 0;

    for (const [headKey, chain] of chainsByHead) {
      let statuses: readonly boolean[] = [];

      try {
        const res = calcGraph.get(condRef(headKey));

        if (Array.isArray(res)) statuses = res as readonly boolean[];
      } catch {
        statuses = chain.map(() => true);
      }

      for (let i = 0; i < chain.length; i += 1) {
        const item = chain[i];
        const active = statuses[i] ?? false;
        const pKey = templatePathKey(root, item.path);
        const nodeKey = resolveNodeKey(editor, root, item.path);

        if (item.orphan) {
          diagnostics.push(
            Object.freeze({
              code: 'orphan-branch',
              detail: `Orphan "${item.branch}" branch without preceding "if" sibling.`,
              path: item.path,
            })
          );
        }

        if (!active && nodeKey) {
          inactiveNodeKeys.add(nodeKey);
          if (item.path.length === 1) {
            inactiveTopLevelTextHosts += 1;
          }
        }

        conditionalsByPathKey.set(
          pKey,
          Object.freeze({
            active,
            branch: item.branch,
            chainHeadPath: item.chainHeadPath,
            deps: item.deps,
            ...(item.nodeId ? { nodeId: item.nodeId } : {}),
            ...(nodeKey ? { nodeKey } : {}),
            orphan: item.orphan,
            path: item.path,
            root,
            ...(item.slotId ? { slotId: item.slotId } : {}),
          })
        );
      }
    }

    const repeatsBySlotId = new Map<string, TemplateRepeatProjection>();

    for (const rep of slotSnap.repeats) {
      const nodeKey = resolveNodeKey(editor, root, rep.path);
      let res: Readonly<{
        invalid: boolean;
        items: readonly TemplateRepeatItemProjection[];
      }> = { invalid: false, items: [] };

      try {
        const computed = calcGraph.get(repeatCalcRef(rep.slot.slotId)) as
          | typeof res
          | undefined;

        if (computed) res = computed;
      } catch {
        // Budget error recorded
      }

      if (res.invalid) {
        diagnostics.push(
          Object.freeze({
            code: 'invalid-repeat-data',
            detail: `Repeat collection "${rep.slot.collection}" must be an array.`,
            path: rep.path,
          })
        );
      }

      repeatsBySlotId.set(
        rep.slot.slotId,
        Object.freeze({
          ...(rep.slot.as ? { as: rep.slot.as } : {}),
          collection: rep.slot.collection,
          invalid: res.invalid,
          itemCount: res.items.length,
          items: res.items,
          ...(rep.slot.keyBy ? { keyBy: rep.slot.keyBy } : {}),
          ...(rep.nodeId ? { nodeId: rep.nodeId } : {}),
          ...(nodeKey ? { nodeKey } : {}),
          path: rep.path,
          root,
          slotId: rep.slot.slotId,
        })
      );
    }

    const allBlocksInactive =
      slotSnap.topLevelTextHostCount > 0 &&
      inactiveTopLevelTextHosts >= slotSnap.topLevelTextHostCount;

    const changedKeys = new Set<NodeKey>();

    if (!forceAllNotify && prevSnapshot) {
      for (const k of inactiveNodeKeys) {
        if (!prevSnapshot.inactiveNodeKeys.has(k)) changedKeys.add(k);
      }
      for (const k of prevSnapshot.inactiveNodeKeys) {
        if (!inactiveNodeKeys.has(k)) changedKeys.add(k);
      }
      for (const [k, nextVar] of variableSlotsByNodeKey) {
        const prevVar = prevSnapshot.variableSlotsByNodeKey.get(k);

        if (
          !prevVar ||
          prevVar.formattedValue !== nextVar.formattedValue ||
          prevVar.missing !== nextVar.missing ||
          prevVar.cycle !== nextVar.cycle
        ) {
          changedKeys.add(k);
        }
      }
      for (const [k] of prevSnapshot.variableSlotsByNodeKey) {
        if (!variableSlotsByNodeKey.has(k)) changedKeys.add(k);
      }
      for (const block of slotSnap.inlineTokenBlocks) {
        if (
          block.variablePaths.some(
            (vp) =>
              flushChangedKeys.has(calcNodeKey(varRef(vp))) ||
              !isEqualValue(prevSnapshot.variables[vp], resolvedVariables[vp])
          )
        ) {
          const nk = resolveNodeKey(editor, root, block.path);

          if (nk) changedKeys.add(nk);
        }
      }
    }

    const hasMaterialChange =
      !prevSnapshot ||
      forceAllNotify ||
      slotsChanged ||
      prevSnapshot.mode !== mode ||
      prevSnapshot.allBlocksInactive !== allBlocksInactive ||
      changedKeys.size > 0 ||
      flushChangedKeys.size > 0 ||
      prevSnapshot.diagnostics.length !== diagnostics.length;

    if (!hasMaterialChange) return;

    version += 1;
    lastChangedNodeKeys =
      forceAllNotify || !prevSnapshot || slotsChanged
        ? null
        : Object.freeze([...changedKeys]);

    lastSnapshot = Object.freeze({
      allBlocksInactive,
      conditionalsByPathKey,
      diagnostics: Object.freeze(diagnostics),
      evalCount,
      inactiveNodeKeys,
      mode,
      repeatsBySlotId,
      variables: Object.freeze(resolvedVariables),
      variableSlotsByNodeKey,
      version,
    });

    for (const listener of [...listeners]) {
      if (listeners.has(listener)) listener();
    }
    for (const listener of [...changeListeners]) {
      if (changeListeners.has(listener)) listener(lastChangedNodeKeys);
    }
  };

  syncGraphAndSnapshot(true);

  const unsubscribeEditor = editor.subscribeCommit(() => {
    if (destroyed) return;
    syncGraphAndSnapshot(false);
  });

  const remerge = (
    nextData: Readonly<Record<string, unknown>>,
    remergeOptions: TemplateRemergeOptions = {}
  ): TemplateRemergeResult =>
    executeTemplateRemerge(
      {
        currentVariables: lastSnapshot?.variables ?? {},
        editor,
        limits,
        mergeExternalData: (safeNext) => {
          externalData = { ...externalData, ...safeNext };
        },
        root,
        slotSnap: editor.read.index(slotIndex),
        syncAfterRemerge: () => {
          syncGraphAndSnapshot(false);
        },
      },
      nextData,
      remergeOptions
    );

  const controller: TemplateController = Object.freeze({
    adapter,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      unsubscribeEditor();
      listeners.clear();
      changeListeners.clear();
      calcGraph.clear();
    },
    editor,
    getConditionalState: (path, targetRoot = root) =>
      lastSnapshot?.conditionalsByPathKey.get(
        templatePathKey(targetRoot, path)
      ),
    getMode: () => mode,
    getRepeatProjection: (slotId) => lastSnapshot?.repeatsBySlotId.get(slotId),
    getVariable: (path) => {
      if (!lastSnapshot) return undefined;

      return readScopePath(lastSnapshot.variables, path).value;
    },
    isBlockActive: (path, targetRoot = root) => {
      const state = lastSnapshot?.conditionalsByPathKey.get(
        templatePathKey(targetRoot, path)
      );

      return state ? state.active : true;
    },
    remerge,
    root,
    setData: (nextData, setOptions) => {
      if (destroyed) return;
      const safe = createSafeScope(nextData);

      externalData =
        setOptions?.merge === true ? { ...externalData, ...safe } : safe;
      syncGraphAndSnapshot(false);
    },
    setMode: (nextMode) => {
      if (destroyed || mode === nextMode) return;
      mode = nextMode;
      syncGraphAndSnapshot(true);
    },
    setVariable: (path, value, setOptions) => {
      if (destroyed || !isSafeTemplatePath(path)) return false;
      if (
        editor.read.view.isReadOnly() ||
        isProposeOnlyView(editor) ||
        readAuthoredView(editor)?.intent === 'propose'
      ) {
        return false;
      }
      if (!hasTemplateRecordSet(editor, TEMPLATE_VARIABLE_RECORD_SET.name)) {
        externalData = { ...externalData, [path]: value };
        syncGraphAndSnapshot(false);

        return true;
      }

      const historyTag =
        setOptions?.history === 'skip' ? 'history-skip' : 'history-isolate';

      editor.update(
        { origin: 'template-variable', tags: [historyTag] },
        (tx) => {
          tx.records.put(
            TEMPLATE_VARIABLE_RECORD_SET,
            path,
            buildVariableRecordPayload(path, value, {
              ...(setOptions?.kind ? { kind: setOptions.kind } : {}),
            })
          );
        }
      );
      syncGraphAndSnapshot(false);

      return true;
    },
    snapshot: () => {
      if (!lastSnapshot) syncGraphAndSnapshot(true);

      return lastSnapshot as TemplateSnapshot;
    },
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });

  TEMPLATE_CONTROLLER_INTERNALS.set(
    controller,
    Object.freeze({
      getAffectedNodeKeysSince: () => lastChangedNodeKeys,
      getSlotIndex: () => lastSlotIndexSnapshot,
      subscribeChanges: (listener) => {
        changeListeners.add(listener);

        return () => {
          changeListeners.delete(listener);
        };
      },
    })
  );

  return controller;
};
