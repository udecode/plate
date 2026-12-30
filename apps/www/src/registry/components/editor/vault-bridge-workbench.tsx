'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookOpenIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  FileCodeIcon,
  FileTextIcon,
  FileUpIcon,
  GitCompareArrowsIcon,
  GitForkIcon,
  GlobeIcon,
  LinkIcon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  type Block,
  deleteRange,
  type DocumentJSON,
  type Editor as PlateEditor,
  type ElementNode,
  elementOf,
  hasEdits,
  insertBlocks,
  insertText,
  isElementNode,
  type NodeJSON,
  ParagraphPlugin,
  removeNode,
  replace,
  rootsReplace,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredAccept,
  authoredPropose,
  authoredReject,
} from 'platejs/authored';
import {
  createPlateDocProjection,
  createWorkspace,
  type DocId,
  parseDocId,
  type WorkspaceTransport,
  type CloudSafeResult,
  directoryHandleFileSystemAdapter,
  type FileReconcileResult,
  type FileSystemAdapter,
  type FolderAuthorityConflict,
  isCloudSafeReceipt,
  memoryFileSystemAdapter,
  openWorkspaceFilesystemBridge,
  type VaultPath,
  verifyCloudSafeFile,
} from 'platejs/labs/workspace';
import {
  createWorkspaceSyncServer,
  loopbackWorkspaceTransport,
} from 'platejs/labs/workspace/server';
import {
  parseMarkdown,
  parseMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from 'platejs/markdown';
import { createEditor, EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { LiveMarkdownKit } from '@/registry/components/editor/live-markdown';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ReferenceKit } from '@/registry/components/editor/reference';
import { SuggestionKit } from '@/registry/components/editor/suggestion';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

/** A coding agent's whole-file rewrite, staged as tracked suggestions until accepted. */
export type VaultAgentProposal = Readonly<{
  authorId: string;
  baseSha256: string;
  createdAt: number;
  id: string;
  proposedMarkdown: string;
  relPath: string;
  status: 'accepted' | 'pending' | 'rejected';
  summary: string;
  vaultId: string;
}>;

export type VaultAgentProposalDraft = Pick<
  VaultAgentProposal,
  'authorId' | 'proposedMarkdown' | 'relPath' | 'summary'
> &
  Readonly<{ baseSha256?: string }>;

export const VAULT_INGESTION_STAGES = [
  'parse',
  'chunk',
  'embed',
  'index',
] as const;

export type VaultIngestionStage = (typeof VAULT_INGESTION_STAGES)[number];

export type VaultSourceKind =
  | 'docx'
  | 'gdrive'
  | 'markdown'
  | 'notion'
  | 'pdf'
  | 'txt'
  | 'url';

export type VaultIngestionState =
  | Readonly<{
      chunkCount: number;
      completedChunks: number;
      percent: number;
      stage: VaultIngestionStage;
      status: 'running';
    }>
  | Readonly<{ chunkCount: number; status: 'indexed' }>;

export type VaultGroundingSource = Readonly<{
  id: string;
  ingestion: VaultIngestionState;
  kind: VaultSourceKind;
  localOnly: boolean;
  meta: string;
  name: string;
  relPath?: string;
}>;

/** One indexed chunk. Scores are its priors: retrieval scales them by query-term coverage. */
export type VaultRetrievalChunk = Readonly<{
  cosineScore: number;
  id: string;
  isTocStub?: boolean;
  localOnly: boolean;
  pageLabel: string;
  relPath?: string;
  rerankScore: number;
  sourceId: string;
  sourceKind: VaultSourceKind;
  sourceName: string;
  text: string;
}>;

/** External sources and chunks shown beside the live vault notes in the grounding drawer. */
export type VaultGroundingSeed = Readonly<{
  chunks: readonly VaultRetrievalChunk[];
  defaultQuery: string;
  sources: readonly VaultGroundingSource[];
  starterQueries: readonly string[];
}>;

export type VaultBridgeWorkbenchProps = Readonly<{
  /** Stage `proposal` as tracked edits as soon as its note opens. Defaults to `true`. */
  autoStageProposal?: boolean;
  className?: string;
  grounding?: VaultGroundingSeed;
  initialFiles: Readonly<Record<string, string>>;
  initialPath?: string;
  initialSidePane?: 'grounding' | 'none' | 'raw';
  proposal?: VaultAgentProposalDraft;
  vaultId: string;
}>;

type SidePane = NonNullable<VaultBridgeWorkbenchProps['initialSidePane']>;

const SIDE_PANES = [
  { label: 'Raw .md', value: 'raw' },
  { label: 'Retrieval', value: 'grounding' },
] as const;

const BASE_PLUGINS = [
  ...BasicNodesKit,
  ...ListKit,
  ...LinkKit,
  ...ReferenceKit,
  ...MarkdownKit,
];
const CODEC_PLUGINS = [...BASE_PLUGINS, AuthoredPlugin];
const NOTE_PLUGINS = [...BASE_PLUGINS, ...SuggestionKit];
const EMPTY_NOTE: DocumentJSON = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};
const CONFLICT_SIBLING = /\.conflict-[0-9a-f]{6,16}\.md$/iu;
const BLOCK_ID_TAG = /<block\s+id=/giu;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/u;
const LIST_MARKER = /^\s*(?:[-*+]|\d+\.)\s+/u;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const withWikilinks = (plugins: readonly unknown[]): readonly unknown[] =>
  plugins.map((plugin): unknown => {
    if (Array.isArray(plugin)) return withWikilinks(plugin);
    const p = plugin as {
      configure?: (c: unknown) => unknown;
      key?: string;
      name?: string;
    };
    return typeof p.configure === 'function' &&
      (p.key === 'reference' || p.name === 'reference') &&
      !('definition' in p && 'options' in p)
      ? p.configure({ initialState: { markdownFormat: 'wikilink' } })
      : plugin;
  });
const BRIDGE_PLUGINS = withWikilinks(CODEC_PLUGINS) as typeof CODEC_PLUGINS;
const BRIDGE_SERIALIZE_OPTS = {
  lossPolicy: 'allow' as const,
  plugins: BRIDGE_PLUGINS,
  projection: 'accepted' as const,
};
const codec = {
  parseWithSpans: (source: string) => {
    const res = parseMarkdownWithSpans(source, {
      lossPolicy: 'allow',
      plugins: BRIDGE_PLUGINS,
    });
    if (!res.ok) {
      return { message: res.diagnostics[0].message, ok: false as const };
    }
    const { diagnostics: _, ...rest } = res;
    return rest;
  },
  serializeFresh: (document: DocumentJSON) => {
    const res = serializeMarkdownPreservingSpans({
      baseDoc: document,
      baseSpans: [],
      baseText: '',
      nextDoc: document,
      options: BRIDGE_SERIALIZE_OPTS,
    });
    if (!res.ok) {
      return { message: res.diagnostics[0].message, ok: false as const };
    }
    const { diagnostics: _, ...rest } = res;
    return rest;
  },
  serializePreservingSpans: (input: {
    baseDoc: DocumentJSON;
    baseSpans: Parameters<
      typeof serializeMarkdownPreservingSpans
    >[0]['baseSpans'];
    baseText: string;
    nextDoc: DocumentJSON;
  }) => {
    const res = serializeMarkdownPreservingSpans({
      ...input,
      options: BRIDGE_SERIALIZE_OPTS,
    });
    if (!res.ok) {
      return { message: res.diagnostics[0].message, ok: false as const };
    }
    const { diagnostics: _, ...rest } = res;
    return rest;
  },
};

const createNoteEditor = (id: DocId, initialValue?: DocumentJSON) =>
  createEditor({
    id,
    initialValue: initialValue ?? EMPTY_NOTE,
    plugins: NOTE_PLUGINS,
  });

type NoteEditor = ReturnType<typeof createNoteEditor>;

// Top-level plain notes keep their stem so `[[q4-roadmap]]` resolves directly;
// nested or punctuation-bearing paths take a hash-suffixed id so `team/plan.md`
// and `team.plan.md` never collide.
const pathToDocId = (relPath: string): DocId => {
  const withoutExt = relPath.replace(/\.md$/iu, '');
  const isSimpleTopLevel =
    !withoutExt.includes('/') &&
    !withoutExt.startsWith('n-') &&
    /^[\w-]+$/u.test(withoutExt);

  if (isSimpleTopLevel && withoutExt.length <= 96) {
    const direct = parseDocId(withoutExt);

    if (direct) return direct;
  }

  const clean = withoutExt
    .replaceAll('/', '-')
    .replaceAll(/[^\w.-]/gu, '-')
    .slice(0, 72);
  let hash = 2_166_136_261;

  for (const char of relPath) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619);
  }

  const id = parseDocId(`n-${clean}-${(hash >>> 0).toString(16)}`);

  if (!id) throw new Error(`Cannot derive a document id for ${relPath}`);

  return id;
};

const sha256Hex = async (bytes: Uint8Array | null) => {
  if (!bytes) return '';
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
};

const readText = async (fs: FileSystemAdapter, path: VaultPath) => {
  const bytes = await fs.readFile(path);

  return bytes ? decoder.decode(bytes) : '';
};

const createMemoryFsStorage = () => {
  const entries = new Map<
    string,
    { data: Uint8Array; key: readonly string[] }
  >();
  const keyOf = (key: readonly string[]) => JSON.stringify(key);
  const matchesPrefix = (key: readonly string[], prefix: readonly string[]) =>
    prefix.length <= key.length &&
    prefix.every((part, idx) => key[idx] === part);

  return {
    load: (key: readonly string[]) => {
      const hit = entries.get(keyOf(key));
      return Promise.resolve(hit ? new Uint8Array(hit.data) : null);
    },
    loadRange: (keyPrefix: readonly string[]) =>
      Promise.resolve(
        [...entries.values()]
          .filter((entry) => matchesPrefix(entry.key, keyPrefix))
          .map((entry) => ({
            data: new Uint8Array(entry.data),
            key: entry.key,
          }))
      ),
    remove: (key: readonly string[]) => {
      entries.delete(keyOf(key));
      return Promise.resolve();
    },
    removeRange: (keyPrefix: readonly string[]) => {
      for (const [k, entry] of entries) {
        if (matchesPrefix(entry.key, keyPrefix)) entries.delete(k);
      }
      return Promise.resolve();
    },
    save: (key: readonly string[], data: Uint8Array) => {
      entries.set(keyOf(key), { data: new Uint8Array(data), key: [...key] });
      return Promise.resolve();
    },
  };
};

const blocksOf = (
  reader: PlateEditor | Transaction,
  root?: string
): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

// Aligns blocks by position: changed text becomes a tracked hunk, changed block
// types replace the block, extra proposed blocks insert, and dropped tail blocks delete.
const stageProposal = (
  editor: NoteEditor,
  proposed: readonly NodeJSON[],
  proposal: VaultAgentProposal
) => {
  const live = valueOf(editor).children;

  authoredPropose(
    editor,
    (tx) => {
      const initialBlocks = blocksOf(tx);
      for (
        let index = initialBlocks.length - 1;
        index >= proposed.length;
        index -= 1
      ) {
        const blk = initialBlocks[index];
        if (blk) removeNode(tx, blk.key);
      }

      proposed.forEach((block, index) => {
        const liveBlocks = blocksOf(tx);
        const currentBlk = liveBlocks[index];
        const current = live[index];

        if (!currentBlk || !current) {
          const lastBlk = liveBlocks.at(-1);
          if (lastBlk) {
            insertBlocks(tx, [block], lastBlk.key, 'after');
          } else {
            replace(tx, 0, 0, 'main', [block]);
          }
          return;
        }
        if (!isElementNode(current) || !isElementNode(block)) {
          return;
        }
        if (current.type !== block.type) {
          replace(tx, currentBlk.at, currentBlk.end + 1, currentBlk.root, [
            block,
          ]);
          return;
        }
        const before = nodeText(current);
        const after = nodeText(block);
        let start = 0;
        let end = 0;

        while (start < before.length && before[start] === after[start]) {
          start += 1;
        }
        while (
          end < before.length - start &&
          end < after.length - start &&
          before.at(-1 - end) === after.at(-1 - end)
        ) {
          end += 1;
        }
        const insert = after.slice(start, after.length - end);

        if (before === after) return;
        const fromPos = Math.min(currentBlk.end, currentBlk.start + start);
        const toPos = Math.min(
          currentBlk.end,
          currentBlk.start + before.length - end
        );
        if (toPos > fromPos) {
          deleteRange(tx, span(fromPos, toPos, currentBlk.root));
        }
        if (insert) {
          insertText(tx, insert, span(fromPos, fromPos, currentBlk.root));
        }
      });
    },
    {
      data: { authorId: proposal.authorId, reason: proposal.summary },
      id: proposal.id,
      save: false,
    }
  );
};

const headingAbove = (lines: readonly string[], index: number) => {
  for (let at = index; at >= 0; at -= 1) {
    if (/^#{1,6}\s/u.test(lines[at] ?? '')) return at;
  }

  return -1;
};

type TextRange = Readonly<{ end: number; start: number }>;

// The lines of `next` that differ from `previous`, widened to their heading.
const changedSection = (previous: string, next: string): TextRange => {
  const before = previous.split('\n');
  const after = next.split('\n');
  let first = 0;
  let tail = 0;

  while (first < after.length && after[first] === before[first]) first += 1;
  while (
    tail < after.length - first &&
    after.at(-1 - tail) === before.at(-1 - tail)
  ) {
    tail += 1;
  }

  return {
    end: after.slice(0, after.length - tail).join('\n').length,
    start: after.slice(0, Math.max(0, headingAbove(after, first))).join('\n')
      .length,
  };
};

const textHeight = (field: HTMLTextAreaElement, end: number) => {
  const probe = document.createElement('textarea');

  probe.className = field.className;
  probe.value = field.value.slice(0, end);
  Object.assign(probe.style, {
    height: '0',
    overflow: 'hidden',
    position: 'absolute',
    visibility: 'hidden',
    width: `${field.clientWidth}px`,
  });
  field.after(probe);
  const { scrollHeight } = probe;

  probe.remove();

  return scrollHeight;
};

const revealRange = (field: HTMLTextAreaElement, { end, start }: TextRange) => {
  const top = start === 0 ? 0 : textHeight(field, start) - 16;
  const bottom = textHeight(field, end);

  if (
    top >= field.scrollTop &&
    bottom <= field.scrollTop + field.clientHeight
  ) {
    return;
  }
  field.scrollTo({
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
    top,
  });
};

// Adds each block only the sidecar has after the note block at its position.
const mergeSidecar = (noteText: string, sidecarText: string) => {
  const mine = codec.parseWithSpans(noteText);
  const theirs = codec.parseWithSpans(sidecarText);

  if (!mine.ok || !theirs.ok) return null;
  const known = new Set(mine.blockSpans.map((blockSpan) => blockSpan.rawHash));
  const extras = theirs.blockSpans.filter(
    (blockSpan) => !known.has(blockSpan.rawHash)
  );

  return extras.reduceRight((text, blockSpan) => {
    const anchor =
      mine.blockSpans[
        Math.min(blockSpan.blockIndex, mine.blockSpans.length - 1)
      ];
    const at = anchor?.endOffset ?? text.length;
    const inList =
      !!anchor &&
      anchor.groupEndOffset - anchor.groupStartOffset >
        anchor.endOffset - anchor.startOffset;

    return `${text.slice(0, at)}${inList ? '\n' : '\n\n'}${sidecarText.slice(blockSpan.startOffset, blockSpan.endOffset)}${text.slice(at)}`;
  }, noteText);
};

const boot = async (fs: FileSystemAdapter) => {
  const server = createWorkspaceSyncServer({
    authorize: (request) => ({
      access: () => 'edit',
      actor: request.actor,
      projectionKey: 'vault',
    }),
    createEditor: ({ docId, initialValue }) =>
      createNoteEditor(docId, initialValue),
  });
  const sends = new Map<DocId, number>();
  const loopback = loopbackWorkspaceTransport(server, { actor: 'maya' });
  // Counts every frame that leaves for the cloud, per document.
  const transport: WorkspaceTransport = {
    connect: (handlers) => {
      const connection = loopback.connect(handlers);

      return {
        close: connection.close,
        send: (message) => {
          if (message.type === 'workspace-submit') {
            const ids = [
              ...message.docs.map((doc) => doc.docId),
              ...(message.creates ?? []).flatMap((c) => c.docId ?? []),
            ];

            for (const id of ids) sends.set(id, (sends.get(id) ?? 0) + 1);
          }
          connection.send(message);
        },
      };
    },
  };
  const workspace = createWorkspace({
    createEditor: ({ docId, initialValue }) =>
      createNoteEditor(docId, initialValue),
    projection: createPlateDocProjection(),
    transport,
  });
  const opened = await openWorkspaceFilesystemBridge(workspace, {
    authority: { holderLabel: 'This tab' },
    codec,
    conflictPolicy: 'conflict-file',
    conflictWinner: 'crdt',
    fs,
    pathToDocId,
    storage: createMemoryFsStorage(),
  });

  if (!opened.ok) {
    workspace.destroy();
    server.destroy();

    return { conflict: opened.conflict, ok: false as const };
  }

  const destroy = async () => {
    await opened.bridge.destroy();
    workspace.destroy();
    server.destroy();
  };

  let report;

  try {
    report = await opened.bridge.reconcileAll();
  } catch (error) {
    await destroy();
    throw error;
  }

  const blocked = new Set<string>(
    report.results.flatMap((r) =>
      r.status === 'blocked-private' ? [r.relPath] : []
    )
  );

  return {
    blocked,
    bridge: opened.bridge,
    destroy,
    fs,
    ok: true as const,
    sends,
    workspace,
  };
};

type Runtime = Extract<Awaited<ReturnType<typeof boot>>, { ok: true }>;

type Note = Readonly<{
  backlinks: number;
  conflicts: readonly VaultPath[];
  docId: DocId;
  local: boolean;
  name: string;
  relPath: VaultPath;
}>;

type View = Readonly<{
  cloudSafe: CloudSafeResult<unknown>;
  conflictTexts: Readonly<Record<string, string>>;
  disk: string;
  editor: NoteEditor;
  note: Note;
  rev: number;
}>;

const CLASH_ENDINGS = [
  {
    disk: ', after the lock-file review signs off.',
    editor: ', once the vault canary passes.',
  },
  {
    disk: ', after legal clears the pilot terms.',
    editor: ', once the multi-device drills finish.',
  },
] as const;

const clashSides = (text: string) => {
  const current = CLASH_ENDINGS.flatMap(({ disk, editor }) => [
    disk,
    editor,
  ]).find((ending) => text.endsWith(ending));
  const stem = current
    ? text.slice(0, -current.length)
    : text.replace(/[.!?]+$/u, '');
  const { disk, editor } =
    CLASH_ENDINGS.find(
      (pair) => pair.disk !== current && pair.editor !== current
    ) ?? CLASH_ENDINGS[0];

  return { disk: stem + disk, editor: stem + editor };
};

const findClashTarget = (editor: NoteEditor, disk: string) => {
  const diskLines = disk
    .split('\n')
    .map((line) => line.replace(LIST_MARKER, '').trim());
  const targets = valueOf(editor).children.flatMap((block, blockIndex) => {
    if (!isElementNode(block) || block.type !== 'paragraph') return [];
    const text = nodeText(block).trim();
    const lineIndex = text ? diskLines.indexOf(text) : -1;

    return lineIndex === -1 ? [] : [{ blockIndex, lineIndex, text }];
  });

  return targets.find(({ text }) => text.startsWith('Rollout')) ?? targets[0];
};

const describeSidecar = (sidecar: string, disk: string) => {
  const lines = sidecar.split('\n');
  const kept = new Set(disk.split('\n'));
  const changes = lines.flatMap((line, index) =>
    line.trim() && !kept.has(line) ? [{ line, number: index + 1 }] : []
  );
  const heading = lines[headingAbove(lines, (changes[0]?.number ?? 0) - 1)];

  return {
    changes,
    section: heading ? plainLine(heading.replace(/^#+/u, '')) : 'this note',
  };
};

const scanVault = async (rt: Runtime): Promise<Note[]> => {
  const entries = await rt.fs.listFiles();
  const files = entries
    .filter((entry) => entry.kind === 'file')
    .map((entry) => entry.path);
  const notes = files.filter(
    (path) =>
      path.toLowerCase().endsWith('.md') &&
      !CONFLICT_SIBLING.test(path) &&
      !path.split('/').some((segment) => segment.startsWith('.'))
  );

  return Promise.all(
    notes.sort().map(async (relPath) => {
      const docId = pathToDocId(relPath);
      const stem = relPath.slice(0, -3);
      const safe = await verifyCloudSafeFile(rt.fs, relPath);

      return {
        backlinks: rt.workspace.graph.backlinks(docId).length,
        conflicts: files.filter(
          (path) =>
            path.startsWith(`${stem}.conflict-`) && CONFLICT_SIBLING.test(path)
        ),
        docId,
        local: !safe.ok || rt.blocked.has(relPath),
        name: stem.split('/').at(-1) ?? stem,
        relPath,
      };
    })
  );
};

const stageDraft = async (
  rt: Runtime,
  editor: NoteEditor,
  draft: VaultAgentProposalDraft,
  vaultId: string
): Promise<VaultAgentProposal | string> => {
  const baseSha256 = await sha256Hex(await rt.fs.readFile(draft.relPath));

  if (draft.baseSha256 && draft.baseSha256 !== baseSha256) {
    return 'The file changed after the agent read it. Refused';
  }
  const parsed = parseMarkdown(draft.proposedMarkdown, editor, {
    lossPolicy: 'allow',
  });

  if (!parsed.ok) return 'The proposal is not valid Markdown';
  const createdAt = Date.now();
  const staged: VaultAgentProposal = {
    ...draft,
    baseSha256,
    createdAt,
    id: `proposal-${createdAt.toString(36)}`,
    status: 'pending',
    vaultId,
  };

  stageProposal(editor, parsed.document.children, staged);

  return staged;
};

const RESULT_NOTICE: Partial<Record<FileReconcileResult['status'], string>> = {
  'authority-lost': 'Folder lock was lost',
  'blocked-private': 'Private note kept on this device',
  'flushed-to-disk': 'Edits written to disk',
  merged: 'Disk and editor edits merged',
  'pulled-from-disk': 'Disk edits pulled into the editor',
  unchanged: 'Already in sync',
};

const KEEP_ACTIONS = [
  { keep: 'editor', label: 'Keep mine', notice: 'Kept your version' },
  { keep: 'disk', label: 'Keep disk', notice: 'Kept the disk version' },
  { keep: 'both', label: 'Keep both', notice: 'Kept both versions' },
] as const;

type KeepAction = (typeof KEEP_ACTIONS)[number];

type DirectoryPicker = () => Promise<FileSystemDirectoryHandle>;

const describeLockConflict = (conflict: FolderAuthorityConflict) =>
  conflict.kind === 'already-locked'
    ? `Folder is held by ${conflict.holder.holderLabel ?? 'another app'}`
    : `Another sync tool owns this folder (${conflict.sentinels.map((s) => s.label).join(', ')})`;

const readDirectoryPicker = (): DirectoryPicker | null => {
  const picker: unknown = Reflect.get(window, 'showDirectoryPicker');

  return typeof picker === 'function'
    ? () => Reflect.apply(picker, window, [])
    : null;
};

const STAGE_SPAN = 100 / VAULT_INGESTION_STAGES.length;
const INGESTION_STEP = 6;
const INGESTION_TICK_MS = 230;
const STAGE_VERB: Record<VaultIngestionStage, string> = {
  chunk: 'Chunking',
  embed: 'Embedding',
  index: 'Indexing',
  parse: 'Parsing',
};
const STAGE_NAME: Record<VaultIngestionStage, string> = {
  chunk: 'Chunk',
  embed: 'Embed',
  index: 'Index',
  parse: 'Parse',
};
const KIND_LABEL: Record<VaultSourceKind, string> = {
  docx: 'DOCX',
  gdrive: 'Google Drive',
  markdown: 'Markdown',
  notion: 'Notion',
  pdf: 'PDF',
  txt: 'TXT',
  url: 'URL',
};
const KIND_ICON: Record<VaultSourceKind, React.ReactNode> = {
  docx: <FileTextIcon className="size-3.5" />,
  gdrive: <CloudIcon className="size-3.5" />,
  markdown: <FileCodeIcon className="size-3.5" />,
  notion: <BookOpenIcon className="size-3.5" />,
  pdf: <FileTextIcon className="size-3.5" />,
  txt: <FileTextIcon className="size-3.5" />,
  url: <GlobeIcon className="size-3.5" />,
};
const VAULT_SOURCE_PREFIX = 'vault:';
const VAULT_PRIOR = { cosineScore: 0.82, rerankScore: 0.84 };
const UPLOAD_PRIOR = { cosineScore: 0.8, rerankScore: 0.82 };
const MAX_CHUNK_CHARS = 420;
const RETRIEVAL_TOP_K = 4;
const FLIP_TRANSITION = 'transform 240ms cubic-bezier(0.77, 0, 0.175, 1)';
const WORD = /[\p{L}\p{N}]+/gu;
const STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'for',
  'from',
  'how',
  'in',
  'is',
  'of',
  'on',
  'or',
  'the',
  'to',
  'what',
  'when',
  'with',
]);
const SAMPLE_POLICY = Object.freeze({
  markdown: `# Retention policy

## Conflict copies

Conflict copies older than 30 days move to archive/. The resolution policy never deletes a sidecar until a person signs off.

## Private notes

Private notes are left out of every backup that leaves the device.
`,
  name: 'retention-policy-sample.md',
});

const ingestionAt = (
  chunkCount: number,
  percent: number
): VaultIngestionState => {
  if (percent >= 100) return { chunkCount, status: 'indexed' };
  const stageIndex = Math.min(
    VAULT_INGESTION_STAGES.length - 1,
    Math.floor(percent / STAGE_SPAN)
  );

  return {
    chunkCount,
    completedChunks: Math.floor(
      (chunkCount * (percent - stageIndex * STAGE_SPAN)) / STAGE_SPAN
    ),
    percent,
    stage: VAULT_INGESTION_STAGES[stageIndex] ?? 'index',
    status: 'running',
  };
};

const stageFill = (ingestion: VaultIngestionState, index: number) =>
  ingestion.status === 'indexed'
    ? 1
    : Math.min(
        1,
        Math.max(0, (ingestion.percent - index * STAGE_SPAN) / STAGE_SPAN)
      );

const stageState = (ingestion: VaultIngestionState, index: number) => {
  if (ingestion.status === 'indexed') return 'done';
  const current = VAULT_INGESTION_STAGES.indexOf(ingestion.stage);

  if (index < current) return 'done';

  return index === current ? 'active' : 'pending';
};

const plainLine = (line: string) =>
  line
    .replaceAll(/!\[\[[^\]]*\]\]/gu, '')
    .replaceAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/gu, '$1')
    .replace(LIST_MARKER, '')
    .replaceAll(/[*_`]/gu, '')
    .trim();

// Splits Markdown or plain text into heading sections, then packs each
// section's paragraphs into chunks of at most MAX_CHUNK_CHARS.
const chunkDocument = (text: string) => {
  const sections: Array<{ heading: string | null; paragraphs: string[] }> = [
    { heading: null, paragraphs: [] },
  ];
  let paragraph: string[] = [];
  const endParagraph = () => {
    const joined = paragraph.join(' ').trim();

    if (joined) sections.at(-1)?.paragraphs.push(joined);
    paragraph = [];
  };

  for (const line of text.replace(FRONTMATTER, '').split(/\r?\n/u)) {
    const heading = /^#{1,6}\s+(.+)$/u.exec(line);

    if (heading) {
      endParagraph();
      sections.push({ heading: plainLine(heading[1] ?? ''), paragraphs: [] });
    } else if (line.trim()) {
      const plain = plainLine(line);

      if (plain) paragraph.push(plain);
    } else {
      endParagraph();
    }
  }
  endParagraph();

  let loose = 0;

  return sections.flatMap(({ heading, paragraphs }) => {
    const packed: string[] = [];

    for (const item of paragraphs) {
      const last = packed.at(-1);

      if (last !== undefined && last.length + item.length < MAX_CHUNK_CHARS) {
        packed[packed.length - 1] = `${last} ${item}`;
      } else {
        packed.push(item.slice(0, MAX_CHUNK_CHARS));
      }
    }

    return packed.map((chunk) => {
      if (heading) return { label: `§ ${heading}`, text: chunk };
      loose += 1;

      return { label: `¶ ${loose}`, text: chunk };
    });
  });
};

const toChunks = (
  source: VaultGroundingSource,
  pieces: ReadonlyArray<Readonly<{ label: string; text: string }>>,
  prior: Readonly<{ cosineScore: number; rerankScore: number }>
): VaultRetrievalChunk[] =>
  pieces.map((piece, index) => ({
    ...prior,
    id: `${source.id}#${index}`,
    localOnly: source.localOnly,
    pageLabel: piece.label,
    relPath: source.relPath,
    sourceId: source.id,
    sourceKind: source.kind,
    sourceName: source.name,
    text: piece.text,
  }));

const ACCEPTED_UPLOAD = /\.(?:docx|markdown|md|pdf|txt)$/iu;

const uploadKind = (name: string): VaultSourceKind => {
  if (/\.pdf$/iu.test(name)) return 'pdf';
  if (/\.docx$/iu.test(name)) return 'docx';

  return /\.(?:md|markdown)$/iu.test(name) ? 'markdown' : 'txt';
};

const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const buildUpload = (id: string, name: string, bytes: number, text: string) => {
  const kind = uploadKind(name);
  const pieces = text.trim()
    ? chunkDocument(text)
    : [
        {
          label: 'p. 1',
          text: `${name.replace(/\.[^.]+$/u, '').replaceAll(/[-_.]+/gu, ' ')}. ${KIND_LABEL[kind]} text extraction runs on a server; this browser demo indexes the file name only.`,
        },
      ];
  const source: VaultGroundingSource = {
    id,
    ingestion: ingestionAt(pieces.length, 0),
    kind,
    localOnly: true,
    meta: `${KIND_LABEL[kind]} · ${formatBytes(bytes)}`,
    name,
  };

  return { chunks: toChunks(source, pieces, UPLOAD_PRIOR), source };
};

const readUpload = async (file: File, id: string) => {
  const kind = uploadKind(file.name);
  const text =
    kind === 'markdown' || kind === 'txt'
      ? await file.text().catch(() => '')
      : '';

  return buildUpload(id, file.name, file.size, text);
};

const queryTerms = (query: string) =>
  [...new Set(query.toLowerCase().match(WORD))].filter(
    (term) => term.length >= 2 && !STOP_WORDS.has(term)
  );

// Two-letter terms such as `q4` match whole words; longer terms match word
// prefixes so `note` finds `notes` and `conflict` finds `conflicting`.
const termMatches = (word: string, term: string) =>
  term.length < 3 ? word === term : word.startsWith(term);

type RetrievalHit = Readonly<{
  chunk: VaultRetrievalChunk;
  cosine: number;
  cosineRank: number;
  rerank: number;
  rerankRank: number;
}>;

const byScore =
  (key: 'cosine' | 'rerank') =>
  (
    a: Readonly<{ chunk: VaultRetrievalChunk; cosine: number; rerank: number }>,
    b: Readonly<{ chunk: VaultRetrievalChunk; cosine: number; rerank: number }>
  ) =>
    b[key] - a[key] || a.chunk.id.localeCompare(b.chunk.id);

// Cosine keeps the top K by lexical coverage times each chunk's prior; rerank
// only reorders those K, as a cross-encoder reranker would.
const retrieve = (
  chunks: readonly VaultRetrievalChunk[],
  query: string
): RetrievalHit[] => {
  const terms = queryTerms(query);

  if (terms.length === 0) return [];
  const candidates = chunks
    .flatMap((chunk) => {
      const words = chunk.text.toLowerCase().match(WORD) ?? [];
      const coverage =
        terms.filter((term) => words.some((word) => termMatches(word, term)))
          .length / terms.length;

      return coverage === 0
        ? []
        : [
            {
              chunk,
              cosine: chunk.cosineScore * (0.6 + 0.4 * coverage),
              rerank: chunk.rerankScore * (0.35 + 0.65 * coverage),
            },
          ];
    })
    .sort(byScore('cosine'))
    .slice(0, RETRIEVAL_TOP_K);
  const reranked = [...candidates].sort(byScore('rerank'));

  return candidates.map((hit, index) => ({
    ...hit,
    cosineRank: index + 1,
    rerankRank: reranked.indexOf(hit) + 1,
  }));
};

const highlightSegments = (text: string, terms: readonly string[]) =>
  text.split(/([\p{L}\p{N}]+)/u).map((part) => ({
    match: terms.some((term) => termMatches(part.toLowerCase(), term)),
    text: part,
  }));

type VaultNoteText = Readonly<{
  localOnly: boolean;
  relPath: string;
  text: string;
}>;

type GroundingState = Readonly<{
  chunks: readonly VaultRetrievalChunk[];
  indexVersion: number;
  /** Chunks that join the corpus once their source finishes indexing. */
  pending: Readonly<Record<string, readonly VaultRetrievalChunk[]>>;
  ran: Readonly<{
    hits: readonly RetrievalHit[];
    indexVersion: number;
    query: string;
  }> | null;
  sources: readonly VaultGroundingSource[];
}>;

type GroundingAction =
  | Readonly<{
      chunks: readonly VaultRetrievalChunk[];
      source: VaultGroundingSource;
      type: 'add';
    }>
  | Readonly<{ notes: readonly VaultNoteText[]; prune: boolean; type: 'vault' }>
  | Readonly<{ query: string; type: 'run' }>
  | Readonly<{ sourceId: string; type: 'reindex' }>
  | Readonly<{ type: 'tick' }>;

const initGrounding = (
  seed: VaultGroundingSeed | undefined
): GroundingState => {
  const running = new Set(
    seed?.sources.flatMap((source) =>
      source.ingestion.status === 'running' ? [source.id] : []
    )
  );
  const pending: Record<string, VaultRetrievalChunk[]> = {};

  for (const chunk of seed?.chunks ?? []) {
    if (running.has(chunk.sourceId)) {
      pending[chunk.sourceId] = [...(pending[chunk.sourceId] ?? []), chunk];
    }
  }

  return {
    chunks: seed?.chunks.filter((chunk) => !running.has(chunk.sourceId)) ?? [],
    indexVersion: 0,
    pending,
    ran: null,
    sources: seed?.sources ?? [],
  };
};

const withoutKey = <T,>(record: Readonly<Record<string, T>>, key: string) => {
  const { [key]: _removed, ...rest } = record;

  return rest;
};

const sameChunks = (
  a: readonly VaultRetrievalChunk[],
  b: readonly VaultRetrievalChunk[]
) =>
  a.length === b.length &&
  a.every(
    (chunk, index) =>
      chunk.text === b[index]?.text &&
      chunk.pageLabel === b[index]?.pageLabel &&
      chunk.localOnly === b[index]?.localOnly
  );

const syncVaultNotes = (
  state: GroundingState,
  notes: readonly VaultNoteText[],
  prune: boolean
): GroundingState => {
  const keep = new Set(notes.map((note) => VAULT_SOURCE_PREFIX + note.relPath));
  let { chunks, pending } = state;
  let changed = false;
  const byId = new Map(state.sources.map((source) => [source.id, source]));

  if (prune) {
    for (const source of state.sources) {
      if (source.id.startsWith(VAULT_SOURCE_PREFIX) && !keep.has(source.id)) {
        byId.delete(source.id);
        chunks = chunks.filter((chunk) => chunk.sourceId !== source.id);
        pending = withoutKey(pending, source.id);
        changed = true;
      }
    }
  }
  for (const note of notes) {
    const id = VAULT_SOURCE_PREFIX + note.relPath;
    const previous = byId.get(id);
    const pieces = chunkDocument(note.text);
    const ingestion =
      previous?.ingestion.status === 'running'
        ? { ...previous.ingestion, chunkCount: pieces.length }
        : ingestionAt(pieces.length, 100);
    const source: VaultGroundingSource = {
      id,
      ingestion,
      kind: 'markdown',
      localOnly: note.localOnly,
      meta: note.localOnly ? 'Vault · Local only' : 'Vault · CloudSafe',
      name: note.relPath,
      relPath: note.relPath,
    };
    const next = toChunks(source, pieces, VAULT_PRIOR);
    const live = pending[id] ?? chunks.filter((chunk) => chunk.sourceId === id);

    if (previous && sameChunks(live, next)) continue;
    changed = true;
    byId.set(id, source);
    if (ingestion.status === 'running') {
      pending = { ...pending, [id]: next };
    } else {
      chunks = [...chunks.filter((chunk) => chunk.sourceId !== id), ...next];
    }
  }
  if (!changed) return state;
  const sources = [...byId.values()];

  return {
    ...state,
    chunks,
    indexVersion: state.indexVersion + 1,
    pending,
    sources: [
      ...sources
        .filter((source) => source.id.startsWith(VAULT_SOURCE_PREFIX))
        .sort((a, b) => a.name.localeCompare(b.name)),
      ...sources.filter((source) => !source.id.startsWith(VAULT_SOURCE_PREFIX)),
    ],
  };
};

const groundingReducer = (
  state: GroundingState,
  action: GroundingAction
): GroundingState => {
  switch (action.type) {
    case 'add': {
      return {
        ...state,
        pending: { ...state.pending, [action.source.id]: action.chunks },
        sources: [...state.sources, action.source],
      };
    }
    case 'reindex': {
      const target = state.sources.find(
        (source) => source.id === action.sourceId
      );

      if (!target || target.ingestion.status === 'running') return state;

      return {
        ...state,
        pending: {
          ...state.pending,
          [target.id]: state.chunks.filter(
            (chunk) => chunk.sourceId === target.id
          ),
        },
        sources: state.sources.map((source) =>
          source === target
            ? {
                ...source,
                ingestion: ingestionAt(source.ingestion.chunkCount, 0),
              }
            : source
        ),
      };
    }
    case 'run': {
      return {
        ...state,
        ran: {
          hits: retrieve(state.chunks, action.query),
          indexVersion: state.indexVersion,
          query: action.query,
        },
      };
    }
    case 'tick': {
      let { chunks, indexVersion, pending } = state;
      const sources = state.sources.map((source) => {
        if (source.ingestion.status === 'indexed') return source;
        const ingestion = ingestionAt(
          source.ingestion.chunkCount,
          source.ingestion.percent + INGESTION_STEP
        );

        if (ingestion.status === 'indexed') {
          chunks = [
            ...chunks.filter((chunk) => chunk.sourceId !== source.id),
            ...(pending[source.id] ?? []),
          ];
          pending = withoutKey(pending, source.id);
          indexVersion += 1;
        }

        return { ...source, ingestion };
      });

      return { ...state, chunks, indexVersion, pending, sources };
    }
    default: {
      return syncVaultNotes(state, action.notes, action.prune);
    }
  }
};

const measureTops = (list: HTMLElement | null) =>
  new Map(
    Array.from(
      list?.querySelectorAll<HTMLElement>('[data-chunk-id]') ?? [],
      (item) => [item.dataset.chunkId ?? '', item.getBoundingClientRect().top]
    )
  );

// FLIP: measure from the previous visual position (including any transform
// still in flight), so a second toggle mid-animation reverses smoothly.
const playFlip = (list: HTMLElement, from: ReadonlyMap<string, number>) => {
  const items = Array.from(
    list.querySelectorAll<HTMLElement>('[data-chunk-id]')
  );

  for (const item of items) {
    item.style.transition = 'none';
    item.style.transform = '';
  }
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const moves = items.flatMap((item) => {
    const before = from.get(item.dataset.chunkId ?? '');
    const dy =
      before === undefined ? 0 : before - item.getBoundingClientRect().top;

    return Math.abs(dy) < 1 ? [] : [{ dy, item }];
  });

  for (const { dy, item } of moves) {
    item.style.transform = `translateY(${dy}px)`;
  }
  if (moves.length === 0) return;
  void list.offsetHeight;
  for (const { item } of moves) {
    item.style.transition = FLIP_TRANSITION;
    item.style.transform = '';
  }
};

/**
 * Split Plate + raw Markdown workbench over a local vault: wikilinks, CloudSafe
 * egress, a folder authority lock, staged coding-agent proposals and
 * non-destructive `.conflict-<sha>.md` resolution.
 */
export function VaultBridgeWorkbench({
  autoStageProposal = true,
  className,
  grounding,
  initialFiles,
  initialPath,
  initialSidePane = 'raw',
  proposal: draftProposal,
  vaultId,
}: VaultBridgeWorkbenchProps) {
  const [rt, setRt] = React.useState<Runtime | null>(null);
  const [lockConflict, setLockConflict] =
    React.useState<FolderAuthorityConflict | null>(null);
  const [notes, setNotes] = React.useState<readonly Note[]>([]);
  const [view, setView] = React.useState<View | null>(null);
  const [draft, setDraft] = React.useState('');
  const [result, setResult] = React.useState<FileReconcileResult | null>(null);
  const [proposal, setProposal] = React.useState<VaultAgentProposal | null>(
    null
  );
  const [sidePane, setSidePane] = React.useState<SidePane>(initialSidePane);
  const [rawView, setRawView] = React.useState<'live' | 'raw'>('raw');
  const [mobileEdit, setMobileEdit] = React.useState(true);
  const [switcherOpen, setSwitcherOpen] = React.useState(false);
  const [groundingState, dispatchGrounding] = React.useReducer(
    groundingReducer,
    grounding,
    initGrounding
  );
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [written, setWritten] = React.useState<TextRange | null>(null);
  const [, setTick] = React.useState(0);
  const current = React.useRef<Runtime | null>(null);
  const flushTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastAccepted = React.useRef<{ after: string; before: string } | null>(
    null
  );
  const mounted = React.useRef(true);
  const rawField = React.useRef<HTMLTextAreaElement>(null);
  // Set before the staging transaction runs, so its own change never auto-flushes.
  const stagedPath = React.useRef<string | null>(null);
  const groundingRunning = groundingState.sources.some(
    (source) => source.ingestion.status === 'running'
  );

  const open = async (runtime: Runtime, relPath?: string, stage = false) => {
    const scanned = await scanVault(runtime);
    const note = scanned.find((item) => item.relPath === relPath) ?? scanned[0];
    const texts = await Promise.all(
      scanned.map((item) => readText(runtime.fs, item.relPath))
    );

    dispatchGrounding({
      notes: scanned.map((item, index) => ({
        localOnly: item.local,
        relPath: item.relPath,
        text: texts[index] ?? '',
      })),
      prune: true,
      type: 'vault',
    });
    setNotes(scanned);
    if (!note) {
      setView(null);

      return undefined;
    }
    const [disk, cloudSafe, conflictEntries] = await Promise.all([
      readText(runtime.fs, note.relPath),
      runtime.bridge.checkCloudSafe({ path: note.relPath }),
      Promise.all(
        note.conflicts.map(
          async (conflictPath) =>
            [conflictPath, await readText(runtime.fs, conflictPath)] as const
        )
      ),
    ]);
    const parsed = codec.parseWithSpans(disk);
    const handle = note.local ? null : await runtime.workspace.open(note.docId);
    const editor =
      handle?.editor() ??
      createNoteEditor(
        note.docId,
        parsed.ok ? (parsed.document as unknown as DocumentJSON) : undefined
      );
    let refusal: string | undefined;

    if (stage && !note.local && note.relPath === draftProposal?.relPath) {
      stagedPath.current = note.relPath;
      const staged = await stageDraft(
        runtime,
        editor,
        draftProposal,
        vaultId
      ).catch((error: unknown) =>
        error instanceof Error ? error.message : 'Could not stage the proposal'
      );

      if (typeof staged === 'string') {
        stagedPath.current = null;
        refusal = staged;
      } else {
        setProposal(staged);
      }
    }
    if (
      view?.note.relPath === note.relPath &&
      view.disk !== disk &&
      note.conflicts.length === 0
    ) {
      setWritten(changedSection(view.disk, disk));
    }
    setView((prev) => ({
      cloudSafe,
      conflictTexts: Object.fromEntries(conflictEntries),
      disk,
      editor,
      note,
      rev: (prev?.rev ?? 0) + (prev?.editor === editor ? 0 : 1),
    }));
    setDraft(disk);

    return refusal;
  };

  const adopt = async (runtime: Runtime, relPath?: string, stage = false) => {
    clearTimeout(flushTimer.current);
    lastAccepted.current = null;
    stagedPath.current = null;
    current.current = runtime;
    setProposal(null);
    setResult(null);
    setRt(runtime);
    setNotice((await open(runtime, relPath, stage)) ?? null);
  };

  const onBooted = React.useEffectEvent((runtime: Runtime, relPath?: string) =>
    adopt(runtime, relPath, autoStageProposal)
  );

  React.useEffect(() => {
    let active = true;
    mounted.current = true;

    void boot(memoryFileSystemAdapter(initialFiles)).then((booted) => {
      if (!booted.ok) {
        if (active) setLockConflict(booted.conflict);

        return;
      }
      if (!active) {
        void booted.destroy();

        return;
      }

      void onBooted(booted, initialPath);
    });

    return () => {
      active = false;
      mounted.current = false;
      clearTimeout(flushTimer.current);
      void current.current?.destroy();
      current.current = null;
    };
  }, [initialFiles, initialPath]);

  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 2400);

    return () => clearTimeout(timer);
  }, [notice]);

  React.useEffect(() => {
    if (!written) return undefined;
    if (rawField.current) revealRange(rawField.current, written);
    const timer = setTimeout(() => setWritten(null), 1400);

    return () => clearTimeout(timer);
  }, [written]);

  React.useEffect(() => {
    if (!groundingRunning) return undefined;
    const timer = setInterval(
      () => dispatchGrounding({ type: 'tick' }),
      INGESTION_TICK_MS
    );

    return () => clearInterval(timer);
  }, [groundingRunning]);

  const flushSoon = React.useEffectEvent(() => {
    clearTimeout(flushTimer.current);
    if (!rt || !view) return;
    const currentNote = view.note;
    const isRawDirty = draft !== view.disk;
    if (
      currentNote.local ||
      isRawDirty ||
      stagedPath.current === currentNote.relPath
    ) {
      return;
    }
    flushTimer.current = setTimeout(() => {
      void rt.bridge
        .flushDoc(currentNote.docId)
        .then(async (next) => {
          const disk = await readText(rt.fs, currentNote.relPath);

          dispatchGrounding({
            notes: [
              {
                localOnly: currentNote.local,
                relPath: currentNote.relPath,
                text: disk,
              },
            ],
            prune: false,
            type: 'vault',
          });
          setResult(next);
          setView((prev) =>
            prev?.note.relPath === currentNote.relPath
              ? { ...prev, disk }
              : prev
          );
          // Keep a raw edit typed while the flush was in flight.
          setDraft((prev) => (prev === view.disk ? disk : prev));
        })
        .catch((error: unknown) => {
          setNotice(
            error instanceof Error ? error.message : 'Auto-flush failed'
          );
        });
    }, 500);
  });

  const activeViewEditor = view?.editor ?? null;

  React.useEffect(() => {
    if (!activeViewEditor) return undefined;

    return activeViewEditor.subscribe((receipt) => {
      if (hasEdits(receipt)) flushSoon();
    });
  }, [activeViewEditor]);

  if (!rt || !view) {
    return (
      <div
        className={cn(
          'flex h-160 items-center justify-center rounded-xl border border-border bg-background text-sm text-muted-foreground',
          className
        )}
        data-slot="vault-bridge-workbench"
        data-state={lockConflict ? 'locked' : 'loading'}
      >
        {lockConflict ? (
          <span className="flex items-center gap-2">
            <LockIcon className="size-4" />
            {describeLockConflict(lockConflict)}
          </span>
        ) : (
          <Loader2Icon className="size-4 animate-spin" />
        )}
      </div>
    );
  }

  const { note } = view;
  const rawDirty = draft !== view.disk;
  const pending = proposal?.relPath === note.relPath;
  const sends = rt.sends.get(note.docId) ?? 0;
  const blockIds = view.disk.match(BLOCK_ID_TAG)?.length ?? 0;
  const untouched =
    result?.relPath === note.relPath &&
    (result.status === 'flushed-to-disk' || result.status === 'merged')
      ? result.preservedSpanCount
      : null;
  const lockHeld = rt.bridge.lock.isHeld();
  const groundingStale =
    !!groundingState.ran &&
    groundingState.indexVersion > groundingState.ran.indexVersion;
  const groundingAttention = groundingRunning || groundingStale;
  const mobilePane = mobileEdit ? 'none' : sidePane;
  const proposalNote = notes.find(
    (item) => item.relPath === draftProposal?.relPath
  );
  const [conflictPath] = note.conflicts;
  const sidecarText = conflictPath
    ? (view.conflictTexts[conflictPath] ?? '')
    : '';
  const sidecar = describeSidecar(sidecarText, view.disk);

  const run = async (task: () => Promise<string | undefined>) => {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const message = await task();

      if (message) setNotice(message);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Action failed');
    } finally {
      setBusy(false);
      setTick((tick) => tick + 1);
    }
  };

  const settle = async (next: FileReconcileResult) => {
    if (next.status === 'blocked-private') rt.blocked.add(next.relPath);
    setResult(next);
    await open(rt, note.relPath);
    const base = RESULT_NOTICE[next.status];

    if (
      base &&
      (next.status === 'flushed-to-disk' || next.status === 'merged') &&
      next.preservedSpanCount > 0
    ) {
      return `${base} · ${next.preservedSpanCount} spans kept`;
    }

    return base;
  };

  // Writes an unsaved raw draft, then lets the bridge flush, pull or fork the note.
  const syncNote = async () => {
    clearTimeout(flushTimer.current);
    if (rawDirty) await rt.fs.writeFile(note.relPath, encoder.encode(draft));

    return rt.bridge.reconcileFile(note.relPath);
  };

  const decideStaged = (
    staged: VaultAgentProposal,
    action: 'accept' | 'reject'
  ) => {
    const decision =
      action === 'accept'
        ? authoredAccept(view.editor, staged.id)
        : authoredReject(view.editor, staged.id);
    const applied =
      decision.status === 'committed' || decision.status === 'unchanged';
    if (!applied) throw new Error('Could not resolve the staged proposal');
    stagedPath.current = null;
    setProposal(null);
  };

  const reconcile = () => run(async () => settle(await syncNote()));

  const clash = () =>
    run(async () => {
      if (pending) decideStaged(proposal, 'reject');
      const synced = await syncNote();

      if (synced.status === 'conflict') return settle(synced);
      const [disk, handle] = await Promise.all([
        readText(rt.fs, note.relPath),
        rt.workspace.open(note.docId),
      ]);
      const editor = handle.editor() ?? view.editor;
      const target = findClashTarget(editor, disk);

      if (!target) return 'Add a plain paragraph first, then simulate again';
      const sides = clashSides(target.text);

      editor.update((tx) => {
        const blk = blocksOf(tx)[target.blockIndex];
        if (!blk) return;
        replace(tx, blk.start, blk.end, blk.root, [{ text: sides.editor }]);
      });
      // The edit above scheduled an auto-flush; both sides must stay diverged until the bridge compares them.
      clearTimeout(flushTimer.current);
      const lines = disk.split('\n');

      lines[target.lineIndex] = (lines[target.lineIndex] ?? '').replace(
        target.text,
        sides.disk
      );
      await rt.fs.writeFile(note.relPath, encoder.encode(lines.join('\n')));

      return settle(await rt.bridge.reconcileFile(note.relPath));
    });

  const markPrivate = () =>
    run(async () => {
      if (pending) decideStaged(proposal, 'reject');
      await syncNote();
      const rawDisk = await readText(rt.fs, note.relPath);
      const hasBom = rawDisk.startsWith('\uFEFF');
      const disk = hasBom ? rawDisk.slice(1) : rawDisk;
      let nextBody: string;

      if (FRONTMATTER.test(disk)) {
        nextBody = disk.replace(FRONTMATTER, (block) =>
          /^[ \t]*private[ \t]*:/imu.test(block)
            ? block.replace(/^[ \t]*private[ \t]*:.*$/imu, 'private: true')
            : block.replace(/^---\r?\n/u, '---\nprivate: true\n')
        );
      } else if (/^\+\+\+\r?\n[\s\S]*?\r?\n\+\+\+\r?\n/u.test(disk)) {
        nextBody = disk.replace(
          /^\+\+\+\r?\n[\s\S]*?\r?\n\+\+\+\r?\n/u,
          (block) =>
            /^[ \t]*private[ \t]*=/imu.test(block)
              ? block.replace(/^[ \t]*private[ \t]*=.*$/imu, 'private = true')
              : block.replace(/^\+\+\+\r?\n/u, '+++\nprivate = true\n')
        );
      } else {
        nextBody = `---\nprivate: true\n---\n\n${disk}`;
      }

      const next = hasBom ? `\uFEFF${nextBody}` : nextBody;

      await rt.fs.writeFile(note.relPath, encoder.encode(next));

      return settle(await rt.bridge.reconcileFile(note.relPath));
    });

  // An untouched accepted write is rewound first, so the replay has edits to show.
  const replayProposal = () =>
    run(async () => {
      if (!draftProposal) return undefined;
      const { relPath } = draftProposal;

      await syncNote();
      if (
        lastAccepted.current &&
        lastAccepted.current.after === (await readText(rt.fs, relPath))
      ) {
        await rt.fs.writeFile(
          relPath,
          encoder.encode(lastAccepted.current.before)
        );
        await rt.bridge.reconcileFile(relPath);
      }
      setMobileEdit(true);

      return open(rt, relPath, stagedPath.current !== relPath);
    });

  const decide = (action: 'accept' | 'reject') =>
    run(async () => {
      if (!proposal) return undefined;
      const disk = await sha256Hex(await rt.fs.readFile(note.relPath));
      const stale = action === 'accept' && disk !== proposal.baseSha256;

      if (action === 'reject' || stale) {
        decideStaged(proposal, 'reject');
        await settle(await syncNote());

        return stale
          ? 'The file changed after the agent read it. Refused'
          : 'Proposal rejected';
      }
      decideStaged(proposal, 'accept');
      clearTimeout(flushTimer.current);
      const flushed = await rt.bridge.flushDoc(note.docId);

      lastAccepted.current = {
        after: await readText(rt.fs, note.relPath),
        before: view.disk,
      };
      if (!window.matchMedia('(min-width: 64rem)').matches) {
        setSidePane('raw');
        setMobileEdit(false);
      }

      return settle(flushed);
    });

  const resolve = (path: VaultPath, { keep, notice: kept }: KeepAction) =>
    run(async () => {
      if (!rt.bridge.lock.isHeld()) return 'Folder lock was lost';
      let next = await syncNote();

      if (next.status === 'conflict') return settle(next);
      if (keep !== 'editor') {
        const bytes = await rt.fs.readFile(path);

        if (!bytes) return 'Conflict file is missing';
        let resolved: Uint8Array = bytes;

        if (keep === 'both') {
          const safe = await verifyCloudSafeFile(rt.fs, path);

          if (!safe.ok && !note.local) {
            return 'Conflict file is private and cannot merge into a public note';
          }
          const merged = mergeSidecar(
            await readText(rt.fs, note.relPath),
            decoder.decode(bytes)
          );

          if (merged === null) return 'Conflict file is not valid Markdown';
          resolved = encoder.encode(merged);
        }
        await rt.fs.writeFile(note.relPath, resolved);
        next = await rt.bridge.reconcileFile(note.relPath);
        if (next.status === 'error') return next.message;
        if (next.status === 'authority-lost' || next.status === 'conflict') {
          return settle(next);
        }
      }
      await rt.fs.deleteFile(path);
      await settle(next);

      return kept;
    });

  const openNote = (relPath: string) =>
    void run(async () => {
      if (!pending) await syncNote();

      return open(rt, relPath);
    });

  const openFolder = () =>
    run(async () => {
      const picker = readDirectoryPicker();

      if (!picker) return 'Opening folders needs a Chromium browser';
      let directory: FileSystemDirectoryHandle;

      try {
        directory = await picker();
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return undefined;
        }
        throw error;
      }
      if (!mounted.current) return undefined;
      const booted = await boot(
        directoryHandleFileSystemAdapter({ directory })
      );

      if (!booted.ok) return describeLockConflict(booted.conflict);
      const found = await scanVault(booted);

      if (found.length === 0 || !mounted.current) {
        await booted.destroy();

        return found.length === 0
          ? 'No Markdown notes found in that folder'
          : undefined;
      }
      clearTimeout(flushTimer.current);
      await rt.destroy();
      await adopt(booted);

      return undefined;
    });

  return (
    <div
      className={cn(
        'flex min-h-160 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background',
        className
      )}
      data-slot="vault-bridge-workbench"
      data-state={busy ? 'busy' : 'ready'}
    >
      <header className="flex h-11 shrink-0 flex-nowrap items-center gap-1.5 border-b border-border px-2">
        <Popover onOpenChange={setSwitcherOpen} open={switcherOpen}>
          <PopoverTrigger asChild>
            <Button
              className="min-w-0 shrink gap-1.5 px-2 has-[>svg]:px-2"
              data-slot="vault-note-switcher"
              size="sm"
              variant="ghost"
            >
              <span className="relative inline-flex shrink-0 items-center justify-center">
                <FileTextIcon className="size-4 text-muted-foreground" />
                {notes.some((item) => item.conflicts.length > 0) && (
                  <span
                    className="absolute -end-0.5 -top-0.5 size-1.5 rounded-full bg-amber-500 ring-1 ring-background"
                    data-slot="vault-conflict-dot"
                  >
                    <span className="sr-only">Vault has a conflict file</span>
                  </span>
                )}
              </span>
              <span className="truncate">{note.name}</span>
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-76 p-1">
            <nav aria-label={`${vaultId} vault`}>
              <p className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
                {vaultId}
              </p>
              <ul>
                {notes.map((item) => (
                  <li key={item.relPath}>
                    <button
                      aria-current={
                        item.relPath === note.relPath ? 'page' : undefined
                      }
                      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-start text-sm outline-none hover:bg-accent focus-visible:bg-accent aria-[current=page]:font-medium max-lg:h-10"
                      data-vault-note={item.relPath}
                      onClick={() => {
                        setSwitcherOpen(false);
                        openNote(item.relPath);
                      }}
                      type="button"
                    >
                      {item.local ? (
                        <LockIcon
                          aria-label="Local only"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <MiddleTruncate className="min-w-0">
                        {item.relPath}
                      </MiddleTruncate>
                      <span className="ms-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
                        {item.local && (
                          <span className="text-xs text-muted-foreground">
                            Local only
                          </span>
                        )}
                        {item.conflicts.length > 0 && (
                          <GitCompareArrowsIcon
                            aria-label="Has a conflict file"
                            className="size-3.5 text-amber-600 dark:text-amber-400"
                          />
                        )}
                        {item.backlinks > 0 && (
                          <span
                            className="flex items-center gap-0.5"
                            title={`${item.backlinks} ${item.backlinks === 1 ? 'backlink' : 'backlinks'}`}
                          >
                            <LinkIcon className="size-3" />
                            {item.backlinks}
                          </span>
                        )}
                        <CheckIcon
                          className={cn(
                            'size-3.5 text-foreground',
                            item.relPath !== note.relPath && 'invisible'
                          )}
                        />
                      </span>
                    </button>
                    {item.conflicts.map((path) => {
                      const stem = item.relPath.replace(/\.md$/iu, '');
                      const suffix = path.startsWith(`${stem}.`)
                        ? path.slice(stem.length)
                        : path;

                      return (
                        <p
                          className="flex h-7 items-center gap-1.5 ps-5.5 pe-2 text-xs text-muted-foreground"
                          data-vault-sidecar={path}
                          key={path}
                          title={path}
                        >
                          <TriangleAlertIcon className="size-3 shrink-0 text-amber-600 dark:text-amber-400" />
                          <MiddleTruncate className="font-mono">
                            {suffix}
                          </MiddleTruncate>
                        </p>
                      );
                    })}
                  </li>
                ))}
              </ul>
            </nav>
          </PopoverContent>
        </Popover>
        <Popover>
          <PopoverTrigger asChild>
            <button
              className={cn(
                'inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors',
                note.local
                  ? 'border-red-500/30 bg-red-500/10 text-red-700 hover:bg-red-500/15 dark:text-red-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 dark:text-emerald-300'
              )}
              data-cloud-safe={note.local ? 'private' : 'ok'}
              data-cloudsafe-state={view.cloudSafe.ok ? 'ready' : 'blocked'}
              type="button"
            >
              {note.local ? (
                <LockIcon className="size-3" />
              ) : (
                <ShieldCheckIcon className="size-3" />
              )}
              {note.local ? 'Private' : 'CloudSafe'}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-0 text-xs">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 p-3">
              <dt className="text-muted-foreground">File</dt>
              <dd className="flex min-w-0 font-mono">
                <MiddleTruncate>{note.relPath}</MiddleTruncate>
              </dd>
              {view.cloudSafe.ok ? (
                <>
                  <dt className="text-muted-foreground">Receipt</dt>
                  <dd>
                    {isCloudSafeReceipt(view.cloudSafe.receipt)
                      ? 'Verified, unforgeable'
                      : 'Rejected'}
                  </dd>
                  <dt className="text-muted-foreground">Disk SHA-256</dt>
                  <dd className="font-mono">
                    {view.cloudSafe.receipt.diskSha256.slice(0, 16)}…
                  </dd>
                </>
              ) : (
                <>
                  <dt className="text-muted-foreground">Receipt</dt>
                  <dd className="text-red-700 dark:text-red-300">
                    Withheld · {view.cloudSafe.reason}
                  </dd>
                  <dt className="text-muted-foreground">Detail</dt>
                  <dd>{view.cloudSafe.detail}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Cloud sends</dt>
              <dd className="tabular-nums" data-cloud-sends={sends}>
                {sends}
              </dd>
              <dt className="text-muted-foreground">Folder lock</dt>
              <dd
                className="flex items-center gap-1.5"
                data-authority-lock={lockHeld ? 'held' : 'lost'}
                title={`${rt.bridge.lock.lockPath} · ${rt.bridge.lock.atomic ? 'atomic writes' : 'checked before rename'}`}
              >
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    lockHeld ? 'bg-emerald-500' : 'bg-amber-500'
                  )}
                />
                {lockHeld
                  ? `Held by ${rt.bridge.lock.lease()?.holderLabel ?? 'this tab'}`
                  : 'Lost'}
              </dd>
            </dl>
            <div className="border-t border-border p-1.5">
              <Button
                className="w-full"
                data-vault-action="private"
                disabled={busy || note.local}
                onClick={() => void markPrivate()}
                size="sm"
                variant="ghost"
              >
                <LockIcon data-icon="inline-start" />
                Mark private (local only)
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        <div className="ms-auto flex shrink-0 items-center gap-1.5">
          <div
            aria-label="Side pane"
            className="hidden items-center gap-0.5 rounded-lg border border-border bg-muted/40 p-0.5 lg:inline-flex"
            role="group"
          >
            {SIDE_PANES.map(({ label, value }) => (
              <button
                aria-pressed={sidePane === value}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                data-vault-action={value}
                key={value}
                onClick={() =>
                  setSidePane((pane) => (pane === value ? 'none' : value))
                }
                type="button"
              >
                {label}
                {value === 'grounding' && groundingAttention && (
                  <span className="size-1.5 rounded-full bg-amber-500">
                    <span className="sr-only">Index changed</span>
                  </span>
                )}
              </button>
            ))}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger>
              <Button
                aria-label="More vault actions"
                className="relative max-lg:size-9"
                data-vault-action="more"
                size="icon-sm"
                variant="ghost"
              >
                <MoreHorizontalIcon />
                {rawDirty && (
                  <span className="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-amber-500" />
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-56 max-lg:*:data-[slot=dropdown-menu-item]:h-10"
            >
              {draftProposal && (
                <DropdownMenuItem
                  data-vault-action="agent-diff"
                  disabled={
                    busy || pending || !proposalNote || proposalNote.local
                  }
                  onSelect={() => void replayProposal()}
                >
                  <PlateAiIcon />
                  Replay agent edit
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                data-vault-action="clash"
                disabled={busy || note.local}
                onSelect={() => void clash()}
              >
                <GitForkIcon />
                Simulate conflicting edits
              </DropdownMenuItem>
              <DropdownMenuItem
                data-vault-action="reconcile"
                disabled={busy || pending}
                onSelect={() => void reconcile()}
              >
                <RefreshCwIcon />
                Reconcile with disk
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-vault-action="open-folder"
                disabled={busy}
                onSelect={() => void openFolder()}
              >
                <FileUpIcon />
                Open local folder…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <div
        aria-label="Vault pane"
        className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border bg-muted/40 p-1 lg:hidden"
        role="tablist"
      >
        {([{ label: 'Edit', value: 'none' }, ...SIDE_PANES] as const).map(
          ({ label, value }) => (
            <button
              aria-selected={mobilePane === value}
              className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
              data-vault-pane={value === 'none' ? 'edit' : value}
              key={value}
              onClick={() => {
                setMobileEdit(value === 'none');
                if (value !== 'none') setSidePane(value);
              }}
              role="tab"
              type="button"
            >
              {label}
              {value === 'grounding' && groundingAttention && (
                <span className="size-1.5 rounded-full bg-amber-500">
                  <span className="sr-only">Index changed</span>
                </span>
              )}
            </button>
          )
        )}
      </div>
      <div
        className={cn(
          'grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)_auto] lg:grid-rows-[auto_minmax(0,1fr)]',
          sidePane !== 'none' && 'lg:grid-cols-[minmax(0,1.95fr)_minmax(0,1fr)]'
        )}
      >
        {pending && (
          <VaultDecisionBar
            actions={
              <>
                <Button
                  disabled={busy}
                  onClick={() => void decide('reject')}
                  size="xs"
                  variant="ghost"
                >
                  <XIcon data-icon="inline-start" />
                  Reject
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void decide('accept')}
                  size="xs"
                >
                  <CheckIcon data-icon="inline-start" />
                  Accept and write
                </Button>
              </>
            }
            className="border-border bg-muted/40"
            data-vault-proposal={proposal.status}
            mobileEdit={mobileEdit}
          >
            <PlateAiIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate" title={proposal.summary}>
              <b className="font-medium">{proposal.authorId}</b> ·{' '}
              {proposal.summary}
            </span>
          </VaultDecisionBar>
        )}
        {!pending && conflictPath && (
          <VaultDecisionBar
            actions={KEEP_ACTIONS.map((action) => (
              <Button
                data-vault-resolve={action.keep}
                disabled={busy}
                key={action.keep}
                onClick={() => void resolve(conflictPath, action)}
                size="xs"
                variant={action.keep === 'both' ? 'default' : 'outline'}
              >
                {action.label}
              </Button>
            ))}
            className="border-amber-500/30 bg-amber-500/5"
            data-vault-conflict={conflictPath}
            detail={
              <>
                {sidecar.changes.length > 0 && (
                  <div className="px-3 pt-1.5">
                    <p className="mb-1 text-xs font-medium text-amber-900/80 dark:text-amber-200/80">
                      Disk version
                    </p>
                    <ol className="max-h-24 overflow-y-auto pb-1 font-mono leading-5">
                      {sidecar.changes.map(({ line, number }) => (
                        <li className="flex gap-2" key={number}>
                          <span className="w-5 shrink-0 text-end text-muted-foreground tabular-nums">
                            {number}
                          </span>
                          <span className="min-w-0 whitespace-pre-wrap text-amber-950 dark:text-amber-100">
                            {line}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                <details className="px-3 pb-1.5 text-muted-foreground">
                  <summary className="w-fit cursor-pointer hover:text-foreground">
                    Full .conflict file
                  </summary>
                  <pre className="mt-1.5 max-h-40 overflow-auto font-mono leading-5 whitespace-pre-wrap">
                    {sidecarText}
                  </pre>
                </details>
              </>
            }
            mobileEdit={mobileEdit}
            mobileHeader={mobileEdit || mobilePane === 'raw'}
          >
            <TriangleAlertIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0 truncate font-medium">
              {note.conflicts.length}{' '}
              {note.conflicts.length === 1 ? 'conflict' : 'conflicts'} · You and
              disk both changed {sidecar.section}
            </span>
          </VaultDecisionBar>
        )}
        <section
          className={cn(
            'col-start-1 flex min-h-0 min-w-0 flex-col max-lg:row-start-3 lg:row-start-2',
            mobilePane !== 'none' && 'max-lg:hidden'
          )}
        >
          {note.local && (
            <p className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 text-xs text-muted-foreground">
              <LockIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                Stays on this device. Edit the file in Raw .md, then reconcile.
              </span>
            </p>
          )}
          <EditorRoot
            editor={view.editor}
            key={`${note.docId}-${note.local}-${view.rev}`}
            readOnly={note.local}
          >
            <EditorContainer>
              <Editor
                aria-label={`${note.name} note`}
                className="min-h-full w-full px-4 pt-5 pb-10 text-sm leading-relaxed sm:px-8 [&_h1]:mt-0 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-5 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold"
                variant="none"
              />
            </EditorContainer>
          </EditorRoot>
        </section>
        {sidePane === 'grounding' && (
          <VaultGroundingDrawer
            className={cn(
              'max-lg:col-start-1 max-lg:row-start-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-s',
              mobileEdit && 'max-lg:hidden'
            )}
            disabled={busy}
            dispatch={dispatchGrounding}
            onOpenNote={(relPath) => {
              setMobileEdit(true);
              openNote(relPath);
            }}
            seed={grounding}
            state={groundingState}
          />
        )}
        {sidePane === 'raw' && (
          <section
            className={cn(
              'group/raw @container/raw flex min-h-0 min-w-0 flex-col border-border bg-muted/20 max-lg:col-start-1 max-lg:row-start-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-s',
              mobileEdit && 'max-lg:hidden'
            )}
            data-state={written ? 'written' : 'idle'}
            data-vault-raw={note.relPath}
          >
            <div className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border px-3 text-xs text-muted-foreground">
              <div className="flex min-w-0 items-center gap-2">
                <MiddleTruncate className="font-mono text-foreground">
                  {note.relPath}
                </MiddleTruncate>
                <span
                  className={cn(
                    'shrink-0',
                    rawDirty && 'text-amber-700 dark:text-amber-300'
                  )}
                >
                  {rawDirty ? 'Edited' : conflictPath ? 'mine' : 'on disk'}
                </span>
                {rawDirty && (
                  <Button
                    data-vault-action="reconcile"
                    disabled={busy}
                    onClick={() => void reconcile()}
                    size="xs"
                  >
                    Reconcile
                  </Button>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <div
                  aria-label="Disk markdown view"
                  className="inline-flex h-6 items-center rounded-md border border-border bg-muted/60 p-0.5"
                  role="group"
                >
                  {(['raw', 'live'] as const).map((modeOption) => (
                    <button
                      aria-pressed={rawView === modeOption}
                      className="inline-flex h-5 items-center rounded-xs px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                      data-vault-raw-mode={modeOption}
                      key={modeOption}
                      onClick={() => setRawView(modeOption)}
                      type="button"
                    >
                      {modeOption === 'raw' ? 'Raw' : 'Live'}
                    </button>
                  ))}
                </div>
                <Badge
                  className="shrink-0 font-normal whitespace-nowrap text-muted-foreground transition-colors duration-200 group-data-[state=written]/raw:border-emerald-500/40 group-data-[state=written]/raw:bg-emerald-500/10 group-data-[state=written]/raw:text-emerald-700 motion-reduce:transition-none dark:group-data-[state=written]/raw:text-emerald-300"
                  data-block-id-tags={blockIds}
                  data-untouched-spans={untouched ?? undefined}
                  title={
                    untouched !== null ? `${untouched} spans kept` : undefined
                  }
                  variant="outline"
                >
                  {blockIds === 0 && <CheckIcon />}
                  {blockIds} block id tags
                </Badge>
              </div>
            </div>
            <div className="relative flex min-h-0 flex-1">
              {rawView === 'raw' ? (
                <textarea
                  aria-label={`${note.relPath} on disk`}
                  className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3 font-mono text-xs leading-relaxed text-foreground outline-none"
                  onChange={(event) => setDraft(event.target.value)}
                  readOnly={pending}
                  ref={rawField}
                  spellCheck={false}
                  value={draft}
                />
              ) : (
                <VaultLiveMarkdownPane
                  draft={draft}
                  key={note.relPath}
                  onChange={setDraft}
                  readOnly={pending}
                  relPath={note.relPath}
                />
              )}
              <span
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-emerald-500/5 opacity-0 ring-2 ring-emerald-500/40 transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ring-inset group-data-[state=written]/raw:opacity-100 motion-reduce:transition-none"
              />
            </div>
          </section>
        )}
        <div
          className="pointer-events-none z-10 col-start-1 mb-3 self-end justify-self-center px-3 max-lg:row-start-3 lg:row-start-2"
          role="status"
        >
          {notice && (
            <span className="block rounded-full border border-border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md">
              {notice}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

// One row above the editor on desktop; on mobile the same actions pin to the bottom of the workbench.
function VaultDecisionBar({
  actions,
  children,
  className,
  detail,
  mobileEdit,
  mobileHeader = mobileEdit,
  ...props
}: React.ComponentProps<'div'> & {
  actions: React.ReactNode;
  detail?: React.ReactNode;
  mobileEdit: boolean;
  mobileHeader?: boolean;
}) {
  return (
    <div
      className="min-w-0 max-lg:contents lg:col-start-1 lg:row-start-1 lg:flex lg:flex-wrap"
      {...props}
    >
      <div
        className={cn(
          'flex h-10 min-w-0 flex-1 items-center gap-2 border-b px-3 text-xs max-lg:col-start-1 max-lg:row-start-1',
          !mobileHeader && 'max-lg:hidden',
          className
        )}
      >
        {children}
      </div>
      <div
        className={cn(
          'flex items-center gap-1.5 max-lg:col-start-1 max-lg:row-start-4 max-lg:border-t max-lg:p-2 max-lg:*:h-11 max-lg:*:flex-1 max-lg:*:text-sm lg:h-10 lg:border-b lg:pe-3',
          className
        )}
      >
        {actions}
      </div>
      {detail && (
        <div
          className={cn(
            'min-w-0 basis-full border-b text-xs max-lg:col-start-1 max-lg:row-start-2',
            !mobileEdit && 'max-lg:hidden',
            className
          )}
        >
          {detail}
        </div>
      )}
    </div>
  );
}

function VaultGroundingDrawer({
  className,
  disabled,
  dispatch,
  onOpenNote,
  seed,
  state,
}: {
  className?: string;
  disabled: boolean;
  dispatch: React.Dispatch<GroundingAction>;
  onOpenNote: (relPath: string) => void;
  seed: VaultGroundingSeed | undefined;
  state: GroundingState;
}) {
  const id = React.useId();
  const [tab, setTab] = React.useState<'retrieval' | 'sources'>('sources');
  const [query, setQuery] = React.useState(
    state.ran?.query ?? seed?.defaultQuery ?? ''
  );
  const [rerank, setRerank] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const fileInput = React.useRef<HTMLInputElement>(null);
  const resultsList = React.useRef<HTMLOListElement>(null);
  const flipFrom = React.useRef<ReadonlyMap<string, number> | null>(null);
  const stale = !!state.ran && state.indexVersion > state.ran.indexVersion;
  const hasSample = state.sources.some(
    (source) => source.name === SAMPLE_POLICY.name
  );
  const terms = queryTerms(state.ran?.query ?? '');
  const hits = [...(state.ran?.hits ?? [])].sort((a, b) =>
    rerank ? a.rerankRank - b.rerankRank : a.cosineRank - b.cosineRank
  );

  React.useLayoutEffect(() => {
    const from = flipFrom.current;

    flipFrom.current = null;
    if (from && resultsList.current) playFlip(resultsList.current, from);
  }, [rerank]);

  const runQuery = (next: string) => {
    setQuery(next);
    if (next.trim()) dispatch({ query: next.trim(), type: 'run' });
  };

  const addFiles = (files: FileList | null) => {
    const stamp = Date.now().toString(36);
    const accepted = Array.from(files ?? []).filter((file) =>
      ACCEPTED_UPLOAD.test(file.name)
    );

    void Promise.all(
      accepted.map((file, index) =>
        readUpload(file, `upload-${stamp}-${index}`)
      )
    ).then((uploads) => {
      for (const upload of uploads) dispatch({ ...upload, type: 'add' });
    });
  };

  return (
    <section
      className={cn(
        '@container/grounding flex min-h-0 min-w-0 flex-col border-border bg-muted/20',
        className
      )}
      data-slot="vault-grounding-drawer"
      data-state={tab}
    >
      <div
        aria-label="Grounding pipeline"
        className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2"
        role="tablist"
      >
        {(['sources', 'retrieval'] as const).map((value) => (
          <button
            aria-controls={`${id}-${value}`}
            aria-selected={tab === value}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
            data-grounding-tab={value}
            id={`${id}-${value}-tab`}
            key={value}
            onClick={() => {
              setTab(value);
              if (value === 'retrieval' && !state.ran) runQuery(query);
            }}
            role="tab"
            type="button"
          >
            {value === 'sources' ? (
              <>
                Sources
                <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
                  {state.sources.length}
                </span>
              </>
            ) : (
              <>
                Test retrieval
                {stale && (
                  <span
                    aria-label="Index updated"
                    className="size-1.5 rounded-full bg-amber-500"
                  />
                )}
              </>
            )}
          </button>
        ))}
      </div>
      {tab === 'sources' ? (
        <div
          aria-labelledby={`${id}-sources-tab`}
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2"
          id={`${id}-sources`}
          role="tabpanel"
        >
          <ul className="flex flex-col gap-1.5">
            {state.sources.map((source) => {
              const { ingestion } = source;
              const { relPath } = source;

              return (
                <li
                  className="rounded-lg border border-border bg-background px-2.5 py-2"
                  data-slot="grounding-source-row"
                  data-source-id={source.id}
                  data-source-state={ingestion.status}
                  key={source.id}
                >
                  <div className="flex items-start gap-2">
                    <span
                      className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
                      title={KIND_LABEL[source.kind]}
                    >
                      {KIND_ICON[source.kind]}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      {relPath ? (
                        <button
                          className="flex max-w-full min-w-0 text-start text-xs font-medium hover:underline disabled:no-underline"
                          disabled={disabled}
                          onClick={() => onOpenNote(relPath)}
                          type="button"
                        >
                          <MiddleTruncate>{source.name}</MiddleTruncate>
                        </button>
                      ) : (
                        <span className="flex min-w-0 text-xs font-medium">
                          <MiddleTruncate>{source.name}</MiddleTruncate>
                        </span>
                      )}
                      <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                        {source.localOnly && (
                          <LockIcon className="size-3 shrink-0" />
                        )}
                        <span className="truncate">{source.meta}</span>
                      </span>
                    </div>
                    {ingestion.status === 'running' ? (
                      <div className="flex shrink-0 flex-col items-end text-xs text-muted-foreground tabular-nums">
                        <span className="text-xs font-medium text-foreground">
                          {ingestion.percent}%
                        </span>
                        <span data-slot="ingestion-stage-caption">
                          {STAGE_VERB[ingestion.stage]} ·{' '}
                          {ingestion.completedChunks} of {ingestion.chunkCount}{' '}
                          chunks
                        </span>
                      </div>
                    ) : (
                      <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
                        <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                        {ingestion.chunkCount}{' '}
                        {ingestion.chunkCount === 1 ? 'chunk' : 'chunks'}
                        <Button
                          aria-label={`Re-index ${source.name}`}
                          className="text-muted-foreground"
                          data-action="reindex-source"
                          onClick={() =>
                            dispatch({ sourceId: source.id, type: 'reindex' })
                          }
                          size="icon-xs"
                          title="Re-index"
                          variant="ghost"
                        >
                          <RotateCcwIcon />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div
                    className="mt-2 grid grid-cols-4 gap-1"
                    data-slot="ingestion-pipeline-bar"
                  >
                    {VAULT_INGESTION_STAGES.map((stage, index) => {
                      const stageStatus = stageState(ingestion, index);

                      return (
                        <div
                          className="group/stage flex flex-col gap-1"
                          data-ingestion-stage={stage}
                          data-stage-state={stageStatus}
                          key={stage}
                        >
                          <span className="relative h-1 overflow-hidden rounded-full bg-muted">
                            <span
                              className={cn(
                                'absolute inset-0 origin-left rounded-full transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                                ingestion.status === 'indexed'
                                  ? 'bg-emerald-500'
                                  : 'bg-blue-500'
                              )}
                              style={{
                                transform: `scaleX(${stageFill(ingestion, index)})`,
                              }}
                            />
                          </span>
                          <span className="text-xs leading-none text-muted-foreground group-data-[stage-state=active]/stage:font-medium group-data-[stage-state=active]/stage:text-foreground">
                            {STAGE_NAME[stage]}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </li>
              );
            })}
          </ul>
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground transition-colors data-[state=active]:border-blue-500 data-[state=active]:bg-blue-500/5"
            data-slot="grounding-dropzone"
            data-state={dragging ? 'active' : 'idle'}
            onDragLeave={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              ) {
                return;
              }
              setDragging(false);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              addFiles(event.dataTransfer.files);
            }}
          >
            <FileUpIcon className="size-4 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-foreground">
                Drop files or{' '}
                <button
                  className="font-medium underline underline-offset-2"
                  onClick={() => fileInput.current?.click()}
                  type="button"
                >
                  browse
                </button>
              </p>
              <p>
                PDF, DOCX, Markdown or TXT. Demo files stay in your browser.
              </p>
            </div>
            <Button
              data-action="add-sample-source"
              disabled={hasSample}
              onClick={() =>
                dispatch({
                  ...buildUpload(
                    `sample-${Date.now().toString(36)}`,
                    SAMPLE_POLICY.name,
                    SAMPLE_POLICY.markdown.length,
                    SAMPLE_POLICY.markdown
                  ),
                  type: 'add',
                })
              }
              size="xs"
              variant="outline"
            >
              <PlusIcon data-icon="inline-start" />
              Sample policy
            </Button>
            <input
              accept=".pdf,.docx,.md,.markdown,.txt"
              aria-label="Add grounding files"
              className="sr-only"
              multiple
              onChange={(event) => {
                addFiles(event.currentTarget.files);
                event.currentTarget.value = '';
              }}
              ref={fileInput}
              tabIndex={-1}
              type="file"
            />
          </div>
        </div>
      ) : (
        <div
          aria-labelledby={`${id}-retrieval-tab`}
          className="flex min-h-0 flex-1 flex-col"
          id={`${id}-retrieval`}
          role="tabpanel"
        >
          <form
            className="flex gap-1.5 px-2 pt-2"
            onSubmit={(event) => {
              event.preventDefault();
              runQuery(query);
            }}
          >
            <span className="relative min-w-0 flex-1">
              <SearchIcon className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                aria-label="Test retrieval query"
                className="h-8 w-full rounded-md border border-input bg-background ps-7 pe-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                data-slot="retrieval-query-input"
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Ask the index…"
                value={query}
              />
            </span>
            <Button disabled={!query.trim()} size="sm" type="submit">
              Run
            </Button>
          </form>
          <div className="flex flex-wrap gap-1 px-2 pt-1.5 pb-2">
            {seed?.starterQueries.map((starter) => (
              <button
                aria-pressed={state.ran?.query === starter}
                className="rounded-full border border-border bg-background px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground aria-pressed:border-foreground/30 aria-pressed:text-foreground"
                data-slot="retrieval-query-chip"
                key={starter}
                onClick={() => runQuery(starter)}
                type="button"
              >
                {starter}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-border px-3 py-1.5 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {hits.length} {hits.length === 1 ? 'chunk' : 'chunks'}
            </span>
            {stale && (
              <button
                className="inline-flex items-center gap-1.5 text-amber-700 hover:underline dark:text-amber-300"
                data-action="rerun-retrieval"
                data-slot="retrieval-stale-banner"
                onClick={() => runQuery(state.ran?.query ?? query)}
                type="button"
              >
                <span className="size-1.5 rounded-full bg-amber-500" />
                Index updated · Run again
              </button>
            )}
            <button
              aria-checked={rerank}
              className="group/switch ms-auto inline-flex items-center gap-1.5 text-foreground"
              data-slot="rerank-toggle"
              onClick={() => {
                flipFrom.current = measureTops(resultsList.current);
                setRerank((value) => !value);
              }}
              role="switch"
              type="button"
            >
              Rerank
              <span className="relative inline-flex h-4 w-7 items-center rounded-full bg-input px-0.5 transition-colors group-aria-checked/switch:bg-violet-500">
                <span className="size-3 rounded-full bg-background shadow-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-aria-checked/switch:translate-x-3 motion-reduce:transition-none" />
              </span>
            </button>
          </div>
          <ol
            className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-2"
            data-rerank-mode={rerank ? 'reranked' : 'cosine'}
            data-slot="retrieval-results"
            ref={resultsList}
          >
            {hits.length === 0 && (
              <li className="px-1 py-6 text-center text-xs text-muted-foreground">
                No indexed chunk matches this query.
              </li>
            )}
            {hits.map((hit) => {
              const { chunk } = hit;
              const rank = rerank ? hit.rerankRank : hit.cosineRank;
              const delta = rerank ? hit.cosineRank - hit.rerankRank : 0;
              const score = rerank ? hit.rerank : hit.cosine;
              const { relPath } = chunk;

              return (
                <li
                  className="rounded-lg border border-border bg-background p-2.5"
                  data-chunk-id={chunk.id}
                  data-chunk-rank={rank}
                  data-rank-delta={delta}
                  data-slot="retrieval-chunk"
                  data-toc-stub={chunk.isTocStub ? '' : undefined}
                  key={chunk.id}
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-xs">
                    <span className="w-3 shrink-0 text-muted-foreground tabular-nums">
                      {rank}
                    </span>
                    {relPath ? (
                      <span className="flex min-w-0 flex-1">
                        <button
                          className="flex min-w-0 font-medium hover:underline disabled:no-underline"
                          disabled={disabled}
                          onClick={() => onOpenNote(relPath)}
                          type="button"
                        >
                          <MiddleTruncate>{chunk.sourceName}</MiddleTruncate>
                        </button>
                      </span>
                    ) : (
                      <span className="flex min-w-0 flex-1 font-medium">
                        <MiddleTruncate>{chunk.sourceName}</MiddleTruncate>
                      </span>
                    )}
                    {delta !== 0 && (
                      <span
                        className={cn(
                          'inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 text-xs font-medium tabular-nums',
                          delta > 0
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        )}
                        data-direction={delta > 0 ? 'up' : 'down'}
                        data-slot="rank-delta-badge"
                      >
                        {delta > 0 ? (
                          <ArrowUpIcon className="size-2.5" />
                        ) : (
                          <ArrowDownIcon className="size-2.5" />
                        )}
                        {delta > 0 ? `+${delta}` : delta}
                      </span>
                    )}
                    <span
                      className={cn(
                        'w-8 shrink-0 text-end font-mono text-xs tabular-nums transition-colors duration-200 motion-reduce:transition-none',
                        rerank
                          ? 'font-medium text-violet-700 dark:text-violet-300'
                          : 'text-muted-foreground'
                      )}
                      data-score-tone={rerank ? 'rerank' : 'cosine'}
                      data-slot="retrieval-score"
                    >
                      {score.toFixed(2)}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                    <span className="me-1.5 inline-flex items-center gap-1 font-medium text-foreground/80">
                      {chunk.localOnly && (
                        <LockIcon
                          aria-label="Local only"
                          className="size-3 text-red-600 dark:text-red-400"
                          data-slot="retrieval-local-badge"
                        />
                      )}
                      {chunk.pageLabel}
                    </span>
                    {highlightSegments(chunk.text, terms).map(
                      (segment, index) =>
                        segment.match ? (
                          <mark
                            className="rounded-xs bg-amber-500/20 px-0.5 text-foreground dark:bg-amber-400/25"
                            key={index}
                          >
                            {segment.text}
                          </mark>
                        ) : (
                          segment.text
                        )
                    )}
                  </p>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

type RawMarkdownByteMeta = Readonly<{
  defaultEnding: '\n' | '\r\n';
  lineEndings: ReadonlyArray<'\n' | '\r\n'>;
  trailingEnding: '' | '\n' | '\r\n';
}>;

export function splitRawMarkdownPreservingBytes(source: string): Readonly<{
  blocks: ElementNode[];
  meta: RawMarkdownByteMeta;
}> {
  const defaultEnding: '\n' | '\r\n' = source.includes('\r\n') ? '\r\n' : '\n';
  if (source.length === 0) {
    return {
      blocks: [{ children: [{ text: '' }], type: 'paragraph' }],
      meta: { defaultEnding: '\n', lineEndings: [], trailingEnding: '' },
    };
  }

  const lines: string[] = [];
  const endings: Array<'\n' | '\r\n'> = [];
  let start = 0;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source.charCodeAt(i);
    if (ch === 13 && source.charCodeAt(i + 1) === 10) {
      lines.push(source.slice(start, i));
      endings.push('\r\n');
      i += 1;
      start = i + 1;
    } else if (ch === 10) {
      lines.push(source.slice(start, i));
      endings.push('\n');
      start = i + 1;
    }
  }

  let trailingEnding: '' | '\n' | '\r\n' = '';
  if (start < source.length) {
    lines.push(source.slice(start));
  } else if (endings.length > 0) {
    trailingEnding = endings.pop() ?? '';
  }

  return {
    blocks: lines.map((text) => ({ children: [{ text }], type: 'paragraph' })),
    meta: { defaultEnding, lineEndings: endings, trailingEnding },
  };
}

export function joinRawMarkdownPreservingBytes(
  blocks: readonly NodeJSON[],
  meta: RawMarkdownByteMeta
): string {
  let out = '';

  for (let i = 0; i < blocks.length; i += 1) {
    const raw = nodeText(blocks[i]);
    const text =
      meta.defaultEnding === '\r\n' && raw.includes('\n')
        ? raw.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n')
        : raw;

    out += text;
    if (i < blocks.length - 1) {
      out += meta.lineEndings[i] ?? meta.defaultEnding;
    }
  }

  return meta.trailingEnding ? `${out}${meta.trailingEnding}` : out;
}

function VaultLiveMarkdownPane({
  draft,
  onChange,
  readOnly,
  relPath,
}: {
  draft: string;
  onChange: (next: string) => void;
  readOnly: boolean;
  relPath: string;
}) {
  const [initial] = React.useState(() =>
    splitRawMarkdownPreservingBytes(draft)
  );
  const metaRef = React.useRef<RawMarkdownByteMeta>(initial.meta);
  const lastEmittedRef = React.useRef(draft);

  const liveEditor = useCreateEditor({
    initialValue: initial.blocks,
    plugins: [ParagraphPlugin, ...LiveMarkdownKit],
  });

  const handleLiveChange = React.useEffectEvent(() => {
    const nextDraft = joinRawMarkdownPreservingBytes(
      valueOf(liveEditor).children,
      metaRef.current
    );
    if (nextDraft !== lastEmittedRef.current) {
      lastEmittedRef.current = nextDraft;
      onChange(nextDraft);
    }
  });

  React.useEffect(
    () =>
      liveEditor.subscribe((receipt) => {
        if (hasEdits(receipt)) handleLiveChange();
      }),
    [liveEditor]
  );

  React.useEffect(() => {
    if (draft === lastEmittedRef.current) return;
    const next = splitRawMarkdownPreservingBytes(draft);
    metaRef.current = next.meta;
    lastEmittedRef.current = draft;
    liveEditor.update(
      (tx) => {
        rootsReplace(tx, 'main', next.blocks);
      },
      { save: false, tags: ['vault-live-sync'] }
    );
  }, [draft, liveEditor]);

  return (
    <EditorRoot editor={liveEditor} readOnly={readOnly}>
      <EditorContainer className="min-h-0 flex-1 overflow-y-auto">
        <Editor
          aria-label={`${relPath} live preview`}
          className="min-h-full w-full px-4 py-3 text-sm leading-relaxed"
          variant="none"
        />
      </EditorContainer>
    </EditorRoot>
  );
}
