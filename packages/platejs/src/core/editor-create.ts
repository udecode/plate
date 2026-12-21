import { assertAuthoringKit } from './authoring-kit';
import { isSnapshotReader } from './chunk-list';
import { isSafeObjectKey } from './clone';
import { EDITOR_INTERNALS } from './commit-pipeline';
import { definePlugin as _defineCorePlugin } from './define-plugin';
import {
  createEditor as _createCoreEditor,
  type Editor,
  setEditorReadOnly,
} from './editor';
import { dispatchTransactionCommand } from './editor-commands';
import { getEditorPluginRuntime } from './editor-plugins';
import { elementIdServices } from './element-ids';
import {
  assertEnvelopeSchema,
  isStoredSchemaIdentity,
  validateSharedStateRecords,
} from './persistence';
import { isFunction, isObj } from './plugin-utils';
import { type AnyPlugin, createKit as _createCoreKit } from './plugins';
import { type CompiledSchema, EditorSchemaValidationError } from './schema';
import { resolveSelectionRoot } from './selection-root';
import { StandardSurfacesPlugin } from './standard-surfaces';
import { isPlainRecord, isValidSelectionValue } from './step-validate';
import { getNodeAtDoc } from './steps';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Point,
  type Selection as CoreSelection,
} from './types';
import { getActiveViewCaretActor } from './view-carets';

export {
  getEditorReadOnlyState,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from './editor';

function initialChildren(kit: ReturnType<typeof _createCoreKit>) {
  const rule = isPlainRecord(kit.schemaConfig?.root)
    ? kit.schemaConfig.root
    : {};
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
  const seedProps = isPlainRecord(seed.properties) ? seed.properties : {};
  return Array.from({ length: kit.schema.rootMin ?? 1 }, (_, i) =>
    kit.schema.create(
      prefix[i]?.type ?? type,
      prefix[i]?.properties ?? seedProps
    )
  );
}

function checkInitialFields(input: unknown) {
  if (!isPlainRecord(input)) return;
  if ('children' in input) {
    for (const [key, d] of Object.entries(
      Object.getOwnPropertyDescriptors(input)
    )) {
      if (
        (key === 'children' && d.enumerable && isSnapshotReader(d.get)) ||
        (key === 'metadata' &&
          !d.enumerable &&
          'value' in d &&
          d.value !== undefined &&
          d.value === Object.getOwnPropertyDescriptor(input, 'meta')?.value)
      ) {
        continue;
      }
      if (!d.enumerable || !('value' in d)) {
        throw new TypeError(
          'Plate initialValue must encode to JSON-compatible data.'
        );
      }
      if (key === 'selection' || key === 'document') {
        throw new TypeError(
          `Plate initialValue field "${key}" is not supported.${key === 'selection' ? ' Pass the initialSelection option instead.' : ''}`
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

const isSafeJson = (v: unknown, d = 0): boolean =>
  d <= 64 &&
  (v == null ||
    typeof v === 'boolean' ||
    typeof v === 'string' ||
    (typeof v === 'number'
      ? Number.isFinite(v)
      : typeof v === 'object' &&
        (Array.isArray(v)
          ? v.every((x, i) => Object.hasOwn(v, i) && isSafeJson(x, d + 1))
          : isPlainRecord(v) &&
            Object.keys(v).every(
              (k) => isSafeObjectKey(k) && isSafeJson(v[k], d + 1)
            ))));

function fitSelection(editor: Editor, input: unknown) {
  if (!isSafeJson(input)) {
    throw new TypeError(
      'editor selection must encode to JSON-compatible data.'
    );
  }
  if (!isValidSelectionValue(input)) {
    const kind = isPlainRecord(input) ? input.kind : undefined;
    throw new TypeError(
      `Invalid ${kind === 'node' || kind === 'text' ? `${kind} ` : ''}editor selection.`
    );
  }
  if (!input || !('anchor' in input)) return input;
  if (input.anchor.root !== input.focus.root) {
    throw new TypeError('Cannot target multiple editor roots in one range.');
  }
  const root = resolveSelectionRoot(input);
  const doc = editor.read.value();
  if (root && root !== 'main' && !Object.hasOwn(doc.roots ?? {}, root)) {
    throw new TypeError(
      root in Object.prototype
        ? 'Invalid text editor selection.'
        : 'Initial selection cannot be mapped through schema fitting.'
    );
  }
  const fit = (pt: Point) => {
    const node = getNodeAtDoc(doc, pt.path, root === 'main' ? undefined : root);
    return isTextNode(node)
      ? { ...pt, offset: Math.min(pt.offset, node.text.length) }
      : editor.read.points.start(pt.path, root);
  };
  const anchor = fit(input.anchor);
  const focus = fit(input.focus);
  return anchor && focus ? { ...input, anchor, focus } : null;
}

const assertClosedSchemaElementsMatch = (
  doc: DocumentValue | readonly Descendant[],
  kit: ReturnType<typeof _createCoreKit>,
  targetSchema: import('./index').SchemaIdentityConfig | undefined
): void => {
  const closed = targetSchema?.unknown === 'reject';
  if (!closed && (targetSchema?.unknown || !kit.pluginsByKey.has('override'))) {
    return;
  }
  const check = (
    nodes: readonly Descendant[],
    parent: readonly number[] = [],
    root: string | null = null
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...parent, i];
      if (
        (closed || node.type !== 'paragraph') &&
        !kit.schema.element(node.type)
      ) {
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
      if (node.children.length) check(node.children, path, root);
    }
  };
  if (Array.isArray(doc)) {
    check(doc);
    return;
  }
  check((doc as DocumentValue).children);
  for (const [root, rootNodes] of Object.entries(
    (doc as DocumentValue).roots ?? {}
  )) {
    if (Array.isArray(rootNodes)) check(rootNodes, [], root);
  }
};

type InitialDocument = DocumentValue | readonly Descendant[];
type EditorOptions = {
  readonly id?: string;
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly readOnly?: boolean;
  readonly schema?: import('./index').SchemaIdentityConfig;
  readonly unknownRecords?: 'omit' | 'reject';
  readonly userId?: string;
};

const isEnvelope = (
  raw: unknown
): raw is { document: unknown; selection?: unknown } =>
  isObj(raw) && !Array.isArray(raw) && 'document' in raw;

const normalizeInitialDocValue = (raw: unknown) =>
  (isEnvelope(raw) && raw.document ? raw.document : raw) as
    | InitialDocument
    | undefined;

const _ElementIdStampPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    key: '__elementIdStamp',
    options: elementIdServices,
  });

const UNKNOWN_OPT_KEYS =
  'editor enabled shouldNormalizeEditor skipInitialization'.split(' ');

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
  readonly api: ApiFields<Editor['api']> & {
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
  initialValue?: InitialDocument,
  opts?: EditorOptions
): Editor;
export function createEditor(
  kitOrOptions: any = {},
  initialValue?: InitialDocument,
  opts?: EditorOptions
): Editor {
  const isKit = isObj(kitOrOptions) && 'pluginsOrdered' in kitOrOptions;
  const o = (isKit ? opts : kitOrOptions) as
    | (EditorOptions & {
        readonly defaultHistoryPlugin?: AnyPlugin;
        readonly history?: boolean | Record<string, unknown>;
        readonly initialSelection?: CoreSelection | 'start' | 'end' | null;
        readonly initialValue?:
          | InitialDocument
          | { readonly document: DocumentValue }
          | ((ctx: {
              readonly editor: Editor;
              readonly schema: CompiledSchema;
            }) => unknown);
        readonly maxLength?: number;
        readonly plugins?: readonly AnyPlugin[];
        readonly selection?: CoreSelection | null;
        readonly value?: InitialDocument;
      })
    | undefined;
  if (!isKit && o) {
    for (const key of UNKNOWN_OPT_KEYS) {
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
  let kit = kitOrOptions;
  if (!isKit) {
    const base = o?.plugins ?? [];
    const finalPlugins = [...base];
    const has = (k: string) => base.some((p) => p?.key === k);
    const defaultHistoryPlugin =
      o?.defaultHistoryPlugin ??
      (opts as { readonly defaultHistoryPlugin?: AnyPlugin } | undefined)
        ?.defaultHistoryPlugin;
    if (o?.history !== false && !has('history') && defaultHistoryPlugin) {
      finalPlugins.push(
        typeof o?.history === 'object' &&
          'configure' in defaultHistoryPlugin &&
          typeof defaultHistoryPlugin.configure === 'function'
          ? defaultHistoryPlugin.configure(o.history)
          : defaultHistoryPlugin
      );
    }
    if (!has('__elementIdStamp')) finalPlugins.push(_ElementIdStampPlugin);
    kit = _createCoreKit(finalPlugins, {
      schema: o?.schema,
      surfaces: StandardSurfacesPlugin.spec.surfaces,
    });
  }
  assertAuthoringKit(kit);
  checkInitialFields(rawInit);
  assertEnvelopeSchema(rawInit, kit.schema.identity());
  let rawInitialDoc = normalizeInitialDocValue(rawInit) ?? initialChildren(kit);
  if (isObj(rawInitialDoc) && !Array.isArray(rawInitialDoc)) {
    validateSharedStateRecords(rawInitialDoc.records);
  }
  if (Array.isArray(rawInitialDoc)) {
    if (!rawInitialDoc.length) {
      if (kit.schema.rootMin !== 0) {
        throw new TypeError(
          'initialValue must contain at least one primary-root element'
        );
      }
      rawInitialDoc = { children: [] };
    } else if (rawInitialDoc.every(isTextNode)) {
      rawInitialDoc = [{ children: rawInitialDoc, type: 'paragraph' }];
    }
  }
  assertClosedSchemaElementsMatch(rawInitialDoc, kit, o?.schema);
  const editor = _createCoreEditor(kit, rawInitialDoc, {
    ...(isKit && !kit.surfaces.editor
      ? { overrides: [StandardSurfacesPlugin.configure({})] }
      : {}),
    id: o?.id || undefined,
    lifecycleErrorSink: o?.lifecycleErrorSink || undefined,
    maxLength: o?.maxLength,
    schema: isKit ? o?.schema || undefined : undefined,
    unknownRecords: o?.unknownRecords || undefined,
    userId: o?.userId || undefined,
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
  const initSel = isKit
    ? undefined
    : o?.initialSelection !== undefined
      ? o.initialSelection
      : o?.selection !== undefined
        ? o.selection
        : isEnvelope(rawInit)
          ? rawInit.selection
          : undefined;
  if (initSel === 'start' || initSel === 'end') {
    const point = editor.read.points[initSel]([]);
    if (point) {
      editor.tx(
        (t) => t.setSelection({ anchor: point, focus: point, kind: 'text' }),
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
    const lensed = internals
      ?.getViewScopeChain?.()
      ?.find((s) => Boolean(s.lens));
    if (lensed?.lens) {
      const msg =
        'Cannot access underlying runtime owner of a lensed EditorView';
      throw (
        lensed.lens.createLensError?.(msg, 'LENS_OWNER_ESCAPE') ??
        new Error(msg)
      );
    }
    const parent =
      internals?.parentEditor ??
      ((cur as { readonly editor?: unknown }).editor as Editor | undefined);
    if (isObj(parent) && parent !== cur && isFunction(parent.getPort)) {
      cur = parent as Editor;
    } else break;
  }
  return cur;
};
