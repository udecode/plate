import {
  type CapabilitySlot,
  type Step,
  getPlainText,
  cloneValue,
  isElementNode,
  isTextNode,
  HOOK_ON_COMMIT,
  type ElementNode,
  type Path,
  type Editor,
  type Descendant,
  definePlugin as _defineCorePlugin,
} from '../../core';
import { isTrustedEditorInit } from '../../core/trusted-remote';

const SINGLE_BLOCK_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.singleBlock');
const SINGLE_LINE_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.singleLine');
const TRAILING_BLOCK_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.trailingBlock');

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
        if (children.length > 1) {
          const first = children[0];
          const extraText = children
            .slice(1)
            .map((n) => getPlainText([n]))
            .join(stripNewlines ? ' ' : '\n');
          steps.push({
            index: 1,
            insert: [],
            kind: 'spliceChildren',
            path: [],
            removed: cloneValue(children.slice(1)),
          });
          if (extraText.length > 0 && isElementNode(first)) {
            const lastChildIdx = Math.max(0, first.children.length - 1);
            const lastLeaf = first.children[lastChildIdx];
            if (lastLeaf && isTextNode(lastLeaf)) {
              const sanitized = stripNewlines
                ? extraText.replace(/[\r\n]+/g, ' ')
                : extraText;
              steps.push({
                insert: sanitized,
                kind: 'spliceText',
                offset: lastLeaf.text.length,
                path: [0, lastChildIdx],
                removed: '',
              });
            }
          }
        }
        if (stripNewlines && children.length > 0) {
          const first = children[0];
          if (isElementNode(first)) {
            for (let i = 0; i < first.children.length; i += 1) {
              const child = first.children[i];
              if (isTextNode(child) && /[\r\n]/.test(child.text)) {
                const cleaned = child.text.replace(/[\r\n]+/g, ' ');
                steps.push({
                  insert: cleaned,
                  kind: 'spliceText',
                  offset: 0,
                  path: [0, i],
                  removed: child.text,
                });
              }
            }
          }
        }
        if (steps.length > 0) {
          host.applySteps(steps, { origin, save: false });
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
            const schema = (host.getEditor?.() as Editor | undefined)?.kit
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
  _defineCorePlugin({
    capabilities: () => [createSingleBlockCapability(false)],
    key: 'singleBlock',
  });

/** Core plugin constraining an editor document to a single line with no breaks. */
export const SingleLinePlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: () => [createSingleBlockCapability(true)],
    key: 'singleLine',
  });

/** Core plugin ensuring the document always ends with a trailing editable block. */
export const TrailingBlockPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: (options) => [
      createTrailingBlockCapability(
        typeof options.type === 'string' && options.type
          ? options.type
          : 'paragraph',
        (options as { readonly match?: unknown }).match
      ),
    ],
    key: 'trailingBlock',
    options: { type: 'paragraph' },
  });
