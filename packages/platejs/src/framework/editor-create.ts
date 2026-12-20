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
} from '../core';
import { assertAuthoringKit } from '../core/authoring-kit';
import { isSnapshotReader } from '../core/chunk-list';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { elementIdServices } from '../core/element-ids';
import {
  assertEnvelopeSchema,
  isStoredSchemaIdentity,
} from '../core/persistence';
import { StandardSurfacesPlugin } from '../core/standard-surfaces';
import {
  isPlainRecord,
  isSafeStructuredValue,
  isValidSelectionValue,
} from '../core/step-validate';
import { getActiveViewCaretActor } from '../core/view-carets';
import {
  type HistoryOptions,
  HistoryPlugin as _HistoryPlugin,
} from '../history';
import { dispatchTransactionCommand } from './editor-commands';

export {
  getEditorReadOnlyState,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../core';
export { CollabHistoryPlugin as HistoryPlugin } from '../history';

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
  targetSchema: import('../core').SchemaIdentityConfig | undefined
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
/**
 * Creates an editor with standard reads, commands and linear undo. Install
 * HtmlPlugin for HTML conversion and HistoryPlugin for rebasing or replaying effects.
 */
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
    readonly schema?: import('../core').SchemaIdentityConfig;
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
    readonly schema?: import('../core').SchemaIdentityConfig;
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
        readonly schema?: import('../core').SchemaIdentityConfig;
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
        const finalPlugins = [...basePlugins];
        const installed = (key: string) =>
          basePlugins.some((p) => p?.key === key);
        if (o?.history !== false && !installed('history')) {
          finalPlugins.push(
            typeof o?.history === 'object'
              ? _HistoryPlugin.configure(o.history)
              : _HistoryPlugin
          );
        }
        if (!installed('__elementIdStamp')) {
          finalPlugins.push(_ElementIdStampPlugin);
        }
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
            selection?: import('../core').Selection | null;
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
  const controls = EDITOR_INTERNALS.get(editor);
  if (controls) {
    controls.dispatchCommand = (tx, command, input) =>
      dispatchTransactionCommand(
        getActiveViewCaretActor(editor),
        tx,
        command,
        input
      );
  }
  return editor;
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
