import {
  AuthoredPolicyPort,
  blockAt,
  blockCount,
  capabilityFacet,
  type CapabilitySlot,
  cloneValue,
  definePlugin,
  type Descendant,
  editingRuleFacet,
  type Editor,
  type ElementNode,
  focusEditor,
  getPlainText,
  HOOK_ON_COMMIT,
  InsertBreak,
  isEditorViewing,
  isElementNode,
  isTextNode,
  override,
  type Path,
  provide,
  resolveDOMNode,
  type Step,
  textInsert,
  trailingBlockClickFacet,
} from '../../core';
import { isTrustedEditorInit } from '../../core/trusted-remote';
import { pathInsertChildren } from '../../core/verbs/path-ops';
import { getEditorViewAuthored } from '../../core/view-authored-state';

const SINGLE_BLOCK_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.singleBlock');
const SINGLE_LINE_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.singleLine');
const TRAILING_BLOCK_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.trailingBlock');
const LINE_BREAK_RE = /[\r\n\u2028\u2029]+/g;

function createSingleBlockCapability(
  stripNewlines: boolean
): CapabilitySlot<Record<string, never>, Record<string, never>> {
  const origin = stripNewlines
    ? 'normalize:singleLine'
    : 'normalize:singleBlock';
  return {
    createSessionState: (host) => ({
      api: {},
      onCommit: (commit) => {
        if (
          commit.meta.origin === origin ||
          !commit.docChanged ||
          isTrustedEditorInit(commit)
        ) {
          return;
        }
        const touchedMain = commit.steps.some(
          (s) =>
            s.kind !== 'setSelection' &&
            s.kind !== 'rootOp' &&
            s.kind !== 'recordOp' &&
            s.kind !== 'setMeta' &&
            (!('root' in s) || s.root === undefined || s.root === 'main')
        );
        if (!touchedMain) return;
        const { children } = commit.after;
        const steps: Step[] = [];
        const first = children[0];
        let firstCleanedText =
          first && isElementNode(first) ? getPlainText([first]) : '';
        const lastChildIdx =
          first && isElementNode(first)
            ? Math.max(0, first.children.length - 1)
            : -1;
        const lastLeaf =
          first && isElementNode(first) && lastChildIdx >= 0
            ? first.children[lastChildIdx]
            : undefined;
        let lastLeafLen =
          lastLeaf && isTextNode(lastLeaf) ? lastLeaf.text.length : 0;

        if (stripNewlines && first && isElementNode(first)) {
          let cleanedFirst = '';
          for (let i = 0; i < first.children.length; i += 1) {
            const child = first.children[i];
            if (isTextNode(child)) {
              if (LINE_BREAK_RE.test(child.text)) {
                LINE_BREAK_RE.lastIndex = 0;
                const cleaned = child.text.replace(LINE_BREAK_RE, ' ');
                steps.push({
                  insert: cleaned,
                  kind: 'spliceText',
                  offset: 0,
                  path: [0, i],
                  removed: child.text,
                });
                if (i === lastChildIdx) lastLeafLen = cleaned.length;
                cleanedFirst += cleaned;
              } else {
                cleanedFirst += child.text;
              }
            } else {
              cleanedFirst += getPlainText([child]);
            }
          }
          firstCleanedText = cleanedFirst;
        }

        if (children.length > 1) {
          steps.push({
            index: 1,
            insert: [],
            kind: 'spliceChildren',
            path: [],
            removed: cloneValue(children.slice(1)),
          });
          if (
            first &&
            isElementNode(first) &&
            lastLeaf &&
            isTextNode(lastLeaf)
          ) {
            let inserted: string;
            if (stripNewlines) {
              const extraParts = children
                .slice(1)
                .map((n) =>
                  getPlainText([n]).replace(LINE_BREAK_RE, ' ').trim()
                )
                .filter(Boolean);
              const joined = extraParts.join(' ');
              const needsSpace =
                joined.length > 0 &&
                firstCleanedText.length > 0 &&
                !/\s$/u.test(firstCleanedText);
              inserted = needsSpace ? ` ${joined}` : joined;
            } else {
              const extraText = children
                .slice(1)
                .map((n) => getPlainText([n]))
                .join('\n');
              inserted = `\n${extraText}`;
            }

            if (inserted.length > 0) {
              steps.push({
                insert: inserted,
                kind: 'spliceText',
                offset: lastLeafLen,
                path: [0, lastChildIdx],
                removed: '',
              });
              lastLeafLen += inserted.length;
            }

            const sel = commit.selectionAfter;
            if (
              sel?.kind === 'text' &&
              (!sel.root || sel.root === 'main') &&
              ((sel.anchor.path[0] ?? 0) > 0 || (sel.focus.path[0] ?? 0) > 0)
            ) {
              const pt = { offset: lastLeafLen, path: [0, lastChildIdx] };
              steps.push({
                kind: 'setSelection',
                next: { anchor: pt, focus: pt, kind: 'text' },
                prev: sel,
              });
            }
          }
        }

        if (steps.length > 0) {
          const rawMeta = commit.meta as Record<string, unknown>;
          const commitSkippedHistory =
            commit.meta.save === false ||
            rawMeta.skipHistory === true ||
            rawMeta.history === 'skip' ||
            rawMeta.history === false;
          host.applySteps(
            steps,
            commitSkippedHistory
              ? { origin, save: false }
              : { merge: true, origin }
          );
        }
      },
      state: {},
    }),
    hookMask: HOOK_ON_COMMIT,
    id: stripNewlines ? SINGLE_LINE_CAP_ID : SINGLE_BLOCK_CAP_ID,
    priority: 80,
  };
}

const TRAILING_BLOCK_ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';

function allocateTrailingBlockId(claimed: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    let id = '';
    if (
      globalThis.crypto !== undefined &&
      typeof globalThis.crypto.getRandomValues === 'function'
    ) {
      const bytes = new Uint8Array(10);
      globalThis.crypto.getRandomValues(bytes);
      for (const byte of bytes) {
        id += TRAILING_BLOCK_ID_ALPHABET[byte & 63] ?? '0';
      }
    } else {
      for (let i = 0; i < 10; i += 1) {
        id += TRAILING_BLOCK_ID_ALPHABET[Math.floor(Math.random() * 64)] ?? '0';
      }
    }
    if (!claimed.has(id)) return id;
  }
  return `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const TRAILING_BLOCK_CONTAINER_TYPES = new Set([
  'ai_block',
  'audio',
  'board',
  'callout',
  'code-block',
  'codeBlock',
  'code_block',
  'column',
  'columnGroup',
  'column_group',
  'database',
  'details',
  'documentTabs',
  'equation',
  'excalidraw',
  'file',
  'horizontalRule',
  'hr',
  'image',
  'img',
  'mediaEmbed',
  'media_embed',
  'syncedBlock',
  'table',
  'toc',
  'toggle',
  'video',
]);

function createTrailingBlockCapability(
  trailingType: string,
  matchOption?: unknown
): CapabilitySlot<Record<string, never>, Record<string, never>> {
  const origin = 'normalize:trailingBlock';
  return {
    createSessionState: (host) => ({
      api: {},
      onCommit: (commit) => {
        if (
          commit.meta.origin === origin ||
          !commit.docChanged ||
          isTrustedEditorInit(commit)
        ) {
          return;
        }
        const keys = (host.getEditor?.() as Editor | undefined)?.state?.plugins
          ?.pluginKeys;
        if (keys?.has('singleBlock') || keys?.has('singleLine')) {
          return;
        }
        const commitOrigin = commit.meta.origin;
        if (
          commitOrigin === 'history:undo' ||
          commitOrigin === 'history:redo' ||
          commitOrigin === 'remote' ||
          commitOrigin === 'sync:remote'
        ) {
          return;
        }
        const metaTags = commit.meta.tags;
        const hasSkipTag =
          commit.tags.includes('historic') ||
          commit.tags.includes('collaboration') ||
          (typeof metaTags === 'string'
            ? metaTags === 'historic' || metaTags === 'collaboration'
            : Array.isArray(metaTags) &&
              (metaTags.includes('historic') ||
                metaTags.includes('collaboration')));
        if (hasSkipTag) return;
        const touchedRootStructure = commit.steps.some((s) => {
          const isMain =
            !('root' in s) || s.root === undefined || s.root === 'main';
          if (!isMain) return false;
          if (s.kind === 'spliceChildren' && s.path.length === 0) return true;
          if (
            s.kind === 'setProps' &&
            s.path.length === 1 &&
            'type' in s.next
          ) {
            return true;
          }
          if (
            s.kind === 'moveNode' &&
            ((s.from.length === 1 &&
              (s.fromRoot === undefined || s.fromRoot === 'main')) ||
              (s.to.length === 1 &&
                (s.toRoot === undefined || s.toRoot === 'main')))
          ) {
            return true;
          }
          if (
            (s.kind === 'splitNode' || s.kind === 'joinNodes') &&
            s.path.length === 1
          ) {
            return true;
          }
          return false;
        });
        if (!touchedRootStructure) return;
        const { children } = commit.after;
        const last = children.at(-1);
        if (last && isElementNode(last)) {
          if (last.type === trailingType) return;
          if (typeof matchOption === 'function') {
            if (
              !(matchOption as (node: ElementNode, path: Path) => boolean)(
                last,
                [children.length - 1]
              )
            ) {
              return;
            }
          } else if (
            matchOption &&
            typeof matchOption === 'object' &&
            !Array.isArray(matchOption)
          ) {
            const matchRec = matchOption as Record<string, unknown>;
            for (const [k, v] of Object.entries(matchRec)) {
              if ((last as Record<string, unknown>)[k] !== v) return;
            }
          } else {
            const schema = (host.getEditor?.() as Editor | undefined)?.state
              ?.schema;
            const needsTrailing =
              Boolean(schema?.isVoid(last.type)) ||
              Boolean(schema?.isObject(last.type)) ||
              TRAILING_BLOCK_CONTAINER_TYPES.has(last.type) ||
              (last.children.length > 0 &&
                last.children.every(
                  (c) => isElementNode(c) && !schema?.isInline(c.type)
                ));
            if (!needsTrailing) return;
          }
        }
        const claimed = new Set<string>();
        const collectIds = (nodes: readonly Descendant[]): void => {
          for (const node of nodes) {
            if (!isElementNode(node)) continue;
            if (typeof node.id === 'string' && node.id.length > 0) {
              claimed.add(node.id);
            }
            if (node.children.length > 0) collectIds(node.children);
          }
        };
        collectIds(children);
        if (commit.after.roots) {
          for (const rNodes of Object.values(commit.after.roots)) {
            if (Array.isArray(rNodes)) collectIds(rNodes);
          }
        }
        const id = allocateTrailingBlockId(claimed);
        const rawMeta = commit.meta as Record<string, unknown>;
        const commitSkippedHistory =
          commit.meta.save === false ||
          rawMeta.skipHistory === true ||
          rawMeta.history === 'skip' ||
          rawMeta.history === false;
        host.applySteps(
          [
            {
              index: children.length,
              insert: [{ children: [{ text: '' }], id, type: trailingType }],
              kind: 'spliceChildren',
              path: [],
              removed: [],
            },
          ],
          commitSkippedHistory
            ? { origin, save: false }
            : { merge: true, origin }
        );
      },
      state: {},
    }),
    hookMask: HOOK_ON_COMMIT,
    id: TRAILING_BLOCK_CAP_ID,
    priority: 85,
  };
}

/** Core plugin constraining an editor document to a single top-level block. */
export const SingleBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(capabilityFacet, createSingleBlockCapability(false)),
      provide(editingRuleFacet, {
        pluginKey: 'singleBlock',
        singleBlock: true,
      }),
      override(InsertBreak, ({ input, next, tx }) => {
        const root = input?.root ?? tx.selection()?.root;
        if (root && root !== 'main') return next();
        textInsert(tx, '\n', root ? { root } : undefined);
        return true;
      }),
    ],
    key: 'singleBlock',
  });

/** Core plugin constraining an editor document to a single line with no breaks. */
export const SingleLinePlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(capabilityFacet, createSingleBlockCapability(true)),
      provide(editingRuleFacet, {
        pluginKey: 'singleLine',
        singleLine: true,
      }),
      override(InsertBreak, ({ input, next, tx }) => {
        const root = input?.root ?? tx.selection()?.root;
        if (root && root !== 'main') return next();
        return false;
      }),
    ],
    key: 'singleLine',
  });

const tryFocusOrAppendTrailingBlockBelow = (
  editor: Editor,
  clientY: number
): boolean => {
  const keys = editor.state.plugins.pluginKeys;
  if (
    !keys.has('trailingBlock') ||
    keys.has('singleBlock') ||
    keys.has('singleLine') ||
    editor.state.readOnly ||
    isEditorViewing(editor)
  ) {
    return false;
  }
  const av = getEditorViewAuthored(editor);
  const ap = av
    ? undefined
    : (editor.getPort(AuthoredPolicyPort) as
        | { getMode?: () => string; getViewMode?: () => string }
        | undefined);
  const vm = ap?.getViewMode?.();
  if (av ? av.preview !== undefined : vm === 'accepted' || vm === 'proposed') {
    return false;
  }

  const vr = editor.state.root;
  const root = vr === 'main' ? undefined : vr;
  const total = blockCount(editor, root);
  const lastIdx = total - 1;
  const last = total > 0 ? blockAt(editor, lastIdx, root) : null;
  if (total > 0) {
    const dom = last && resolveDOMNode(editor, last);
    if (!dom) return false;
    const rect = dom.getBoundingClientRect();
    if ((!rect.width && !rect.height) || clientY <= rect.bottom) return false;
  }

  const rawType = (
    editor.state.plugins.pluginOptions.get('trailingBlock') as
      | { readonly type?: unknown }
      | undefined
  )?.type;
  const type = typeof rawType === 'string' && rawType ? rawType : 'paragraph';
  const emptyPlain = Boolean(
    last &&
    isElementNode(last) &&
    last.type === type &&
    !last.listType &&
    !last.listStyleType &&
    !last.indent &&
    !last.align &&
    !last.textAlign &&
    !last.locked &&
    last.children.length === 1 &&
    isTextNode(last.children[0]) &&
    !last.children[0].text.length
  );

  if (av?.intent === 'propose' || ap?.getMode?.() === 'suggesting') {
    let cur: Descendant | null = last;
    const endPath: number[] = last ? [lastIdx] : [];
    while (cur && isElementNode(cur) && cur.children.length) {
      const ci = cur.children.length - 1;
      endPath.push(ci);
      cur = cur.children[ci];
    }
    if (!cur || !isTextNode(cur)) return false;
    const end = {
      offset: cur.text.length,
      path: endPath,
      ...(root !== undefined && { root }),
    };
    editor.update((tx) => {
      tx.setSelection({
        anchor: end,
        focus: end,
        kind: 'text',
        ...(root !== undefined && { root }),
      });
    });
    focusEditor(editor, { preventScroll: true });
    return true;
  }
  const index = emptyPlain ? lastIdx : total;
  editor.tx(
    (tx) => {
      if (!emptyPlain) {
        pathInsertChildren(
          tx,
          [],
          index,
          [{ children: [{ text: '' }], type }],
          root
        );
      }
      const pt = { offset: 0, path: [index, 0] };
      tx.setSelection({
        anchor: pt,
        focus: pt,
        kind: 'text',
        ...(root !== undefined && { root }),
      });
    },
    emptyPlain
      ? { origin: 'dom:selection', save: false }
      : { merge: false, origin: 'dom:padding-click' }
  );
  focusEditor(editor, { preventScroll: true });
  return true;
};

/** Core plugin ensuring the document always ends with a trailing editable block. */
export const TrailingBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => [
      provide(
        capabilityFacet,
        createTrailingBlockCapability(
          typeof options.type === 'string' && options.type
            ? options.type
            : 'paragraph',
          options.match
        )
      ),
      provide(trailingBlockClickFacet, tryFocusOrAppendTrailingBlockBelow),
    ],
    key: 'trailingBlock',
    options: {
      match: undefined as unknown,
      type: 'paragraph',
    },
  });
