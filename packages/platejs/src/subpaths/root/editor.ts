import {
  type AnyPlugin,
  type CompiledSchema,
  createEditor as _createCoreEditor,
  createKit as _createCoreKit,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  EditorSchemaValidationError,
  type Editor,
  type Point,
  getNodeAtDoc,
  isTextNode,
  isElementNode,
  SelectionApi,
  type Selection as CoreSelection,
  setEditorReadOnly,
  runNormalizedCommandMiddleware,
  type Transaction,
} from '../../core';
import { assertAuthoringKit } from '../../core/authoring-kit';
import { isSnapshotReader } from '../../core/chunk-list';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getEditorPluginRuntime } from '../../core/editor-plugins';
import { elementIdServices } from '../../core/element-ids';
import {
  assertEnvelopeSchema,
  isStoredSchemaIdentity,
} from '../../core/persistence';
import { StandardSurfacesPlugin } from '../../core/standard-surfaces';
import {
  isPlainRecord,
  isSafeStructuredValue,
  isValidSelectionValue,
} from '../../core/step-validate';
import { getActiveViewCaretActor } from '../../core/view-carets';
import {
  type HistoryOptions,
  CollabHistoryPlugin as _HistoryPlugin,
} from '../../history';
import { HtmlPlugin as _HtmlPlugin } from '../../html';
import { wrapProjectedTransaction } from '../../view/editor-view';

export {
  getEditorReadOnlyState,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../../core';
export { CollabHistoryPlugin as HistoryPlugin } from '../../history';

function initialChildren(kit: ReturnType<typeof _createCoreKit>) {
  const root = kit.schemaConfig?.root;
  const count = kit.schema.rootMin ?? 1;
  const rule = isPlainRecord(root) ? root : {};
  const seed = isPlainRecord(rule.default) ? rule.default : {};
  let { allowed } = rule;
  while (
    isPlainRecord(allowed) &&
    allowed.kind === 'not' &&
    isPlainRecord(allowed.rule) &&
    allowed.rule.kind === 'not'
  ) {
    allowed = allowed.rule.rule;
  }
  const target =
    seed.type ??
    (isPlainRecord(allowed)
      ? (allowed.type ??
        (Array.isArray(allowed.types) ? allowed.types[0] : undefined))
      : undefined);
  const type =
    typeof target === 'string'
      ? (kit.pluginsByKey.get(target)?.elementType ?? target)
      : 'paragraph';
  const prefix = kit.schema.rootConstraint?.prefix ?? [];
  return Array.from({ length: count }, (_, index) => {
    const slot = prefix[index];
    return kit.schema.create(
      slot?.type ?? type,
      slot?.properties ??
        (isPlainRecord(seed.properties) ? seed.properties : {})
    );
  });
}

function checkInitialFields(input: unknown) {
  if (!isPlainRecord(input)) return;
  if ('children' in input) {
    for (const [key, descriptor] of Object.entries(
      Object.getOwnPropertyDescriptors(input)
    )) {
      if (
        key === 'children' &&
        descriptor.enumerable &&
        isSnapshotReader(descriptor.get)
      ) {
        continue;
      }
      if (
        key === 'metadata' &&
        !descriptor.enumerable &&
        'value' in descriptor &&
        descriptor.value !== undefined &&
        descriptor.value ===
          Object.getOwnPropertyDescriptor(input, 'meta')?.value
      ) {
        continue;
      }
      if (!descriptor.enumerable || !('value' in descriptor)) {
        throw new TypeError(
          'Plate initialValue must encode to JSON-compatible data.'
        );
      }
      if (key === 'selection') {
        throw new TypeError(
          'Plate initialValue field "selection" is not supported. Pass the initialSelection option instead.'
        );
      }
      if (key === 'document') {
        throw new TypeError(
          'Plate initialValue field "document" is not supported.'
        );
      }
    }
  } else if (
    'document' in input &&
    'schema' in input &&
    !isStoredSchemaIdentity(input.schema)
  ) {
    throw new TypeError('Persisted document schema is not a schema identity.');
  }
}

function fitSelection(editor: Editor, input: unknown) {
  if (!isSafeStructuredValue(input, 64, 100_000, false)) {
    throw new TypeError(
      'editor selection must encode to JSON-compatible data.'
    );
  }
  const kind = isPlainRecord(input) ? input.kind : undefined;
  if (!isValidSelectionValue(input)) {
    if (kind === 'node') throw new TypeError('Invalid node editor selection.');
    if (kind === 'text') throw new TypeError('Invalid text editor selection.');
    throw new TypeError('Invalid editor selection.');
  }
  if (!input || !('anchor' in input)) return input;
  if (input.anchor.root !== input.focus.root) {
    throw new TypeError('Cannot target multiple editor roots in one range.');
  }
  const root = SelectionApi.root(input);
  const doc = editor.read.value();
  if (root && root !== 'main' && !Object.hasOwn(doc.roots ?? {}, root)) {
    if (root in Object.prototype) {
      throw new TypeError('Invalid text editor selection.');
    }
    throw new TypeError(
      'Initial selection cannot be mapped through schema fitting.'
    );
  }
  const fit = (point: Point) => {
    const node = getNodeAtDoc(
      doc,
      point.path,
      root === 'main' ? undefined : root
    );
    if (node && isTextNode(node)) {
      return { ...point, offset: Math.min(point.offset, node.text.length) };
    }
    return editor.read.points.start(point.path, root);
  };
  const anchor = fit(input.anchor);
  const focus = fit(input.focus);
  return anchor && focus ? { ...input, anchor, focus } : null;
}

const assertClosedSchemaElementsMatch = (
  doc: DocumentValue | readonly Descendant[],
  kit: ReturnType<typeof _createCoreKit>,
  targetSchema: import('../../core').SchemaIdentityConfig | undefined
): void => {
  const closed = targetSchema?.unknown === 'reject';
  if (!closed && (targetSchema?.unknown || !kit.pluginsByKey.has('override'))) {
    return;
  }
  const checkNodes = (
    nodes: readonly Descendant[],
    parent: readonly number[] = [],
    root: string | null = null
  ) => {
    for (const [index, node] of nodes.entries()) {
      if (!isElementNode(node)) continue;
      if (
        (closed || node.type !== 'paragraph') &&
        !kit.schema.element(node.type)
      ) {
        const path = [...parent, index];
        const hint =
          node.type === 'p'
            ? ' Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).'
            : node.type === 'paragraph'
              ? ' Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.'
              : '';
        const message = `Unknown editor element type "${node.type}" at [${path.join(',')}].${hint}`;
        throw new EditorSchemaValidationError(
          `Persisted document does not match current schema: ${message}`,
          [
            {
              code: 'unknown-element',
              message,
              nodeType: node.type,
              path,
              root,
            },
          ]
        );
      }
      if (node.children.length > 0) {
        checkNodes(node.children, [...parent, index], root);
      }
    }
  };
  if (Array.isArray(doc)) {
    checkNodes(doc);
    return;
  }
  const docVal = doc as DocumentValue;
  checkNodes(docVal.children);
  if (docVal.roots) {
    for (const [root, rootNodes] of Object.entries(docVal.roots)) {
      if (Array.isArray(rootNodes)) checkNodes(rootNodes, [], root);
    }
  }
};

const normalizeInitialDocValue = (
  raw: unknown
): DocumentValue | readonly Descendant[] | undefined =>
  raw &&
  typeof raw === 'object' &&
  !Array.isArray(raw) &&
  'document' in raw &&
  (raw as { document?: unknown }).document
    ? (raw as { document: DocumentValue }).document
    : (raw as DocumentValue | readonly Descendant[] | undefined);

const _ElementIdStampPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    key: '__elementIdStamp',
    options: elementIdServices,
  });

const TX_COMMAND_HANDLER = Symbol.for('platejs.txCommand');

export function dispatchTransactionCommand(
  editor: Editor,
  tx: Transaction,
  cmd: unknown,
  rawInput?: unknown
): boolean {
  const cmdName =
    typeof cmd === 'string'
      ? cmd
      : isPlainRecord(cmd)
        ? (cmd.key ?? cmd.name)
        : undefined;
  if (typeof cmdName !== 'string') return false;
  if (!cmdName) return false;

  const pluginsOrdered = editor.kit?.pluginsOrdered ?? [];
  for (const entry of pluginsOrdered) {
    const inst = editor.plugin(entry.handle);
    const apiBag = inst?.api as unknown as
      | Readonly<{
          readonly [TX_COMMAND_HANDLER]?: (
            tx: Transaction,
            name: string,
            input?: unknown
          ) => boolean | undefined;
        }>
      | undefined;
    const handler = apiBag?.[TX_COMMAND_HANDLER];
    if (typeof handler === 'function') {
      const handled = handler(tx, cmdName, rawInput);
      if (handled !== undefined) return handled;
    }
  }

  const input = (rawInput ?? {}) as Readonly<Record<string, unknown>>;
  switch (cmdName) {
    case 'addMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.add(key, input.value ?? true);
      return true;
    }
    case 'insertBreak':
    case 'deleteSlice':
    case 'delete': {
      const execute = (resolved: unknown) => {
        const options = isPlainRecord(resolved) ? resolved : input;
        if (cmdName === 'insertBreak') tx.break.insert(options);
        else if (cmdName === 'deleteSlice') tx.slice.delete(options);
        else if (options.direction === 'forward' || options.reverse === false) {
          tx.text.deleteForward(options);
        } else tx.text.deleteBackward(options);
        return true;
      };
      const runtime = getEditorPluginRuntime(editor);
      return runtime
        ? runNormalizedCommandMiddleware(
            runtime.runWithCommandMiddleware,
            cmdName,
            input,
            execute,
            editor
          )
        : execute(input);
    }
    case 'insertData': {
      tx.tags.add('paste');
      return Boolean(editor.update.command(cmdName, rawInput));
    }
    case 'insertText': {
      const text = typeof input.text === 'string' ? input.text : '';
      const opts =
        input.options && typeof input.options === 'object'
          ? (input.options as Record<string, unknown>)
          : undefined;
      if (editor.kit.inputRules.length) editor.update.text.insert(text, opts);
      else tx.text.insert(text, opts);
      return true;
    }
    case 'removeMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.remove(key);
      return true;
    }
    case 'replaceSlice': {
      const replace = (value: unknown) => {
        if (
          !value ||
          typeof value !== 'object' ||
          !('slice' in value) ||
          value.slice === undefined
        ) {
          return false;
        }
        tx.slice.replace(value.slice, value);
        return true;
      };
      const runtime = getEditorPluginRuntime(editor);
      return runtime
        ? runtime.runWithCommandMiddleware(cmdName, input, replace, editor)
        : replace(input);
    }
    case 'toggleMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.toggle(key, input.value ?? true);
      return true;
    }
    default: {
      const runtime = getEditorPluginRuntime(editor);
      return (
        runtime?.runWithCommandMiddleware(
          cmdName,
          input,
          () => false,
          editor
        ) ?? false
      );
    }
  }
}

function bindTransactionCommandProxy(editor: Editor): void {
  const wrapTx = (rawTx: Transaction): Transaction =>
    new Proxy(rawTx, {
      get(target, prop, receiver) {
        if (prop === 'command') {
          return (cmd: unknown, input?: unknown) =>
            dispatchTransactionCommand(
              getActiveViewCaretActor(editor),
              receiver,
              cmd,
              input
            );
        }
        return Reflect.get(target, prop, receiver);
      },
    });

  const origTx = editor.tx;
  const wrappedTx: Editor['tx'] = (fn, meta) =>
    origTx((rawTx) => fn(wrapTx(rawTx)), meta);
  Object.defineProperty(editor, 'tx', {
    configurable: true,
    enumerable: true,
    value: wrappedTx,
    writable: true,
  });
  const origUpdateDesc = Object.getOwnPropertyDescriptor(editor, 'update');
  let wrappedUpdateCache: Editor['update'] | null = null;
  Object.defineProperty(editor, 'update', {
    configurable: true,
    enumerable: true,
    get() {
      if (wrappedUpdateCache) return wrappedUpdateCache;
      const origUpdate = (
        origUpdateDesc?.get
          ? origUpdateDesc.get.call(editor)
          : origUpdateDesc?.value
      ) as Editor['update'];
      wrappedUpdateCache = new Proxy(origUpdate, {
        apply(fn, thisArg, args) {
          const nextArgs = args.map((arg) =>
            typeof arg === 'function'
              ? (rawTx: Transaction, context: unknown) =>
                  Reflect.apply(arg, undefined, [wrapTx(rawTx), context])
              : arg
          );
          return Reflect.apply(
            fn as (...a: unknown[]) => unknown,
            thisArg,
            nextArgs
          );
        },
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver);
          if (prop === 'result' && typeof val === 'function') {
            return (...args: unknown[]) => {
              const nextArgs = args.map((arg) =>
                typeof arg === 'function'
                  ? (rawTx: Transaction) =>
                      (arg as (tx: Transaction) => unknown)(wrapTx(rawTx))
                  : arg
              );
              return (val as (...a: unknown[]) => unknown).apply(
                target,
                nextArgs
              );
            };
          }
          return val;
        },
      });
      return wrappedUpdateCache;
    },
  });
}

type InstalledApi<P> = P extends { readonly handle: infer H }
  ? InstalledApi<H>
  : P extends { readonly of: (editor: any) => { readonly api: infer A } }
    ? A
    : never;

type Dependencies<P> =
  | (P extends { readonly dependencies: ReadonlyArray<infer D> } ? D : never)
  | (P extends {
      readonly __pluginConfig?: {
        readonly dependencies: ReadonlyArray<infer D>;
      };
    }
      ? D
      : never);
type ApiFields<A> = { [K in keyof A as string extends K ? never : K]: A[K] };
type ApiName<H> = H extends { readonly key: infer K extends string }
  ? string extends K
    ? never
    : keyof ApiFields<InstalledApi<H>> extends never
      ? never
      : K
  : never;
/** Editor API namespaces contributed by the installed handles. */
export type EditorWithPlugins<P extends readonly unknown[]> = Omit<
  Editor,
  'api'
> & {
  readonly api: {
    [
      K in keyof Editor['api'] as string extends K ? never : K
    ]: Editor['api'][K];
  } & {
    readonly [
      H in P[number] | Dependencies<P[number]> as ApiName<H>
    ]: InstalledApi<H>;
  };
};
export function createEditor<const P extends readonly unknown[]>(options: {
  readonly plugins: P;
  readonly [key: string]: unknown;
}): EditorWithPlugins<P>;
/** Creates a headless Plate editor instance configured with plugins and initial content. */
export function createEditor(
  kitOrOptions?: any,
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly lifecycleErrorSink?: (error: unknown) => void;
    readonly readOnly?: boolean;
    readonly schema?: import('../../core').SchemaIdentityConfig;
    readonly unknownRecords?: 'omit' | 'reject';
    readonly userId?: string;
  }
): Editor;
export function createEditor(
  kitOrOptions: any = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly lifecycleErrorSink?: (error: unknown) => void;
    readonly readOnly?: boolean;
    readonly schema?: import('../../core').SchemaIdentityConfig;
    readonly unknownRecords?: 'omit' | 'reject';
    readonly userId?: string;
  }
): Editor {
  const isKit =
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions;
  const o = (isKit ? opts : kitOrOptions) as
    | {
        readonly history?: boolean | HistoryOptions;
        readonly id?: string;
        readonly initialSelection?: CoreSelection | 'start' | 'end' | null;
        readonly maxLength?: number;
        readonly initialValue?:
          | DocumentValue
          | readonly Descendant[]
          | { readonly document: DocumentValue }
          | ((ctx: {
              readonly editor: Editor;
              readonly schema: CompiledSchema;
            }) => unknown);
        readonly lifecycleErrorSink?: (error: unknown) => void;
        readonly plugins?: readonly AnyPlugin[];
        readonly readOnly?: boolean;
        readonly schema?: import('../../core').SchemaIdentityConfig;
        readonly selection?: CoreSelection | null;
        readonly unknownRecords?: 'omit' | 'reject';
        readonly userId?: string;
        readonly value?: DocumentValue | readonly Descendant[];
      }
    | undefined;
  if (!isKit && o) {
    for (const key of [
      'editor',
      'enabled',
      'shouldNormalizeEditor',
      'skipInitialization',
    ]) {
      if (key in o) throw new TypeError(`Unknown editor option "${key}".`);
    }
    if ('value' in o && 'initialValue' in o) {
      throw new TypeError(
        'Unknown editor option "value". Use "initialValue" to set the document.'
      );
    }
    if (o.schema) {
      if ((o.schema.id === undefined) !== (o.schema.version === undefined)) {
        throw new TypeError(
          'Editor schema lineage requires both id and version.'
        );
      }
      const { root } = o.schema;
      if (
        root !== undefined &&
        (!isPlainRecord(root) ||
          (!(
            Array.isArray(root.prefix) &&
            root.prefix.length &&
            root.min === undefined
          ) &&
            (!Number.isSafeInteger(root.min) || Number(root.min) < 1)))
      ) {
        throw new TypeError(
          'Editor application schema root min must be a positive integer.'
        );
      }
    }
  }
  const init = isKit ? initialValue : (o?.value ?? o?.initialValue);
  const rawInit = typeof init === 'function' ? undefined : init;
  const kit = isKit
    ? kitOrOptions
    : (() => {
        const basePlugins = o?.plugins ?? [];
        const hasExplicitHistory = basePlugins.some((p: any) => {
          const key = p?.handle?.key ?? p?.key;
          return key === 'history';
        });
        const hasExplicitHtml = basePlugins.some((p: any) => {
          const key = p?.handle?.key ?? p?.key;
          return key === 'html';
        });
        const hasElementIdStamp = basePlugins.some((p: any) => {
          const key = p?.handle?.key ?? p?.key;
          return key === '__elementIdStamp';
        });
        const pluginsWithHistory =
          o?.history === false || hasExplicitHistory
            ? basePlugins
            : [
                ...basePlugins,
                o?.history && typeof o.history === 'object'
                  ? _HistoryPlugin.configure(o.history)
                  : _HistoryPlugin,
              ];
        const pluginsWithHtml = hasExplicitHtml
          ? pluginsWithHistory
          : [...pluginsWithHistory, _HtmlPlugin];
        const finalPlugins = hasElementIdStamp
          ? pluginsWithHtml
          : [...pluginsWithHtml, _ElementIdStampPlugin];
        return _createCoreKit(finalPlugins, {
          schema: o?.schema,
          surfaces: StandardSurfacesPlugin.spec.surfaces,
        });
      })();
  assertAuthoringKit(kit);
  checkInitialFields(rawInit);
  assertEnvelopeSchema(rawInit, kit.schema.identity());
  let rawInitialDoc = normalizeInitialDocValue(rawInit) ?? initialChildren(kit);
  if (Array.isArray(rawInitialDoc)) {
    if (!rawInitialDoc.length && kit.schema.rootMin !== 0) {
      throw new TypeError(
        'initialValue must contain at least one primary-root element'
      );
    }
    if (
      rawInitialDoc.length &&
      isTextNode(rawInitialDoc[0]) &&
      rawInitialDoc.every(isTextNode)
    ) {
      rawInitialDoc = [{ type: 'paragraph', children: rawInitialDoc }];
    }
  }
  if (Array.isArray(rawInitialDoc) && rawInitialDoc.length === 0) {
    rawInitialDoc = { children: [] };
  }
  assertClosedSchemaElementsMatch(rawInitialDoc, kit, o?.schema);
  const editor = _createCoreEditor(kit, rawInitialDoc, {
    projectTransaction: wrapProjectedTransaction,
    ...(isKit && !kit.surfaces.editor
      ? { overrides: [StandardSurfacesPlugin.configure({})] }
      : {}),
    ...(o?.id ? { id: o?.id } : {}),
    ...(o?.maxLength !== undefined ? { maxLength: o?.maxLength } : {}),
    ...(o?.lifecycleErrorSink
      ? { lifecycleErrorSink: o?.lifecycleErrorSink }
      : {}),
    ...(isKit && o?.schema ? { schema: o?.schema } : {}),
    ...(o?.unknownRecords ? { unknownRecords: o?.unknownRecords } : {}),
    ...(o?.userId ? { userId: o?.userId } : {}),
  });
  const initTxOpts = { origin: 'editor:init', save: false } as const;
  if (typeof init === 'function') {
    const rawFnDoc = normalizeInitialDocValue(
      init({ editor, schema: editor.kit.schema })
    );
    if (rawFnDoc !== undefined) {
      editor.tx((t) => t.value.replace(rawFnDoc), initTxOpts);
    }
  }
  const envelopeSelection =
    rawInit &&
    typeof rawInit === 'object' &&
    !Array.isArray(rawInit) &&
    'document' in rawInit &&
    'selection' in rawInit
      ? (
          rawInit as Readonly<{
            selection?: import('../../core').Selection | null;
          }>
        ).selection
      : undefined;
  const initSel = isKit
    ? undefined
    : o?.initialSelection !== undefined
      ? o.initialSelection
      : o?.selection !== undefined
        ? o.selection
        : envelopeSelection;
  if (initSel === 'start' || initSel === 'end') {
    const point = editor.read.points[initSel]([]);
    if (point) {
      editor.tx(
        (t) => t.setSelection({ kind: 'text', anchor: point, focus: point }),
        initTxOpts
      );
    }
  } else if (initSel !== undefined) {
    const fitted = fitSelection(editor, initSel);
    editor.tx((t) => {
      const runtime = getEditorPluginRuntime(editor);
      if (runtime?.hasCommandMiddleware('initializeSelection')) {
        runtime.runWithCommandMiddleware('initializeSelection', fitted, () =>
          t.setSelection(fitted)
        );
      } else t.setSelection(fitted);
    }, initTxOpts);
  }
  if (o?.readOnly !== undefined) setEditorReadOnly(editor, o.readOnly);
  bindTransactionCommandProxy(editor);
  const apiDom = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: {
          reveal?: (target?: unknown, options?: unknown) => boolean;
        };
      };
    }
  ).api?.dom;
  if (apiDom && typeof apiDom.reveal === 'function') {
    const baseReveal = apiDom.reveal.bind(apiDom);
    apiDom.reveal = (targetArg?: unknown, revealOpts?: unknown): boolean => {
      let revealedByPlugin = false;
      for (const entry of editor.kit.pluginsOrdered) {
        const contribs = entry.handle.spec.contributions;
        if (!Array.isArray(contribs)) continue;
        for (const item of contribs) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as {
            readonly point?: { readonly id?: unknown };
            readonly value?: unknown;
          };
          if (
            rec.point?.id === 'dom.revealTarget' &&
            typeof rec.value === 'function'
          ) {
            try {
              const res = (
                rec.value as (viewEditor: Editor, target: unknown) => unknown
              )(editor, targetArg);
              if (res === true) revealedByPlugin = true;
            } catch {
              // Ignore failing reveal contribution
            }
          }
        }
      }
      const domRevealed = baseReveal(targetArg, revealOpts);
      return revealedByPlugin || domRevealed;
    };
  }
  return editor;
}

/** Normalizes a plugin key or specification object into a canonical spec record. */
export function normalizePluginSpecInput(
  specOrKey: any,
  maybeSpec?: any
): Record<string, unknown> {
  if (typeof specOrKey === 'string') return { ...maybeSpec, key: specOrKey };
  if (
    specOrKey &&
    typeof specOrKey === 'object' &&
    !('key' in specOrKey) &&
    typeof specOrKey.name === 'string'
  ) {
    const { name, ...rest } = specOrKey as Record<string, unknown>;
    return { ...rest, key: name };
  }
  return specOrKey;
}

/** Returns the underlying runtime editor, throwing if called on a lensed view. */
export const getEditorRuntimeOwner = (editor: Editor): Editor => {
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const internals = EDITOR_INTERNALS.get(cur);
    const lensedScope = internals
      ?.getViewScopeChain?.()
      ?.find((s) => Boolean(s.lens));
    if (lensedScope?.lens) {
      throw (
        lensedScope.lens.createLensError?.(
          'Cannot access underlying runtime owner of a lensed EditorView',
          'LENS_OWNER_ESCAPE'
        ) ??
        new Error(
          'Cannot access underlying runtime owner of a lensed EditorView'
        )
      );
    }
    const parent =
      internals?.parentEditor ??
      ((cur as { readonly editor?: unknown }).editor as Editor | undefined);
    if (
      parent &&
      typeof parent === 'object' &&
      parent !== cur &&
      typeof (parent as { readonly getPort?: unknown }).getPort === 'function'
    ) {
      cur = parent;
    } else {
      break;
    }
  }
  return cur;
};
