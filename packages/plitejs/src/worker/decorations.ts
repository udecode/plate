import { canonicalJsonString } from '../core/canonical-digest';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getOwnerCompositionScope, isOwnerComposing } from '../core/view-state';
import type {
  Decoration,
  DecorationRefresh,
  DecorationSource,
} from '../interfaces/decoration';
import type { Editor, NodeKey } from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import type { NodeEntry } from '../interfaces/node';
import type { Path } from '../interfaces/path';
import { getDefined } from '../internal/get-defined';
import {
  advanceOwnerDecorationsToRevision,
  decorationGeometryOf,
  decorationIntersectsComposingScope,
  type DecorationOwnerMap,
  type DecorationStep,
  mapRemoteDecorationThroughSteps,
} from './decorations-map';
import type {
  RemoteBlockReplaceDecoration,
  RemoteBlockWidgetDecoration,
  RemoteDecoration,
  RemoteInlineReplaceDecoration,
  RemoteInlineWidgetDecoration,
  RemoteWidgetDescriptor,
} from './types';

const EMPTY_DECORATIONS: readonly Decoration[] = Object.freeze([]);

const toRemoteDecoration = (dec: Decoration): RemoteDecoration | null => {
  if (dec.kind === 'widget') return null;

  if (dec.kind === 'replace') {
    if (dec.render !== undefined) return null;
    if (dec.block === true) {
      const result: RemoteBlockReplaceDecoration = {
        ...(dec.as === undefined ? {} : { as: dec.as }),
        ...(dec.attributes === undefined
          ? {}
          : { attributes: cloneValue(dec.attributes) }),
        block: true,
        from: [...dec.from],
        key: dec.key,
        kind: 'replace',
        ...(dec.root === undefined ? {} : { root: dec.root }),
        ...(dec.to === undefined ? {} : { to: [...dec.to] }),
      };

      return result;
    }

    const result: RemoteInlineReplaceDecoration = {
      ...(dec.attributes === undefined
        ? {}
        : { attributes: cloneValue(dec.attributes) }),
      ...(dec.block === undefined ? {} : { block: dec.block }),
      key: dec.key,
      kind: 'replace',
      range: cloneValue(dec.range),
    };

    return result;
  }

  return cloneValue(dec);
};

/**
 * Drive a standard `#5` `DecorationSource<TEditor, never>` headlessly on the
 * worker host, walking document entries and responding to `refresh({ nodeKeys })`
 * incrementally so `#31` `createDiagnosticDecorationSource` plugs straight in.
 *
 * @internal
 */
export const createHostDecorationSourceDriver = <
  TEditor extends Editor<any, any>,
>(
  options: Readonly<{
    editor: TEditor;
    onUpdate: (owner: string, decorations: readonly RemoteDecoration[]) => void;
    source: DecorationSource<TEditor>;
  }>
): Readonly<{
  dispose: () => void;
  refreshAll: () => void;
}> => {
  const { editor, onUpdate, source } = options;
  const entryCache = new Map<string, readonly RemoteDecoration[]>();
  let disposed = false;

  const collectEntries = (): Array<
    Readonly<{ entry: NodeEntry; entryKey: string; nodeKey: NodeKey | null }>
  > => {
    const doc = editor.read.value();
    const entries: Array<
      Readonly<{ entry: NodeEntry; entryKey: string; nodeKey: NodeKey | null }>
    > = [
      {
        entry: [doc as unknown as NodeEntry[0], []],
        entryKey: '__root__',
        nodeKey: null,
      },
    ];

    const walk = (nodes: readonly unknown[], basePath: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];

        if (!isElementNode(node as JsonNode)) continue;
        const path = [...basePath, i];
        const el = node as Element;
        const nodeKey = editor.key(el);

        entries.push({
          entry: [el, path],
          entryKey: String(nodeKey),
          nodeKey,
        });
        if (Array.isArray((node as JsonElementNode).children)) {
          walk((node as JsonElementNode).children, path);
        }
      }
    };

    walk(doc.children, []);

    return entries;
  };

  const emitCombined = () => {
    const combined: RemoteDecoration[] = [];
    const seen = new Set<string>();

    for (const list of entryCache.values()) {
      for (const dec of list) {
        if (seen.has(dec.key)) continue;
        seen.add(dec.key);
        combined.push(dec);
      }
    }

    onUpdate(source.id, combined);
  };

  const readEntries = (targetKeys: 'all' | ReadonlySet<NodeKey>) => {
    if (disposed) return;

    const entries = collectEntries();
    const liveKeys = new Set<string>();

    for (const item of entries) {
      liveKeys.add(item.entryKey);
      if (
        targetKeys !== 'all' &&
        item.nodeKey !== null &&
        !targetKeys.has(item.nodeKey)
      ) {
        continue;
      }
      const raw = source.read({ editor, entry: item.entry });
      const converted: RemoteDecoration[] = [];

      for (const dec of raw) {
        const remote = toRemoteDecoration(dec);

        if (remote) converted.push(remote);
      }

      if (converted.length > 0) {
        entryCache.set(item.entryKey, converted);
      } else {
        entryCache.delete(item.entryKey);
      }
    }

    for (const cachedKey of [...entryCache.keys()]) {
      if (!liveKeys.has(cachedKey)) {
        entryCache.delete(cachedKey);
      }
    }

    emitCombined();
  };

  const handleRefresh = (input: DecorationRefresh) => {
    if (disposed) return;
    if (input.clear) {
      entryCache.clear();
      emitCombined();
    } else if (input.nodeKeys === 'all') {
      readEntries('all');
    } else {
      readEntries(new Set(input.nodeKeys));
    }
  };

  const stopObserve = source.observe?.({
    editor,
    refresh: handleRefresh,
  });

  readEntries('all');

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      stopObserve?.();
      entryCache.clear();
    },
    refreshAll() {
      readEntries('all');
    },
  };
};

/**
 * Compile client-side remote decoration owners into a standard `#5`
 * `DecorationSource<TEditor, TWidget>` with per-top-block O(1) cached bucket
 * lookup (matching `<EditorRoot>`'s descendant-entry traversal while also
 * supporting root `[]` headless reads), per-decoration optimistic-tail
 * coordinate mapping, stable widget `value` token interning with eviction, and
 * active IME composing-block freeze.
 *
 * @internal
 */
export const createClientDecorationSource = <
  TEditor extends Editor<any, any>,
  TWidget,
>(
  options: Readonly<{
    getConfirmedRevision: () => number;
    getConfirmedStepsSince: (
      hostRevision: number
    ) => readonly DecorationStep[] | null;
    getOptimisticSteps: () => readonly DecorationStep[] | null;
    getOwners: () => ReadonlyMap<string, DecorationOwnerMap>;
    getOwnersEpoch: () => number;
    id: string;
    renderWidget?: (descriptor: RemoteWidgetDescriptor) => TWidget;
    subscribeRefresh: (listener: () => void) => () => void;
  }>
): DecorationSource<TEditor, TWidget> => {
  const widgetCache = new Map<
    string,
    Readonly<{ render: () => TWidget; token: string }>
  >();

  type CompiledFrame = Readonly<{
    all: ReadonlyArray<Decoration<TWidget>>;
    byRootAndTop: ReadonlyMap<string, ReadonlyArray<Decoration<TWidget>>>;
    composing: boolean;
    editorVersion: number;
    ownersEpoch: number;
  }>;

  let lastFrame: CompiledFrame | null = null;
  let frozenPreCompositionFrame: CompiledFrame | null = null;

  const getInternedWidget = (
    owner: string,
    key: string,
    widgetType: string,
    payload: RemoteWidgetDescriptor['payload'],
    liveWidgetKeys: Set<string>
  ): Readonly<{ render: () => TWidget; token: string }> | null => {
    if (!options.renderWidget) return null;

    const cacheKey = `${owner}\0${key}`;

    liveWidgetKeys.add(cacheKey);
    const token = `${owner}\0${key}\0${widgetType}\0${canonicalJsonString(payload ?? null)}`;
    const existing = widgetCache.get(cacheKey);

    if (existing && existing.token === token) return existing;

    const { renderWidget } = options;
    const descriptor: RemoteWidgetDescriptor = Object.freeze({
      key,
      owner,
      ...(payload === undefined ? {} : { payload }),
      widgetType,
    });
    const entry = Object.freeze({
      render: () => renderWidget(descriptor),
      token,
    });

    widgetCache.set(cacheKey, entry);

    return entry;
  };

  const compileFrame = (
    editor: TEditor,
    editorVersion: number,
    ownersEpoch: number,
    composing: boolean
  ): CompiledFrame => {
    const owners = options.getOwners();
    const ownerEditor = getEditorRuntimeOwner(editor);
    const scope = composing ? getOwnerCompositionScope(ownerEditor) : null;
    const liveDoc = editor.read.value() as unknown as JsonEditorValue;
    const stepsByRev = new Map<number, readonly DecorationStep[] | null>();
    const liveWidgetKeys = new Set<string>();
    const all: Array<Decoration<TWidget>> = [];
    const byRootAndTop = new Map<string, Array<Decoration<TWidget>>>();

    const pushCompiled = (
      root: string,
      topIndex: number,
      compiled: Decoration<TWidget>
    ) => {
      all.push(compiled);
      const bucketKey = `${root}\0${topIndex}`;
      let bucket = byRootAndTop.get(bucketKey);

      if (!bucket) {
        bucket = [];
        byRootAndTop.set(bucketKey, bucket);
      }
      bucket.push(compiled);
    };

    // Keep pre-composition decorations frozen on composing blocks so existing
    // DOM marks/widgets stay untouched until compositionend.
    if (composing && frozenPreCompositionFrame && scope) {
      for (const prevDec of frozenPreCompositionFrame.all) {
        if (
          decorationIntersectsComposingScope(
            prevDec,
            liveDoc,
            scope.blockIds,
            scope.root
          )
        ) {
          const geom = decorationGeometryOf(prevDec);

          pushCompiled(geom.root, geom.topIndex, prevDec);
        }
      }
    }

    const optimisticSteps = options.getOptimisticSteps();

    if (optimisticSteps !== null) {
      const confirmedRev = options.getConfirmedRevision();

      for (const [owner, ownerMap] of owners) {
        const atConfirmed = advanceOwnerDecorationsToRevision(
          ownerMap,
          confirmedRev,
          options.getConfirmedStepsSince,
          stepsByRev
        );

        for (const baseDec of atConfirmed.values()) {
          const mapped =
            optimisticSteps.length === 0
              ? baseDec
              : mapRemoteDecorationThroughSteps(baseDec, optimisticSteps);

          if (!mapped) continue;
          if (
            composing &&
            (!scope ||
              decorationIntersectsComposingScope(
                mapped,
                liveDoc,
                scope.blockIds,
                scope.root
              ))
          ) {
            continue;
          }

          const compiledKey = `${owner.length}:${owner}:${mapped.key}`;
          const kind = mapped.kind ?? 'mark';
          const geom = decorationGeometryOf(mapped);

          if (kind === 'mark' || kind === 'atomic' || kind === 'node') {
            pushCompiled(geom.root, geom.topIndex, {
              ...(mapped as Decoration<TWidget>),
              key: compiledKey,
            });
            continue;
          }

          if (kind === 'widget') {
            const widgetDec = mapped as
              | RemoteBlockWidgetDecoration
              | RemoteInlineWidgetDecoration;
            const interned = getInternedWidget(
              owner,
              widgetDec.key,
              widgetDec.widgetType,
              widgetDec.payload,
              liveWidgetKeys
            );

            if (!interned) continue;

            const { payload: _p, widgetType: _w, ...rest } = widgetDec;

            pushCompiled(geom.root, geom.topIndex, {
              ...rest,
              key: compiledKey,
              render: interned.render,
              value: interned.token,
            });
            continue;
          }

          if (kind === 'replace') {
            const replaceDec = mapped as
              | RemoteBlockReplaceDecoration
              | RemoteInlineReplaceDecoration;
            const interned =
              replaceDec.widgetType === undefined
                ? null
                : getInternedWidget(
                    owner,
                    replaceDec.key,
                    replaceDec.widgetType,
                    replaceDec.payload,
                    liveWidgetKeys
                  );

            if (replaceDec.widgetType !== undefined && !interned) continue;

            const { payload: _p, widgetType: _w, ...rest } = replaceDec;

            pushCompiled(geom.root, geom.topIndex, {
              ...rest,
              key: compiledKey,
              ...(interned
                ? { render: interned.render, value: interned.token }
                : {}),
            });
          }
        }
      }
    }

    // Evict stale widget cache entries when not composing so removed keys
    // cannot leak unboundedly across long sessions.
    if (!composing && widgetCache.size > liveWidgetKeys.size) {
      for (const cacheKey of [...widgetCache.keys()]) {
        if (!liveWidgetKeys.has(cacheKey)) {
          widgetCache.delete(cacheKey);
        }
      }
    }

    const frame: CompiledFrame = {
      all,
      byRootAndTop,
      composing,
      editorVersion,
      ownersEpoch,
    };

    lastFrame = frame;
    if (!composing) {
      frozenPreCompositionFrame = frame;
    }

    return frame;
  };

  return {
    id: options.id,
    observe: ({ refresh }) =>
      options.subscribeRefresh(() => {
        refresh({ nodeKeys: 'all' });
      }),
    read: ({ editor, entry }) => {
      const entryPath = entry[1];

      // Emit per top-level block ([i]) for <EditorRoot> descendant traversal,
      // or all decorations at [] for headless root reads; bail O(1) on deeper nodes.
      if (entryPath.length > 1) {
        return EMPTY_DECORATIONS;
      }

      const owners = options.getOwners();
      const ownerEditor = getEditorRuntimeOwner(editor);
      const composing = isOwnerComposing(ownerEditor);

      if (owners.size === 0 && !(composing && frozenPreCompositionFrame)) {
        widgetCache.clear();
        lastFrame = null;
        if (!composing) {
          frozenPreCompositionFrame = null;
        }

        return EMPTY_DECORATIONS;
      }

      const editorVersion = editor.read.runtime.snapshot().version;
      const ownersEpoch = options.getOwnersEpoch();
      const frame =
        lastFrame &&
        lastFrame.editorVersion === editorVersion &&
        lastFrame.ownersEpoch === ownersEpoch &&
        lastFrame.composing === composing
          ? lastFrame
          : compileFrame(editor, editorVersion, ownersEpoch, composing);

      if (entryPath.length === 0) {
        return frame.all;
      }

      const topIndex = getDefined(entryPath[0]);
      const liveValue = editor.read.value() as unknown as JsonEditorValue;
      let activeRoot = 'main';

      if (liveValue.children[topIndex] !== entry[0] && liveValue.roots) {
        for (const [rootKey, children] of Object.entries(liveValue.roots)) {
          if (children[topIndex] === entry[0]) {
            activeRoot = rootKey;
            break;
          }
        }
      }

      return (
        frame.byRootAndTop.get(`${activeRoot}\0${topIndex}`) ??
        EMPTY_DECORATIONS
      );
    },
  };
};
