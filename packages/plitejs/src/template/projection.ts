import {
  type BlockReplaceDecoration,
  type Decoration,
  type DecorationSource,
  defineLens,
  defineRecordLens,
  type Editor,
  type EditorLens,
  type InlineReplaceDecoration,
  type NodeDecoration,
  type Path,
  RangeApi,
  SelectionApi,
} from '../index';
import { MAIN_ROOT_KEY } from '../internal/root-location';
import { TEMPLATE_CONTROLLER_INTERNALS } from './controller';
import {
  TEMPLATE_CLAUSE_BINDING_RECORD_SET,
  TEMPLATE_REPEAT_INSTANCE_RECORD_SET,
  TEMPLATE_VARIABLE_RECORD_SET,
} from './records';
import {
  createSafeScope,
  formatTemplateValue,
  isPlainTemplateObject,
  isSafeTemplatePath,
  readScopePath,
  scanLocatedInlineTokens,
} from './scope';
import {
  DEFAULT_TEMPLATE_SLOT_ADAPTER,
  evaluateConditionalSiblings,
  templatePathKey,
} from './slots';
import type {
  TemplateController,
  TemplateDecorationSourceOptions,
  TemplateLensOptions,
  TemplateVariableProjection,
} from './types';

const selectionIntersectsToken = (
  editor: Editor,
  anchorPath: Path,
  anchorOffset: number,
  focusPath: Path,
  focusOffset: number
): boolean => {
  const selection = editor.read.selection();

  if (!selection || !SelectionApi.isText(selection)) return false;

  const tokenRange = {
    anchor: { offset: anchorOffset, path: anchorPath },
    focus: { offset: focusOffset, path: focusPath },
  };

  return RangeApi.intersection(selection, tokenRange) !== null;
};

/**
 * Create a `#5` `DecorationSource` backed by a `TemplateController`.
 *
 * - In `'live'` mode, emits per-block `BlockReplaceDecoration` (`copyPolicy: 'exclude'`,
 *   `coverageReason: 'app-hidden'`, no `onMaterialize`) for inactive conditional blocks
 *   at any depth (including `tableRow` with `as: 'tr'`), avoiding crossing-interval
 *   collisions with heading `FoldController`s and preventing clipboard or `Find` leaks.
 * - Emits `InlineReplaceDecoration` for coalesced same-mark `{{var}}` tokens (skipping
 *   tokens intersecting active selection).
 * - Emits `NodeDecoration` attributes for void `variableRef` elements and authoring badges.
 * - Refreshes ONLY affected `NodeKey`s when variables change (`refresh({ nodeKeys })`).
 */
export const createTemplateDecorationSource = <
  TEditor = Editor,
  TWidget = never,
>(
  controller: TemplateController,
  options: TemplateDecorationSourceOptions<TWidget> = {}
): DecorationSource<TEditor, TWidget> => {
  const sourceId = options.id ?? 'template-projection';
  const hideInactiveInLiveMode = options.hideInactiveInLiveMode ?? true;
  const tableRowType = options.tableRowType ?? 'tableRow';
  const { renderVariable } = options;
  const { renderAllInactive } = options;
  const { authorInactiveAttributes } = options;
  const internals = TEMPLATE_CONTROLLER_INTERNALS.get(controller);

  return Object.freeze({
    id: sourceId,
    observe: ({ refresh }) => {
      if (!internals) {
        return controller.subscribe(() => {
          refresh({ nodeKeys: 'all' });
        });
      }

      return internals.subscribeChanges((changedKeys) => {
        if (changedKeys === null) {
          refresh({ nodeKeys: 'all' });
        } else if (changedKeys.length > 0) {
          refresh({ nodeKeys: changedKeys });
        }
      });
    },
    read: ({ editor: rawEditor, entry }) => {
      const editor = rawEditor as unknown as Editor;
      const [node, path] = entry;

      if (!isPlainTemplateObject(node) || 'text' in node) return [];

      const viewRoot = editor.read.view.root() ?? MAIN_ROOT_KEY;

      if (viewRoot !== controller.root) return [];

      const snap = controller.snapshot();
      const out: Array<Decoration<TWidget>> = [];

      // 1. Conditional block visibility & authoring cues
      const condState = snap.conditionalsByPathKey.get(
        templatePathKey(viewRoot, path)
      );

      if (condState) {
        if (
          snap.mode === 'live' &&
          !condState.active &&
          hideInactiveInLiveMode
        ) {
          const isRow = node.type === tableRowType;
          const blockHide: BlockReplaceDecoration<TWidget> = Object.freeze({
            ...(isRow ? { as: 'tr' as const } : {}),
            attributes: Object.freeze({
              'data-template-branch': 'inactive',
            }),
            block: true as const,
            copyPolicy: 'exclude' as const,
            coverageReason: 'app-hidden' as const,
            from: path,
            key: `tpl-hide:${path.join('.')}`,
            kind: 'replace' as const,
            ...(snap.allBlocksInactive && renderAllInactive
              ? { render: renderAllInactive }
              : {}),
            to: path,
            value: snap.allBlocksInactive ? 'all-inactive' : 'hidden',
          });

          out.push(blockHide);

          return out;
        }

        const nodeDec: NodeDecoration = Object.freeze({
          at: path,
          attributes: Object.freeze({
            ...(authorInactiveAttributes && !condState.active
              ? authorInactiveAttributes
              : {}),
            'data-template-branch': condState.orphan
              ? 'orphan'
              : condState.active
                ? 'active'
                : 'inactive',
            'data-template-slot': 'conditional',
            ...(snap.allBlocksInactive
              ? { 'data-template-all-inactive': 'true' }
              : {}),
          }),
          key: `tpl-cond:${path.join('.')}`,
          kind: 'node' as const,
        });

        out.push(nodeDec);
      }

      // 2. Void / structured variableRef element projection
      const varSlot = controller.adapter.getVariableSlot?.(node) ?? null;

      if (varSlot) {
        const nodeKey = editor.key(path);
        const proj = nodeKey
          ? snap.variableSlotsByNodeKey.get(nodeKey)
          : undefined;
        const formatted = proj?.formattedValue ?? '';
        const nodeDec: NodeDecoration = Object.freeze({
          at: path,
          attributes: Object.freeze({
            'data-template-cycle': proj?.cycle ? 'true' : 'false',
            'data-template-missing': proj?.missing ? 'true' : 'false',
            'data-template-slot': 'variable',
            'data-template-value': formatted,
            'data-template-var': varSlot.path,
          }),
          key: `tpl-var-node:${path.join('.')}`,
          kind: 'node' as const,
        });

        out.push(nodeDec);
      }

      // 3. Inline coalesced `{{var}}` token live projection (in 'live' mode when renderVariable is supplied)
      if (
        snap.mode === 'live' &&
        controller.adapter.inlineTokens !== false &&
        Array.isArray(node.children) &&
        renderVariable
      ) {
        const tokens = scanLocatedInlineTokens(node.children);

        for (let i = 0; i < tokens.length; i += 1) {
          const token = tokens[i];

          if (!token.valid) continue;

          const anchorPath = [...path, token.anchorChildIndex];
          const focusPath = [...path, token.focusChildIndex];

          if (
            selectionIntersectsToken(
              editor,
              anchorPath,
              token.anchorOffset,
              focusPath,
              token.focusOffset
            )
          ) {
            continue;
          }

          const { found, value: rawValue } = readScopePath(
            snap.variables,
            token.path
          );
          const formattedValue = found ? formatTemplateValue(rawValue) : '';
          const proj: TemplateVariableProjection = Object.freeze({
            cycle: false,
            deps: Object.freeze([token.path]),
            formattedValue,
            missing: !found,
            path: token.path,
            rawValue,
            slotId: `${path.join('.')}:${i}`,
          });

          const inlineReplace: InlineReplaceDecoration<TWidget> = Object.freeze(
            {
              key: `tpl-tok:${path.join('.')}:${i}:${token.path}`,
              kind: 'replace' as const,
              range: {
                anchor: { offset: token.anchorOffset, path: anchorPath },
                focus: { offset: token.focusOffset, path: focusPath },
              },
              render: () => renderVariable(proj),
              value: `${token.path}=${formattedValue}:${String(proj.missing)}`,
            }
          );

          out.push(inlineReplace);
        }
      }

      return out;
    },
  });
};

const containsInactiveNestedConditional = (
  node: Readonly<Record<string, unknown>>,
  scope: Readonly<Record<string, unknown>>,
  adapter: NonNullable<TemplateLensOptions['adapter']>
): boolean => {
  const { children } = node;

  if (!Array.isArray(children) || children.length === 0) return false;

  const evals = evaluateConditionalSiblings(children, scope, adapter);

  for (let i = 0; i < children.length; i += 1) {
    const cond = evals[i];

    if (cond && !cond.active) return true;
    const child = children[i];

    if (
      isPlainTemplateObject(child) &&
      !('text' in child) &&
      containsInactiveNestedConditional(child, scope, adapter)
    ) {
      return true;
    }
  }

  return false;
};

/**
 * Create a pure `#4` `EditorLens` suitable for headless assembled views and `#13`
 * `SyncServer` counterparty portals.
 *
 * Reads visibility purely from `ctx.records` (`template.variable`) plus immutable
 * frozen `staticData` + `formulas` (never closing over a mutable controller).
 * Explicitly scopes `#1` records (denying `template.clauseBinding` and
 * `template.repeatInstance` by default, gating `template.variable` via
 * `variableAccess`/`allowedVariables`/`hiddenVariables`), filters hidden clause
 * named roots, and defaults to `nestedPolicy: 'hide-enclosing'` so nested
 * inactive conditional blocks never leak over `#13` wire sync.
 */
export const createTemplateLens = (
  options: TemplateLensOptions = {}
): EditorLens => {
  const adapter = options.adapter ?? DEFAULT_TEMPLATE_SLOT_ADAPTER;
  const nestedPolicy = options.nestedPolicy ?? 'hide-enclosing';
  const dataPrecedence = options.dataPrecedence ?? 'records';
  const variableAccess = options.variableAccess ?? 'none';
  const formulas = options.formulas ?? [];
  const staticScope = Object.freeze(createSafeScope(options.staticData));
  const allowedVarSet = options.allowedVariables
    ? new Set(options.allowedVariables)
    : null;
  const hiddenVarSet = options.hiddenVariables
    ? new Set(options.hiddenVariables)
    : null;

  const buildPureScope = (
    records: Readonly<{
      entries: (
        set: string
      ) => Iterable<readonly [string, Record<string, unknown>]>;
    }>
  ): Record<string, unknown> => {
    const recVars: Record<string, unknown> = Object.create(null);

    try {
      for (const [id, rec] of records.entries(
        TEMPLATE_VARIABLE_RECORD_SET.name
      )) {
        const key =
          typeof rec.key === 'string' && rec.key.length > 0 ? rec.key : id;

        if (isSafeTemplatePath(key)) {
          recVars[key] = rec.value;
        }
      }
    } catch {
      // Editor schema may not declare template.variable; fall back to staticData
    }

    const scope: Record<string, unknown> = Object.create(null);

    if (dataPrecedence === 'records') {
      Object.assign(scope, staticScope);
      Object.assign(scope, recVars);
    } else {
      Object.assign(scope, recVars);
      Object.assign(scope, staticScope);
    }

    if (formulas.length > 0) {
      const evalFormula = (path: string, visiting: Set<string>): unknown => {
        if (visiting.has(path)) return undefined;
        const f = formulas.find((item) => item.path === path);

        if (!f) return readScopePath(scope, path).value;
        visiting.add(path);
        const val = f.compute((dep) => evalFormula(dep, visiting));

        visiting.delete(path);
        scope[path] = val;

        return val;
      };

      for (const f of formulas) {
        evalFormula(f.path, new Set());
      }
    }

    return scope;
  };

  const variableRecordLens = defineRecordLens(
    TEMPLATE_VARIABLE_RECORD_SET,
    variableAccess === 'none'
      ? {
          allowCreate: false,
          allowDelete: false,
          readOnly: true,
          where: () => false,
        }
      : {
          allowCreate: variableAccess === 'write',
          allowDelete: variableAccess === 'write',
          readOnly: variableAccess === 'read',
          where: (_record, id) => {
            if (hiddenVarSet?.has(id)) return false;
            if (allowedVarSet && !allowedVarSet.has(id)) return false;

            return true;
          },
        }
  );

  const denyClauseBindings = defineRecordLens(
    TEMPLATE_CLAUSE_BINDING_RECORD_SET,
    {
      allowCreate: false,
      allowDelete: false,
      readOnly: true,
      where: () => false,
    }
  );

  const denyRepeatInstances = defineRecordLens(
    TEMPLATE_REPEAT_INSTANCE_RECORD_SET,
    {
      allowCreate: false,
      allowDelete: false,
      readOnly: true,
      where: () => false,
    }
  );

  return defineLens({
    blocks: {
      select: (children, ctx) => {
        const scope = buildPureScope(ctx.records);
        const evals = evaluateConditionalSiblings(children, scope, adapter);
        const indices: number[] = [];

        for (let i = 0; i < children.length; i += 1) {
          const cond = evals[i];

          if (cond && !cond.active) continue;
          if (
            nestedPolicy === 'hide-enclosing' &&
            containsInactiveNestedConditional(children[i], scope, adapter)
          ) {
            continue;
          }
          indices.push(i);
        }

        return indices;
      },
    },
    ...(options.id ? { name: options.id } : {}),
    ...(options.readOnly ? { readOnly: true } : {}),
    records: {
      defaultAccess: 'read-only',
      sets: [denyClauseBindings, denyRepeatInstances, variableRecordLens],
    },
    roots: {
      allow: (rootKey) =>
        rootKey === MAIN_ROOT_KEY || !rootKey.startsWith('synced:'),
    },
  });
};
