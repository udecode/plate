import { sameValue } from '../clone';
import {
  commandBuilder,
  commandCancelled,
  runCommandBuild,
} from '../command-middleware';
import { BUILTIN_EDITOR_COMMANDS, resolveCommandName } from '../editor-plugins';
import {
  isObj,
  isFunction,
  asObject,
  asString,
  flattenPlugins,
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
  isElementNode,
  type ElementNode,
  type Point,
  type Path,
  type Selection,
  type Descendant,
  type DocumentValue,
} from '../types';

export function pluginsSurface(tx: Transaction) {
  const draft = getTxDraft(tx);
  return {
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
    has: (handle: string | { readonly key: string }) => {
      const owner = draft.params.editor as
        | import('../editor-types').Editor
        | undefined;
      return isString(handle)
        ? Boolean(owner?.kit.pluginsByKey.has(handle))
        : Boolean(owner?.plugin(handle).installed);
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
      const resolveDefaultChildren = (): readonly Descendant[] => {
        if (
          !schema.isVoid(nodeType) &&
          !schema.allowsElementType(nodeType, 'text')
        ) {
          if (schema.allowsElementType(nodeType, 'paragraph')) {
            return [{ children: [{ text: '' }], type: 'paragraph' }];
          }
          const candidate = schema.createDefaultChild?.(nodeType);
          if (
            candidate &&
            isElementNode(candidate) &&
            schema.allowsElementType(nodeType, candidate.type)
          ) {
            return [candidate];
          }
          for (const childType of schema.nodes.keys()) {
            if (
              !schema.isInline(childType) &&
              schema.allowsElementType(nodeType, childType)
            ) {
              return [{ children: [{ text: '' }], type: childType }];
            }
          }
        }
        return [{ text: '' }];
      };
      const newNode: ElementNode = {
        ...nodeProps,
        children: Array.isArray(nodeProps.children)
          ? (nodeProps.children as readonly Descendant[])
          : resolveDefaultChildren(),
        type: nodeType,
      };
      return tx.blocks.insert(newNode, opts);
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
      const curSel = tx.selection();
      const root =
        opts?.root ??
        (curSel && 'root' in curSel && isString(curSel.root)
          ? curSel.root
          : undefined);
      if (
        !opts?.at &&
        isString(nodeType) &&
        nodeType.length > 0 &&
        curSel?.kind === 'text' &&
        curSel.anchor.path.length > 0 &&
        isObj(props)
      ) {
        const blockPath =
          curSel.anchor.path.length > 1
            ? curSel.anchor.path.slice(0, -1)
            : [curSel.anchor.path[0]];
        const curBlock = tx.nodes.get(blockPath, root)?.[0];
        if (
          curBlock &&
          isElementNode(curBlock) &&
          curBlock.type === nodeType &&
          Object.keys(props).length > 0
        ) {
          const { children: _c, type: _t, ...patch } = props;
          if (Object.keys(patch).length > 0) {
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
  type Landing = NonNullable<Parameters<Transaction['blocks']['insert']>[1]> & {
    at?: unknown;
  };
  const resolveTarget = (at: unknown) => {
    if (isObj(at) && isString(at.id)) {
      return targetEditor.read.nodes.byId(at.id);
    }
    if (Array.isArray(at)) return { path: at, root: undefined };
    return null;
  };
  if (!mergedUpdates.toggle && !mergedCommands.toggle && canToggle) {
    defaults.toggle = () => {
      const sel = txForwarder.selection();
      if (sel?.kind !== 'text') return false;
      const path = sel.anchor.path.slice(0, -1);
      const block = txForwarder.nodes.get(path, sel.root)?.[0];
      if (!isElementNode(block)) return false;
      const type = block.type === nodeType ? 'paragraph' : nodeType;
      const patch: Record<string, unknown> = { type };
      for (const propertyKey of Object.keys(block)) {
        const property = schema.property({
          key: propertyKey,
          placement: 'element',
          type: block.type,
        });
        if (!property) continue;
        const policy = property.lifecycle?.typeChange ?? property.typeChange;
        if (
          policy === 'drop' ||
          !schema.property({ key: propertyKey, placement: 'element', type })
        ) {
          patch[propertyKey] = undefined;
        }
      }
      txForwarder.setNodeProps(path, patch, sel.root);
      for (const [i, child] of block.children.entries()) {
        if (!('text' in child)) continue;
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
      }
      return true;
    };
  }
  if (!mergedUpdates.insert && !mergedCommands.insert) {
    defaults.insert = (
      props: Record<string, unknown> = {},
      opts: Landing = {}
    ) => {
      if (opts.before !== undefined && opts.replaceEmpty !== undefined) {
        throw new TypeError('replaceEmpty applies only to an after landing');
      }
      if (!inline && typeof mergedUpdates.upsert === 'function') {
        return mergedUpdates.upsert(props, { ...opts, reuse: false });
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
  const matchingTarget = (target: unknown) => {
    const at = resolveTarget(target);
    return at && txForwarder.nodes.get(at.path, at.root)?.[0]?.type === nodeType
      ? at
      : null;
  };
  if (!mergedUpdates.set && !mergedCommands.set) {
    defaults.set = (
      props: Record<string, unknown>,
      opts?: { at?: unknown }
    ) => {
      const at = matchingTarget(opts?.at);
      if (!at) return false;
      txForwarder.setNodeProps(at.path, props, at.root);
      return true;
    };
  }
  if (!mergedUpdates.remove && !mergedCommands.remove) {
    defaults.remove = (opts?: { at?: unknown }) => {
      const at = matchingTarget(opts?.at);
      if (!at) return false;
      txForwarder.removeNodes(
        at.path.slice(0, -1),
        at.path.at(-1) ?? 0,
        1,
        at.root
      );
      return true;
    };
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
      getPluginExtendFns(entry.handle).length === 0
    ) {
      continue;
    }
    const inst = pluginRuntime.getPluginInstance(entry.handle);
    const sub = cmdName.startsWith(`${entry.key}.`)
      ? cmdName.slice(entry.key.length + 1)
      : cmdName;
    for (const bag of [
      inst.do as Record<string, unknown>,
      inst.update as Record<string, unknown>,
    ]) {
      if (isFunction(bag[cmdName]) || isFunction(bag[sub])) return true;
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
    if (validNext.length > 0) editor.attach(validNext);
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
  const prevKit = activeKit;
  const removedKeys = new Set([anchorKey]);
  if (compartment) {
    for (const ownedKey of prevKit.compartmentPlugins?.get(anchorKey) ?? []) {
      removedKeys.add(ownedKey);
    }
  }

  const replacementInputs: AnyPlugin[] = compartment
    ? [createCompartment(anchorKey, validNext)]
    : validNext;

  const nextInputs = prevKit.pluginsOrdered.flatMap((entry) =>
    entry.key === anchorKey
      ? replacementInputs
      : removedKeys.has(entry.key)
        ? []
        : [pluginInput(entry)]
  );
  if (!prevKit.pluginsByKey.has(anchorKey)) {
    nextInputs.push(...replacementInputs);
  }

  const nextKit = createKit(nextInputs, {
    schema: explicitSchemaConfig,
    surfaces: activeKit.surfaces.defaults,
  });

  if (session.getPort(SyncPolicyPort)) {
    const prevId = prevKit.schema.identity();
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
  for (const [type] of prevKit.domElementSpecs) {
    if (!nextKit.domElementSpecs.has(type)) extraAffected.add(type);
  }
  const schemaNodeChanged = (
    a: import('../schema').NodeSchema | undefined,
    b: import('../schema').NodeSchema | undefined
  ) =>
    !a || !b
      ? a !== b
      : Boolean(a.void) !== Boolean(b.void) ||
        Boolean(a.inline) !== Boolean(b.inline) ||
        Boolean(a.readOnly) !== Boolean(b.readOnly) ||
        (a.selectable !== false) !== (b.selectable !== false) ||
        !sameValue(a.content, b.content) ||
        !sameValue(a.contentRoots, b.contentRoots);
  for (const type of new Set([
    ...prevKit.schema.nodes.keys(),
    ...nextKit.schema.nodes.keys(),
  ])) {
    if (
      schemaNodeChanged(
        prevKit.schema.nodes.get(type),
        nextKit.schema.nodes.get(type)
      )
    ) {
      extraAffected.add(type);
    }
  }
  return applyKit(nextKit, validNext, removedKeys, extraAffected);
}
