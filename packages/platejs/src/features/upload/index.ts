import {
  allowsTransfer,
  blockOf,
  chainAt,
  contributionFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  htmlRule,
  insertBlocks,
  InsertSlice,
  isElementNode,
  type Json,
  lifecycleFacet,
  type NodeKey,
  override,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  renderStaticFacet,
  replace,
  schemaContribution,
  select,
  span,
  type Transaction,
  transferFacet,
} from '../../core';
import { domEvents } from '../../core/mounted';
import { hostOf } from '../../core/reader';
import { handleDroppedFilesUpload, handleFileDragOver } from './input';
import {
  createInitialUploadState,
  DEFAULT_UPLOAD_OPTIONS,
  flushPendingUploads,
  getUploadRuntime,
  handleUploadCommit,
  isPendingDeletedDraft,
  isUploadElement,
  mountUploadRuntime,
  resolveUploadConfig,
  retryUploadForSlot,
  UPLOAD_KINDS,
  type UploadAdmissionError,
  type UploadElement,
  type UploadFailure,
  type UploadHandler,
  type UploadHandlerOptions,
  type UploadKind,
  type UploadOptions,
  type UploadPluginState,
  type UploadProgress,
  type UploadRule,
  type UploadRules,
  type UploadTask,
  type UploadTaskState,
  uploadType,
  validateBatch,
} from './runtime';
import { isUploadKind } from './uploadRules.internal';

export {
  UPLOAD_KINDS,
  type UploadAdmissionError,
  type UploadElement,
  type UploadFailure,
  type UploadHandler,
  type UploadHandlerOptions,
  type UploadKind,
  type UploadOptions,
  type UploadPluginState,
  type UploadProgress,
  type UploadRule,
  type UploadRules,
  type UploadTask,
  type UploadTaskState,
};

/** Fill a live draft slot or insert drafts beside a block. */
export type UploadSubmitOptions =
  | Readonly<{
      after?: never;
      at?: never;
      before?: never;
      kind?: never;
      replaceEmpty?: never;
      slot: NodeKey;
    }>
  | Readonly<{
      after?: NodeKey;
      at?: Point;
      before?: NodeKey;
      kind?: UploadKind;
      replaceEmpty?: boolean;
      slot?: never;
    }>;

/** Limits the batch `admit` checks to one upload kind. */
export type UploadAdmitOptions = Readonly<{
  kind?: UploadKind;
}>;

/** A batch that passed every check and waits for the caller to insert its drafts. */
export type UploadAdmission = Readonly<{
  drafts: readonly ElementNode[];
  fill: (keys: readonly NodeKey[]) => void;
}>;

/** A batch `admit` refused. */
export type UploadRefusal = Readonly<{
  failure: Extract<UploadFailure, { phase: 'admission' | 'configuration' }>;
}>;

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

function normalizeFileArray(
  input: FileList | readonly File[] | null | undefined
): File[] {
  return input ? Array.from(input) : [];
}

function insertDraftsInTx(
  editor: Editor,
  tx: Transaction,
  drafts: readonly ElementNode[],
  place: {
    readonly after?: NodeKey;
    readonly at?: Point;
    readonly before?: NodeKey;
    readonly replaceEmpty?: boolean;
    readonly root?: string;
  }
): readonly NodeKey[] | null {
  let root = place.root && place.root !== 'main' ? place.root : undefined;
  let insertPos = 0;

  if (place.before) {
    const target = elementOf(tx, place.before);
    if (!target) return null;
    ({ root } = target);
    insertPos = target.at;
    insertBlocks(tx, drafts, target.key, 'before');
  } else if (place.after) {
    const target = elementOf(tx, place.after);
    if (!target) return null;
    ({ root } = target);
    if (
      place.replaceEmpty &&
      target.start === target.end &&
      !tx.state.schema.nodes[target.node.type]?.void &&
      !isUploadElement(editor, target.node)
    ) {
      insertPos = target.at;
      replace(tx, target.at, target.end + 1, target.root, drafts);
    } else {
      insertPos = target.end + 1;
      insertBlocks(tx, drafts, target.key, 'after');
    }
  } else if (place.at) {
    ({ root } = place.at);
    insertPos = place.at.pos;
    insertBlocks(tx, drafts, place.at);
  } else {
    const current = blockOf(tx);
    if (!current) {
      insertPos = tx.state.doc.size(root);
      replace(tx, insertPos, insertPos, root, drafts);
    } else if (
      place.replaceEmpty !== false &&
      current.start === current.end &&
      !tx.state.schema.nodes[current.node.type]?.void &&
      !isUploadElement(editor, current.node)
    ) {
      ({ root } = current);
      insertPos = current.at;
      replace(tx, current.at, current.end + 1, current.root, drafts);
    } else {
      ({ root } = current);
      insertPos = current.end + 1;
      insertBlocks(tx, drafts, current.key, 'after');
    }
  }

  const keys: NodeKey[] = [];
  let cursor = insertPos;
  for (const _draft of drafts) {
    let foundKey: NodeKey | null = null;
    for (const [k, at, n] of tx.state.doc.nodes(
      span(cursor, Math.min(tx.state.doc.size(root), cursor + 2), root)
    )) {
      if (at.pos === cursor && isUploadElement(editor, n)) {
        foundKey = k;
        break;
      }
    }
    if (!foundKey) return null;
    keys.push(foundKey);
    const blk = elementOf(tx, foundKey);
    cursor = blk ? blk.end + 1 : cursor + 2;
  }
  return keys;
}

/** Uploads with optional file drag and drop (`dragDrop: false` for headless mode). */
export const UploadPlugin =
  /*#__PURE__*/
  definePlugin<UploadOptions>({
    build: ({ options }) => {
      const opts = options ?? DEFAULT_UPLOAD_OPTIONS;
      return [
        ...schemaContribution(
          {
            element: {
              content: '',
              group: 'block',
              isolating: true,
              properties: {
                kind: { kind: 'enum', values: UPLOAD_KINDS },
              },
              type: 'upload',
            },
          },
          'upload'
        ),
        provide(contributionFacet, {
          id: 'upload.admit',
          pluginKey: 'upload',
          value: uploadAdmit,
        }),
        provide(domElementSpecFacet, {
          renderer: (el) =>
            draw({
              attrs: {
                'data-upload-kind':
                  typeof el.kind === 'string' ? el.kind : 'image',
              },
              children: [],
              tag: 'div',
            }),
          type: 'upload',
        }),
        ...htmlRule('upload', { serialize: () => '' }),
        provide(renderStaticFacet, {
          options: opts as Readonly<Record<string, unknown>>,
          render: () => '',
          type: 'upload',
        }),
        provide(pluginStoreFacet, {
          initialState: () => createInitialUploadState(opts),
          key: 'upload',
        }),
        provide(transferFacet, {
          allow: (op, at, state) => {
            if (op !== 'move' || !at) return true;
            for (const entry of state.doc.nodes(at)) {
              const node = entry[2];
              if (isElementNode(node) && node.type === 'upload') return false;
            }
            return true;
          },
          pluginKey: 'upload',
        }),
        provide(lifecycleFacet, {
          key: 'upload',
          mount: ({ editor }) => mountUploadRuntime(editor, opts),
          onCommit: ({ editor, receipt }) =>
            handleUploadCommit(editor, receipt),
        }),
        override(InsertSlice, ({ input, next, tx }) => {
          const ed = editorOf(tx);
          if (ed.readOnly) return next(input);
          const dataImageUrls = new Map<string, File>();
          const scanNode = (node: unknown): void => {
            if (!isElementNode(node)) return;
            const el = node;
            if (
              (el.type === 'image' || el.type === 'img') &&
              typeof el.url === 'string' &&
              /^data:image\/([a-zA-Z0-9.+-]+);base64,/i.test(el.url) &&
              !dataImageUrls.has(el.url)
            ) {
              const match =
                /^data:(image\/([a-zA-Z0-9.+-]+));base64,(.*)$/i.exec(el.url);
              if (match) {
                const mime = match[1].toLowerCase();
                const ext =
                  match[2].toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
                try {
                  const binary = atob(match[3]);
                  const bytes = new Uint8Array(binary.length);
                  for (let i = 0; i < binary.length; i += 1) {
                    bytes[i] = binary.charCodeAt(i);
                  }
                  dataImageUrls.set(
                    el.url,
                    new File([bytes], `pasted-image.${ext}`, { type: mime })
                  );
                } catch {
                  // Ignore malformed base64 data URLs.
                }
              }
            }
            for (const child of el.children) scanNode(child);
          };
          for (const child of input.value.children) scanNode(child);
          if (dataImageUrls.size === 0) return next(input);

          const existingKeys = new Set<NodeKey>();
          for (const [k, , n] of tx.state.doc.nodes(
            span(0, tx.state.doc.size())
          )) {
            if (isElementNode(n)) existingKeys.add(k);
          }

          const pasted = next(input);
          if (!pasted) return false;

          const added: Array<{ file: File; key: NodeKey }> = [];
          for (const [k, , n] of tx.state.doc.nodes(
            span(0, tx.state.doc.size())
          )) {
            if (
              !existingKeys.has(k) &&
              isElementNode(n) &&
              (n.type === 'image' || n.type === 'img') &&
              typeof n.url === 'string'
            ) {
              const file = dataImageUrls.get(n.url);
              if (file) added.push({ file, key: k });
            }
          }
          if (added.length === 0) return pasted;

          const rt = getUploadRuntime(ed);
          const dry = hostOf(tx).isDry;
          const draftType = uploadType(ed);
          for (const item of [...added].reverse()) {
            const blk = elementOf(tx, item.key);
            if (!blk) continue;
            const {
              children: origChildren,
              type: _origType,
              url: _origUrl,
              ...origExtra
            } = blk.node;
            const draft: ElementNode = {
              children: [],
              kind: 'image',
              type: draftType,
            };
            replace(tx, blk.at, blk.end + 1, blk.root, [draft]);
            if (!dry) {
              const inserted = tx.state.doc.nodes(
                span(blk.at, blk.at + 1, blk.root)
              );
              for (const [k, at, n] of inserted) {
                if (at.pos === blk.at && isUploadElement(ed, n)) {
                  rt.pendingQueue.push({
                    ...(origChildren.length > 0
                      ? { children: origChildren }
                      : {}),
                    ...(Object.keys(origExtra).length > 0
                      ? { extraProps: origExtra as Record<string, Json> }
                      : {}),
                    file: item.file,
                    key: k,
                    kind: 'image',
                  });
                  break;
                }
              }
            }
          }
          return pasted;
        }),
        ...(opts.dragDrop === false
          ? []
          : [
              domEvents({
                dragover: ({ event }) => handleFileDragOver(event),
                drop: ({ editor, event, mounted }) =>
                  handleDroppedFilesUpload(
                    editor,
                    mounted,
                    event,
                    (files, place) => uploadSubmit(editor, files, place)
                  ),
              }),
            ]),
      ];
    },
    key: 'upload',
    options: DEFAULT_UPLOAD_OPTIONS,
  });

/** Plugin handle type for the upload plugin. */
export type UploadDefinition = typeof UploadPlugin;

/** Returns the HTML `accept` filter string for one upload kind or all configured kinds on `editor`. */
export const uploadAccept = (
  editor: Editor,
  kind?: UploadKind
): string | undefined => {
  const cfg = resolveUploadConfig(getUploadRuntime(editor));
  if (kind) {
    const list = cfg.rules[kind]?.accept;
    return list && list.length > 0 ? list.join(',') : undefined;
  }
  const all = UPLOAD_KINDS.flatMap((k) => cfg.rules[k]?.accept ?? []);
  return all.length > 0 ? all.join(',') : undefined;
};

/** Cancels and removes an active or queued upload task identified by `key` on `target`. */
export const uploadCancel = (
  target: Editor | Transaction,
  key: NodeKey
): boolean => {
  const editor = editorOf(target);
  const rt = getUploadRuntime(editor);
  const existing = rt.entries.get(key);
  if (existing) {
    existing.controller.abort();
    rt.entries.delete(key);
  }
  const tasks = rt.state.get('tasks');
  const hadTask = Object.hasOwn(tasks, key);
  if (hadTask) {
    const nextTasks = { ...tasks };
    delete nextTasks[key];
    rt.state.set('tasks', nextTasks);
  }
  return Boolean(existing || hadTask);
};

/** Returns whether additional upload drafts can be placed beside the upload draft at `key` on `editor`. */
export const uploadFitsAfter = (editor: Editor, key: NodeKey): boolean => {
  const blk = elementOf(editor, key);
  if (!blk || !isUploadElement(editor, blk.node)) return false;
  if (!isUploadKind(blk.node.kind)) return false;
  const parent = chainAt(editor, point(blk.at, blk.root)).at(-1);
  if (parent) {
    if (
      parent.node.type === 'boardImage' ||
      parent.node.type === 'board_image'
    ) {
      return false;
    }
    const content = editor.state.schema.nodes[parent.node.type]?.content;
    if (content && !content.includes('*') && !content.includes('+')) {
      return false;
    }
  }
  return allowsTransfer(
    editor.state,
    'paste',
    span(blk.at, blk.end + 1, blk.root)
  );
};

/** Returns the live `UploadTask` handle for an upload draft `key` on `editor`, if active. */
export const uploadTask = (
  editor: Editor,
  key: NodeKey
): UploadTask | undefined => {
  const rt = getUploadRuntime(editor);
  const tasks = rt.state.get('tasks');
  return Object.hasOwn(tasks, key)
    ? (rt.entries.get(key)?.task ?? tasks[key])
    : undefined;
};

/** Validates a batch of files for upload and returns draft nodes plus a `fill` binder, or a refusal. */
export const uploadAdmit = (
  target: Editor | Transaction,
  rawFiles: FileList | readonly File[],
  admitOptions?: UploadAdmitOptions
): UploadAdmission | UploadRefusal | undefined => {
  const editor = editorOf(target);
  if (editor.readOnly) return undefined;
  const files = normalizeFileArray(rawFiles);
  if (!files.length) return undefined;
  const rt = getUploadRuntime(editor);
  const verdict = validateBatch(
    editor,
    files,
    resolveUploadConfig(rt),
    admitOptions?.kind
  );
  if (!verdict.ok) {
    rt.pendingFailures.push(verdict.failure);
    return { failure: verdict.failure };
  }
  let filled = false;
  return {
    drafts: verdict.kinds.map((kind) => ({
      children: [],
      kind,
      type: uploadType(editor),
    })),
    fill: (keys) => {
      if (filled) {
        throw new Error('Upload fill runs once for each admitted batch.');
      }
      if (keys.length !== files.length) {
        throw new Error('Upload fill takes one draft key for each file.');
      }
      if (new Set(keys).size !== keys.length) {
        throw new Error(
          'Upload fill takes a different draft key for each file.'
        );
      }
      const reader = isTx(target) ? target : editor;
      for (let i = 0; i < files.length; i += 1) {
        const key = keys[i];
        const kind = verdict.kinds[i];
        const blk = elementOf(reader, key);
        const pendingDeleted = isPendingDeletedDraft(editor, key);
        if (
          !blk ||
          pendingDeleted ||
          !isUploadElement(editor, blk.node) ||
          blk.node.kind !== kind
        ) {
          throw new Error(
            'Upload fill takes the key of a live upload draft of its file kind.'
          );
        }
        rt.pendingQueue.push({ file: files[i], key, kind });
      }
      filled = true;
    },
  };
};

/** Inserts an empty upload draft block of `kind` into `target` and returns its node key. */
export const uploadInsertDraft = (
  target: Editor | Transaction,
  kind: UploadKind = 'image',
  insertOpts?: Readonly<{ at?: Point }>
): NodeKey | null => {
  const editor = editorOf(target);
  if (editor.readOnly) return null;
  const draft: ElementNode = {
    children: [],
    kind,
    type: uploadType(editor),
  };
  const run = (tx: Transaction): NodeKey | null =>
    insertDraftsInTx(editor, tx, [draft], { at: insertOpts?.at })?.[0] ?? null;
  if (isTx(target)) return run(target);
  const res = target.updateResult(run);
  return res.status !== 'refused' ? res.value : null;
};

/** Retries a failed or deferred upload for the draft slot at `key` on `target`. */
export const uploadRetry = (
  target: Editor | Transaction,
  key: NodeKey
): boolean | undefined => {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  const rt = getUploadRuntime(editor);
  return retryUploadForSlot(editor, rt, key, isTx(target) ? target : undefined);
};

/** Admits, inserts drafts for, and starts uploading `rawFiles` on `target`. */
export const uploadSubmit = (
  target: Editor | Transaction,
  rawFiles: FileList | readonly File[],
  place: UploadSubmitOptions = {}
): boolean | undefined => {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  const files = normalizeFileArray(rawFiles);
  if (!files.length) return false;
  const rt = getUploadRuntime(editor);

  const run = (tx: Transaction): boolean | undefined => {
    const slotKey = 'slot' in place ? place.slot : undefined;
    const slotBlock = slotKey ? elementOf(tx, slotKey) : null;
    if (slotKey && !slotBlock) return undefined;
    if (slotKey && isPendingDeletedDraft(editor, slotKey)) {
      return false;
    }
    const draft =
      slotBlock && isUploadElement(editor, slotBlock.node)
        ? slotBlock.node
        : undefined;
    if (slotKey && !draft) return false;

    const verdict = validateBatch(
      editor,
      files,
      resolveUploadConfig(rt),
      'kind' in place ? place.kind : undefined,
      draft?.kind
    );
    if (!verdict.ok) {
      rt.pendingFailures.push(verdict.failure);
      return true;
    }

    const extraDrafts = verdict.kinds.slice(slotKey ? 1 : 0).map((kind) => ({
      children: [],
      kind,
      type: uploadType(editor),
    }));

    const queued: Array<{ file: File; key: NodeKey; kind: UploadKind }> =
      slotKey ? [{ file: files[0], key: slotKey, kind: verdict.kinds[0] }] : [];

    if (extraDrafts.length > 0) {
      const inserted = insertDraftsInTx(editor, tx, extraDrafts, {
        after: 'after' in place ? place.after : undefined,
        at: 'at' in place ? place.at : undefined,
        before: 'before' in place ? place.before : undefined,
        replaceEmpty: slotKey
          ? false
          : 'replaceEmpty' in place
            ? place.replaceEmpty
            : undefined,
      });
      if (!inserted) {
        rt.pendingFailures.push({
          code: 'does-not-fit',
          files,
          phase: 'placement',
        });
        return true;
      }
      for (let i = 0; i < inserted.length; i += 1) {
        const fileIdx = queued.length;
        queued.push({
          file: files[fileIdx],
          key: inserted[i],
          kind: extraDrafts[i].kind,
        });
      }
    }
    rt.pendingQueue.push(...queued);
    return true;
  };

  if (isTx(target)) return run(target);
  const queueStart = rt.pendingQueue.length;
  const failureStart = rt.pendingFailures.length;
  const res = target.updateResult(run);
  if (res.status === 'refused') {
    rt.pendingQueue.length = queueStart;
    rt.pendingFailures.length = failureStart;
    return false;
  }
  if (res.status === 'unchanged') {
    flushPendingUploads(editor, rt);
  }
  return res.value;
};

/** Inserts an upload placeholder block into `target`, replacing an empty block by default. */
export const uploadUpsert = (
  target: Editor | Transaction,
  input?: Readonly<{
    readonly kind?: UploadKind;
    readonly [key: string]: unknown;
  }>,
  opts?: Readonly<{
    readonly after?: NodeKey;
    readonly at?: Point;
    readonly before?: NodeKey;
    readonly replaceEmpty?: boolean;
    readonly root?: string;
    readonly select?: boolean;
  }>
): boolean => {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  const kind: UploadKind = isUploadKind(input?.kind) ? input.kind : 'image';
  const extra: Record<string, Json> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (k !== 'kind' && k !== 'type' && k !== 'children' && v !== undefined) {
      extra[k] = v as Json;
    }
  }
  const draft: ElementNode = {
    ...extra,
    children: [],
    kind,
    type: uploadType(editor),
  };
  const run = (tx: Transaction): boolean => {
    const keys = insertDraftsInTx(editor, tx, [draft], {
      after: opts?.after,
      at: opts?.at,
      before: opts?.before,
      replaceEmpty: opts?.replaceEmpty ?? true,
      root: opts?.root,
    });
    if (!keys || keys.length === 0) return false;
    if (opts?.select) {
      const blk = elementOf(tx, keys[0]);
      if (blk) select(tx, point(blk.at, blk.root));
    }
    return true;
  };
  if (isTx(target)) return run(target);
  const res = target.updateResult(run);
  return res.status !== 'refused' && res.value;
};
