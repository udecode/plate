import { sameValue } from '../clone';
import {
  commandBuilder,
  commandCancelled,
  runCommandBuild,
} from '../command-middleware';
import { BUILTIN_EDITOR_COMMANDS, resolveCommandName } from '../editor-plugins';
import {
  asObject,
  asString,
  flattenPlugins,
  isFunction,
  isObj,
  isString,
} from '../plugin-utils';
import {
  type AnyPlugin,
  type CompiledKit,
  createKit,
  getPluginExtendFns,
} from '../plugins';
import { SyncPolicyPort } from '../ports';
import type { CompiledSchema, SchemaIdentityConfig } from '../schema';
import { getTxDraft } from '../tx';
import { assertOpen } from '../tx-operations';
import type { Transaction } from '../tx-types';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type Path,
  type Point,
  type Selection,
} from '../types';

export function pluginsSurface(tx: Transaction) {
  const draft = getTxDraft(tx);
  return {
    has: (handle: string | { readonly key: string }) => {
      const owner = draft.params.editor as
        | import('../editor-types').Editor
        | undefined;
      return isString(handle)
        ? Boolean(owner?.kit.pluginsByKey.has(handle))
        : Boolean(owner?.plugin(handle).installed);
    },
    reconfigure: (
      slot: unknown,
      next: unknown,
      options?: {
        migrate?: (input: { document: DocumentValue }) => DocumentValue;
      }
    ) => {
      assertOpen(draft);
      if (draft.reconfiguration) {
        throw new Error(
          'Cannot reconfigure two plugin compartments in one transaction.'
        );
      }
      if (
        options?.migrate &&
        options.migrate({ document: draft.curValue }) !== draft.curValue
      ) {
        throw new Error(
          'Use value.replace to migrate a document before reconfiguration.'
        );
      }
      draft.reconfiguration = [slot, next];
    },
  };
}

type NodeCommandOpts = {
  readonly at?: Path | Point | Selection;
  readonly root?: string;
  readonly select?: boolean;
  readonly [key: string]: unknown;
};

export function addNodeCommands(
  merged: Record<string, unknown>,
  nodeType: string | undefined,
  tx: Transaction,
  schema: CompiledSchema
) {
  if (
    !isFunction(merged.insert) &&
    isString(nodeType) &&
    schema.element(nodeType) &&
    !schema.isInline(nodeType)
  ) {
    merged.insert = (
      props?: Record<string, unknown>,
      opts?: NodeCommandOpts
    ) => {
      const nodeProps = asObject(props) ?? {};
      const node = Array.isArray(nodeProps.children)
        ? {
            ...nodeProps,
            children: nodeProps.children as readonly Descendant[],
            type: nodeType,
          }
        : schema.create(nodeType, nodeProps);
      return tx.blocks.insert(node, opts);
    };
  }
  if (!isFunction(merged.upsert) && isFunction(merged.insert)) {
    const insertFn = merged.insert as (
      props?: Record<string, unknown>,
      opts?: NodeCommandOpts
    ) => unknown;
    merged.upsert = (
      props?: Record<string, unknown>,
      opts?: NodeCommandOpts
    ) => {
      const sel = tx.selection();
      const root =
        opts?.root ??
        (sel && 'root' in sel && isString(sel.root) ? sel.root : undefined);
      if (
        !opts?.at &&
        nodeType &&
        sel?.kind === 'text' &&
        sel.anchor.path.length &&
        isObj(props)
      ) {
        const blockPath =
          sel.anchor.path.length > 1
            ? sel.anchor.path.slice(0, -1)
            : [sel.anchor.path[0]];
        const curBlock = tx.nodes.get(blockPath, root)?.[0];
        if (isElementNode(curBlock) && curBlock.type === nodeType) {
          const { children: _c, type: _t, ...patch } = props;
          if (Object.keys(patch).length) {
            tx.setNodeProps(blockPath, patch, root);
            return blockPath;
          }
        }
      }
      return insertFn(props, opts);
    };
  }
}

export function createDefaultNodeUpdates(
  schema: CompiledSchema,
  nodeType: string,
  txForwarder: Transaction,
  targetEditor: import('../editor-types').Editor,
  mergedUpdates: Record<string, unknown>,
  mergedCommands: Record<string, unknown>,
  canToggle: boolean
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  const inline = schema.isInline(nodeType);
  const missing = (k: string) => !mergedUpdates[k] && !mergedCommands[k];
  const resolveTarget = (at: unknown) =>
    isObj(at) && isString(at.id)
      ? targetEditor.read.nodes.byId(at.id)
      : Array.isArray(at)
        ? { path: at, root: undefined }
        : null;
  const matchingTarget = (target: unknown) => {
    const at = resolveTarget(target);
    return at && txForwarder.nodes.get(at.path, at.root)?.[0]?.type === nodeType
      ? at
      : null;
  };
  if (missing('toggle') && canToggle) {
    defaults.toggle = () => {
      const sel = txForwarder.selection();
      if (sel?.kind !== 'text') return false;
      const path = sel.anchor.path.slice(0, -1);
      const block = txForwarder.nodes.get(path, sel.root)?.[0];
      if (!isElementNode(block)) return false;
      const type = block.type === nodeType ? 'paragraph' : nodeType;
      const patch: Record<string, unknown> = { type };
      for (const k of Object.keys(block)) {
        const prop = schema.property({
          key: k,
          placement: 'element',
          type: block.type,
        });
        if (
          prop &&
          ((prop.lifecycle?.typeChange ?? prop.typeChange) === 'drop' ||
            !schema.property({ key: k, placement: 'element', type }))
        ) {
          patch[k] = undefined;
        }
      }
      txForwarder.setNodeProps(path, patch, sel.root);
      block.children.forEach((child, i) => {
        if (!('text' in child)) return;
        for (const mark of Object.keys(child)) {
          if (
            mark !== 'text' &&
            schema.property({ key: mark, placement: 'text' })?.lifecycle
              ?.typeChange === 'drop'
          ) {
            txForwarder.setLeafMarks(
              [...path, i],
              { [mark]: undefined },
              sel.root
            );
          }
        }
      });
      return true;
    };
  }
  if (missing('insert')) {
    defaults.insert = (
      props: Record<string, unknown> = {},
      opts: NonNullable<Parameters<Transaction['blocks']['insert']>[1]> & {
        at?: unknown;
      } = {}
    ) => {
      if (opts.before !== undefined && opts.replaceEmpty !== undefined) {
        throw new TypeError('replaceEmpty applies only to an after landing');
      }
      if (!inline && isFunction(mergedUpdates.upsert)) {
        return (mergedUpdates.upsert as any)(props, { ...opts, reuse: false });
      }
      const node = schema.create(nodeType, props);
      if (!inline) {
        return (
          txForwarder.blocks.insert(node, { replaceEmpty: true, ...opts }) !==
          false
        );
      }
      const at = resolveTarget(opts.at);
      if (opts.at !== undefined && !at) return false;
      txForwarder.nodes.insert(node, {
        ...opts,
        at: at?.path,
        root: at?.root ?? opts.root,
      });
      return true;
    };
  }
  const onMatch = (
    target: unknown,
    fn: (at: { readonly path: Path; readonly root?: string }) => void
  ) => {
    const at = matchingTarget(target);
    if (!at) return false;
    fn(at);
    return true;
  };
  if (missing('set')) {
    defaults.set = (props: Record<string, unknown>, opts?: { at?: unknown }) =>
      onMatch(opts?.at, (at) =>
        txForwarder.setNodeProps(at.path, props, at.root)
      );
  }
  if (missing('remove')) {
    defaults.remove = (opts?: { at?: unknown }) =>
      onMatch(opts?.at, (at) =>
        txForwarder.removeNodes(
          at.path.slice(0, -1),
          at.path.at(-1) ?? 0,
          1,
          at.root
        )
      );
  }
  return defaults;
}

export function canCommand(
  ctx: {
    readonly activeKit: CompiledKit;
    readonly editor: import('../editor-types').Editor;
    readonly pluginRuntime: {
      readonly getPluginInstance: (handle: any) => any;
      readonly hasCommandMiddleware: (name: string) => boolean;
      readonly runWithCommandMiddleware: (
        name: string,
        input: unknown,
        next: () => unknown,
        editor: any
      ) => unknown;
    };
    readonly read: import('../editor-types').EditorRead;
  },
  name: unknown,
  input?: unknown
): boolean {
  const { activeKit, editor, pluginRuntime, read } = ctx;
  const build = commandBuilder(name);
  if (build) {
    let cancelled = false;
    const admitted = editor.can((dryTx) => {
      if (!runCommandBuild(build, editor, read, dryTx, input)) {
        cancelled = true;
        throw commandCancelled;
      }
    });
    return !cancelled && admitted;
  }
  const cmdName = resolveCommandName(name);
  if (
    cmdName === 'insertBreak' &&
    pluginRuntime.hasCommandMiddleware(cmdName)
  ) {
    return editor.can((dryTx) =>
      pluginRuntime.runWithCommandMiddleware(
        cmdName,
        input,
        () => dryTx.break.insert(),
        editor
      )
    );
  }
  if (
    BUILTIN_EDITOR_COMMANDS.has(cmdName) ||
    pluginRuntime.hasCommandMiddleware(cmdName)
  ) {
    return true;
  }
  for (const entry of activeKit.pluginsOrdered) {
    const { spec } = entry.handle;
    if (
      !isFunction(spec.commands) &&
      !isFunction(spec.update) &&
      !getPluginExtendFns(entry.handle).length
    ) {
      continue;
    }
    const inst = pluginRuntime.getPluginInstance(entry.handle);
    const sub = cmdName.startsWith(`${entry.key}.`)
      ? cmdName.slice(entry.key.length + 1)
      : cmdName;
    if (
      [inst.do, inst.update].some(
        (bag: Record<string, unknown>) =>
          isFunction(bag[cmdName]) || isFunction(bag[sub])
      )
    ) {
      return true;
    }
  }
  return false;
}

export function reconfigurePlugins(
  ctx: {
    readonly activeKit: CompiledKit;
    readonly createCompartment: (
      key: string,
      input: readonly AnyPlugin[]
    ) => AnyPlugin;
    readonly editor: import('../editor-types').Editor;
    readonly explicitSchemaConfig?: SchemaIdentityConfig;
    readonly pluginInput: (
      entry: CompiledKit['pluginsOrdered'][number]
    ) => AnyPlugin;
    readonly prepareKitChange: () => (
      nextKit: CompiledKit,
      plugins: readonly AnyPlugin[],
      removedKeys?: ReadonlySet<string>,
      extraAffected?: Iterable<string>
    ) => import('../types').Commit;
    readonly session: import('../session').InternalSession;
  },
  slotOrPlugin: unknown,
  next: unknown
): import('../types').Commit | undefined {
  const {
    activeKit,
    createCompartment,
    editor,
    explicitSchemaConfig,
    pluginInput,
    prepareKitChange,
    session,
  } = ctx;
  const validNext = flattenPlugins(next);
  const slot = asObject(slotOrPlugin);
  const key = asString(slotOrPlugin) ?? asString(slot?.key);
  if (!key) {
    if (validNext.length) editor.attach(validNext);
    return undefined;
  }
  const named = `compartment:${key}`;
  const prefixed = key.startsWith('compartment:');
  const compartment =
    prefixed ||
    (slot
      ? isFunction(slot.of) && !('spec' in slot)
      : activeKit.pluginsByKey.has(named) || !activeKit.pluginsByKey.has(key));
  const anchorKey = compartment && !prefixed ? named : key;

  const applyKit = prepareKitChange();
  const removedKeys = new Set([
    anchorKey,
    ...(compartment
      ? (activeKit.compartmentPlugins?.get(anchorKey) ?? [])
      : []),
  ]);
  const replacement: AnyPlugin[] = compartment
    ? [createCompartment(anchorKey, validNext)]
    : validNext;
  const nextInputs = activeKit.pluginsOrdered.flatMap((entry) =>
    entry.key === anchorKey
      ? replacement
      : removedKeys.has(entry.key)
        ? []
        : [pluginInput(entry)]
  );
  if (!activeKit.pluginsByKey.has(anchorKey)) nextInputs.push(...replacement);

  const nextKit = createKit(nextInputs, {
    schema: explicitSchemaConfig,
    surfaces: activeKit.surfaces.defaults,
  });
  if (session.getPort(SyncPolicyPort)) {
    const prevId = activeKit.schema.identity();
    if (
      prevId.kind === 'named' &&
      !sameValue(prevId, nextKit.schema.identity())
    ) {
      throw new Error(
        `Cannot reconfigure synced schema "${prevId.id}@${prevId.version}" while sync is active.`
      );
    }
  }

  const extraAffected = new Set<string>();
  for (const [type] of activeKit.domElementSpecs) {
    if (!nextKit.domElementSpecs.has(type)) extraAffected.add(type);
  }
  const sig = (a: import('../schema').NodeSchema | undefined) =>
    a && [
      Boolean(a.void),
      Boolean(a.inline),
      Boolean(a.readOnly),
      a.selectable !== false,
      a.content,
      a.contentRoots,
    ];
  for (const type of new Set([
    ...activeKit.schema.nodes.keys(),
    ...nextKit.schema.nodes.keys(),
  ])) {
    if (
      !sameValue(
        sig(activeKit.schema.nodes.get(type)),
        sig(nextKit.schema.nodes.get(type))
      )
    ) {
      extraAffected.add(type);
    }
  }
  return applyKit(nextKit, validNext, removedKeys, extraAffected);
}
