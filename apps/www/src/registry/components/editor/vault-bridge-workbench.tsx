'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookOpenIcon,
  CheckIcon,
  CloudIcon,
  Columns2Icon,
  FileCodeIcon,
  FileTextIcon,
  FileUpIcon,
  GitCompareArrowsIcon,
  GitForkIcon,
  GlobeIcon,
  LayersIcon,
  LinkIcon,
  Loader2Icon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditorView,
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  NodeApi,
  type Path,
  type PersistedDocument,
  type Point,
  type Element as EditorElementNode,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { createMarkdownBridgeCodec } from 'platejs/markdown';
import { createEditor, EditorRoot } from 'platejs/react';
import { memoryStorageAdapter } from 'platejs/sync/local';
import {
  createPlateDocProjection,
  createWorkspace,
  type DocId,
  parseDocId,
  type WorkspaceTransport,
} from 'platejs/workspace';
import {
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
} from 'platejs/workspace/fs';
import {
  createWorkspaceSyncServer,
  loopbackWorkspaceTransport,
} from 'platejs/workspace/server';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ReferenceKit } from '@/registry/components/editor/reference';
import { SuggestionKit } from '@/registry/components/editor/suggestion';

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
  className?: string;
  grounding?: VaultGroundingSeed;
  initialFiles: Readonly<Record<string, string>>;
  initialPath?: string;
  initialSidePane?: 'grounding' | 'none' | 'raw';
  proposal?: VaultAgentProposalDraft;
  vaultId: string;
}>;

type SidePane = NonNullable<VaultBridgeWorkbenchProps['initialSidePane']>;

const BASE_PLUGINS = [
  ...BasicNodesKit,
  ...ListKit,
  ...LinkKit,
  ...ReferenceKit,
  ...MarkdownKit,
];
const CODEC_PLUGINS = [...BASE_PLUGINS, AuthoredPlugin];
const NOTE_PLUGINS = [...BASE_PLUGINS, ...SuggestionKit];
const EMPTY_NOTE: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};
const CONFLICT_SIBLING = /\.conflict-[0-9a-f]{6,16}\.md$/iu;
const BLOCK_ID_TAG = /<block\s+id=/giu;
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/u;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const codec = createMarkdownBridgeCodec({
  plugins: CODEC_PLUGINS,
  serializeOptions: { projection: 'accepted' },
});

const createNoteEditor = (
  id: DocId,
  initialValue?: EditorDocumentValue | PersistedDocument
) =>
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

const pointIn = (block: EditorElementNode, path: Path, offset: number) => {
  let remaining = offset;
  let last: Point | null = null;

  for (const [leaf, rel] of NodeApi.texts(block)) {
    const at = [...path, ...rel];

    if (remaining <= leaf.text.length) return { offset: remaining, path: at };
    remaining -= leaf.text.length;
    last = { offset: leaf.text.length, path: at };
  }

  return last;
};

// Aligns blocks by position: changed text becomes a tracked hunk, changed block
// types replace the block, extra proposed blocks insert, and dropped tail blocks delete.
const stageProposal = (
  editor: NoteEditor,
  proposed: readonly Descendant[],
  proposal: VaultAgentProposal
) => {
  const live = editor.read.value().children;

  createEditorView(editor, { authorId: proposal.authorId }).update((tx) => {
    tx.plugin(AuthoredPlugin).propose({
      changeId: proposal.id,
      data: { reason: proposal.summary },
    });
    for (let index = live.length - 1; index >= proposed.length; index -= 1) {
      tx.nodes.remove({ at: [index] });
    }
    let offset = 0;

    proposed.forEach((block, index) => {
      const at = index + offset;
      const current = live[index];

      if (!current) {
        tx.nodes.insert(block, { at: [at] });

        return;
      }
      if (!ElementApi.isElement(current) || !ElementApi.isElement(block)) {
        return;
      }
      if (current.type !== block.type) {
        tx.nodes.remove({ at: [at] });
        tx.nodes.insert(block, { at: [at] });
        offset += 1;

        return;
      }
      const before = NodeApi.string(current);
      const after = NodeApi.string(block);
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
      const anchor = pointIn(current, [at], start);
      const focus = pointIn(current, [at], before.length - end);
      const insert = after.slice(start, after.length - end);

      if (!anchor || !focus || before === after) return;
      if (before.length - end > start) {
        tx.text.delete({ at: { anchor, focus } });
      }
      if (insert) tx.text.insert(insert, { at: anchor });
    });
  });
};

const withoutIds = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.map((node) => {
    if (!ElementApi.isElement(node)) return node;
    const { id: _id, ...rest } = node;

    return { ...rest, children: withoutIds(node.children) };
  });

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
    storage: memoryStorageAdapter(),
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
}>;

const CLASH_PAIRS = [
  {
    disk: 'External agent on disk: hold rollout until the lock-file review signs off.',
    editor:
      'Rollout starts with 12 design partners in week 2 after the vault canary passes.',
  },
  {
    disk: 'External agent on disk: open directly to Pro teams with automated vault checks.',
    editor:
      'Rollout shifts to week 3 so multi-device conflict drills finish first.',
  },
] as const;

const findClashTarget = (editor: NoteEditor, disk: string) => {
  const diskLines = disk.split('\n');
  const { children } = editor.read.value();
  let fallback: { blockIndex: number; lineIndex: number; text: string } | null =
    null;

  for (let index = 0; index < children.length; index += 1) {
    const block = children[index];
    if (!ElementApi.isElement(block) || block.type !== 'paragraph') continue;
    const text = NodeApi.string(block).trim();
    if (!text || text.includes('[[') || text.startsWith('!')) continue;
    const lineIndex = diskLines.findIndex((line) => line.trim() === text);
    if (lineIndex === -1) continue;
    fallback = { blockIndex: index, lineIndex, text };
  }

  return fallback;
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

const RESULT_NOTICE: Partial<Record<FileReconcileResult['status'], string>> = {
  'blocked-private': 'Private note kept on this device',
  conflict: 'Both sides changed the same lines',
  'flushed-to-disk': 'Edits written to disk',
  merged: 'Disk and editor edits merged',
  'pulled-from-disk': 'Disk edits pulled into the editor',
  unchanged: 'Already in sync',
};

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

// Tight enough that all seven header actions sit beside the note title at 1152px.
const HEADER_ACTION = 'gap-1 px-2 has-[>svg]:px-2';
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
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/u, '')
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
    .toSorted(byScore('cosine'))
    .slice(0, RETRIEVAL_TOP_K);
  const reranked = candidates.toSorted(byScore('rerank'));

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
        .toSorted((a, b) => a.name.localeCompare(b.name)),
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
  const [groundingState, dispatchGrounding] = React.useReducer(
    groundingReducer,
    grounding,
    initGrounding
  );
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [, setTick] = React.useState(0);
  const current = React.useRef<Runtime | null>(null);
  const flushTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);
  const proposalPaused = React.useRef(false);
  const mounted = React.useRef(true);

  const open = React.useCallback(
    async (runtime: Runtime, relPath: string | undefined) => {
      const scanned = await scanVault(runtime);
      const note =
        scanned.find((item) => item.relPath === relPath) ?? scanned[0];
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

        return;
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
      const handle = note.local
        ? null
        : await runtime.workspace.open(note.docId);
      const editor =
        handle?.editor() ??
        createNoteEditor(note.docId, parsed.ok ? parsed.document : undefined);

      setView({
        cloudSafe,
        conflictTexts: Object.fromEntries(conflictEntries),
        disk,
        editor,
        note,
      });
      setDraft(disk);
    },
    []
  );

  const adopt = React.useCallback(
    async (runtime: Runtime, relPath?: string) => {
      clearTimeout(flushTimer.current);
      proposalPaused.current = false;
      current.current = runtime;
      setProposal(null);
      setResult(null);
      setRt(runtime);
      await open(runtime, relPath);
    },
    [open]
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

      void adopt(booted, initialPath);
    });

    return () => {
      active = false;
      mounted.current = false;
      clearTimeout(flushTimer.current);
      void current.current?.destroy();
      current.current = null;
    };
  }, [adopt, initialFiles, initialPath]);

  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 2400);

    return () => clearTimeout(timer);
  }, [notice]);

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
  const pending = proposal?.status === 'pending';
  const sends = rt.sends.get(note.docId) ?? 0;
  const blockIds = view.disk.match(BLOCK_ID_TAG)?.length ?? 0;
  const untouched =
    result?.status === 'flushed-to-disk' || result?.status === 'merged'
      ? result.preservedSpanCount
      : null;
  const lease = rt.bridge.lock.lease();
  const groundingRunning = groundingState.sources.some(
    (source) => source.ingestion.status === 'running'
  );
  const groundingStale =
    !!groundingState.ran &&
    groundingState.indexVersion > groundingState.ran.indexVersion;
  const canPropose =
    !!draftProposal &&
    draftProposal.relPath === note.relPath &&
    !note.local &&
    proposal?.status !== 'pending' &&
    proposal?.status !== 'accepted';

  const run = async (task: () => Promise<string | undefined>) => {
    if (busy) return;
    setBusy(true);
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

    return RESULT_NOTICE[next.status];
  };

  const flushSoon = () => {
    clearTimeout(flushTimer.current);
    if (note.local || pending || proposalPaused.current || rawDirty) return;
    flushTimer.current = setTimeout(() => {
      if (proposalPaused.current) return;
      void rt.bridge
        .flushDoc(note.docId)
        .then(async (next) => {
          const disk = await readText(rt.fs, note.relPath);

          dispatchGrounding({
            notes: [
              {
                localOnly: note.local,
                relPath: note.relPath,
                text: disk,
              },
            ],
            prune: false,
            type: 'vault',
          });
          setResult(next);
          setView((prev) =>
            prev?.note.relPath === note.relPath ? { ...prev, disk } : prev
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
  };

  const reconcile = () =>
    run(async () => {
      clearTimeout(flushTimer.current);
      if (rawDirty) await rt.fs.writeFile(note.relPath, encoder.encode(draft));

      return settle(await rt.bridge.reconcileFile(note.relPath));
    });

  const clash = () =>
    run(async () => {
      if (note.local || pending || proposalPaused.current) return undefined;
      clearTimeout(flushTimer.current);
      const currentDisk = await readText(rt.fs, note.relPath);
      const target = findClashTarget(view.editor, currentDisk);
      if (!target) {
        return 'Add a plain paragraph before triggering a 3-way clash';
      }
      const pair =
        target.text === CLASH_PAIRS[0].editor ? CLASH_PAIRS[1] : CLASH_PAIRS[0];
      view.editor.update((tx) => {
        tx.nodes.replaceChildren([{ text: pair.editor }], {
          at: [target.blockIndex],
        });
      });
      // Cancel the debounced auto-flush scheduled by onValueChange so both sides stay diverged until reconcileFile runs.
      clearTimeout(flushTimer.current);
      const lines = currentDisk.split('\n');
      lines[target.lineIndex] = pair.disk;
      await rt.fs.writeFile(note.relPath, encoder.encode(lines.join('\n')));

      return settle(await rt.bridge.reconcileFile(note.relPath));
    });

  const markPrivate = () =>
    run(async () => {
      clearTimeout(flushTimer.current);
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

  const propose = () =>
    run(async () => {
      if (!draftProposal) return undefined;
      const diskSha = await sha256Hex(await rt.fs.readFile(note.relPath));

      if (draftProposal.baseSha256 && draftProposal.baseSha256 !== diskSha) {
        return 'The file changed after the agent read it. Refused';
      }
      const parsed = view.editor.api.markdown.parse(
        draftProposal.proposedMarkdown,
        { lossPolicy: 'allow' }
      );

      if (!parsed.ok) return 'The proposal is not valid Markdown';
      const staged: VaultAgentProposal = {
        ...draftProposal,
        baseSha256: diskSha,
        createdAt: Date.now(),
        id: `proposal-${Date.now().toString(36)}`,
        status: 'pending',
        vaultId,
      };

      clearTimeout(flushTimer.current);
      proposalPaused.current = true;
      try {
        stageProposal(view.editor, parsed.document.children, staged);
      } catch (error) {
        proposalPaused.current = false;
        throw error;
      }
      setProposal(staged);

      return 'Proposal staged. The file on disk is unchanged';
    });

  const decide = (action: 'accept' | 'reject') =>
    run(async () => {
      if (!proposal) return undefined;
      const disk = await sha256Hex(await rt.fs.readFile(note.relPath));
      const stale = action === 'accept' && disk !== proposal.baseSha256;

      clearTimeout(flushTimer.current);
      let decisionOk = true;

      view.editor.update((tx) => {
        const decision = tx.plugin(AuthoredPlugin).decide({
          action: stale ? 'reject' : action,
          all: true,
          authorId: proposal.authorId,
        });

        decisionOk =
          decision?.status === 'applied' || decision?.status === 'unchanged';
      });
      if (!decisionOk) {
        return 'Could not resolve the staged proposal';
      }
      proposalPaused.current = false;
      setProposal({
        ...proposal,
        status: action === 'accept' && !stale ? 'accepted' : 'rejected',
      });
      if (stale) return 'The file changed after the agent read it. Refused';
      if (action === 'reject') return 'Proposal rejected';

      return settle(await rt.bridge.flushDoc(note.docId));
    });

  const resolve = (conflictPath: VaultPath, keep: 'both' | 'disk' | 'editor') =>
    run(async () => {
      if (pending || proposalPaused.current) return undefined;
      clearTimeout(flushTimer.current);
      if (keep === 'disk') {
        if (!rt.bridge.lock.isHeld()) return 'Folder lock was lost';
        const bytes = await rt.fs.readFile(conflictPath);

        if (!bytes) return 'Conflict file is missing';
        await rt.fs.writeFile(note.relPath, bytes);
        const reconciled = await rt.bridge.reconcileFile(note.relPath);

        if (
          reconciled.status === 'authority-lost' ||
          reconciled.status === 'error' ||
          reconciled.status === 'conflict'
        ) {
          if (reconciled.status === 'conflict') {
            return settle(reconciled);
          }

          return reconciled.status === 'authority-lost'
            ? 'Folder lock was lost'
            : reconciled.message;
        }
        await rt.fs.deleteFile(conflictPath);

        return settle(reconciled);
      }
      if (keep === 'both') {
        const siblingSafe = await verifyCloudSafeFile(rt.fs, conflictPath);

        if (!siblingSafe.ok && !note.local) {
          return 'Conflict file is private and cannot merge into a public note';
        }
        const sibling = await readText(rt.fs, conflictPath);
        const body = sibling.replace(FRONTMATTER, '');

        if (note.local) {
          const currentDisk = await readText(rt.fs, note.relPath);

          await rt.fs.writeFile(
            note.relPath,
            encoder.encode(`${currentDisk.trimEnd()}\n\n${body.trimStart()}`)
          );
          await rt.fs.deleteFile(conflictPath);
          await open(rt, note.relPath);

          return 'Kept both versions';
        }
        if (!rt.bridge.lock.isHeld()) return 'Folder lock was lost';
        const parsed = codec.parseWithSpans(body);

        if (!parsed.ok) return parsed.message;
        const blocks = withoutIds(parsed.document.children);
        const at = view.editor.read.value().children.length;

        view.editor.update((tx) => {
          blocks.forEach((block, index) => {
            tx.nodes.insert(block, { at: [at + index] });
          });
        });
        clearTimeout(flushTimer.current);
        const flushed = await rt.bridge.flushDoc(note.docId);

        if (
          flushed.status !== 'flushed-to-disk' &&
          flushed.status !== 'merged' &&
          flushed.status !== 'unchanged'
        ) {
          return (
            RESULT_NOTICE[flushed.status] ??
            'Could not save merged note; conflict copy kept'
          );
        }
      }
      await rt.fs.deleteFile(conflictPath);
      await open(rt, note.relPath);

      return keep === 'both' ? 'Kept both versions' : 'Kept the editor version';
    });

  const openNote = (relPath: string) =>
    void run(async () => {
      clearTimeout(flushTimer.current);
      setResult(null);
      await open(rt, relPath);

      return undefined;
    });

  const openFolder = () =>
    run(async () => {
      if (pending || proposalPaused.current) return undefined;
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
      if (!mounted.current) {
        await booted.destroy();

        return undefined;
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
      <header className="flex min-h-11 flex-wrap items-center gap-x-1 gap-y-1.5 border-b border-border px-3 py-1.5">
        <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate text-sm font-medium">{note.name}</span>
        <Popover>
          <PopoverTrigger asChild>
            <button
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors',
                note.local
                  ? 'border-red-500/30 bg-red-500/10 text-red-700 hover:bg-red-500/15 dark:text-red-300'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 hover:bg-emerald-500/15 dark:text-emerald-300'
              )}
              data-cloud-safe={note.local ? 'private' : 'ok'}
              data-cloudsafe-state={view.cloudSafe.ok ? 'ready' : 'blocked'}
              type="button"
            >
              {note.local ? (
                <>
                  <LockIcon className="size-3" />
                  Private · Local only
                </>
              ) : (
                <>
                  <ShieldCheckIcon className="size-3" />
                  CloudSafe
                </>
              )}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 text-xs">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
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
                  <dt className="text-muted-foreground">Reason</dt>
                  <dd className="font-mono text-rose-700 dark:text-rose-300">
                    {view.cloudSafe.reason}
                  </dd>
                  <dt className="text-muted-foreground">Detail</dt>
                  <dd>{view.cloudSafe.detail}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Lock</dt>
              <dd className="font-mono">
                {rt.bridge.lock.isHeld() ? 'Held' : 'Lost'}
              </dd>
            </dl>
          </PopoverContent>
        </Popover>
        <span
          className="font-mono text-xs text-muted-foreground tabular-nums"
          data-cloud-sends={sends}
        >
          {sends} cloud {sends === 1 ? 'send' : 'sends'}
        </span>
        <Badge
          className="hidden text-muted-foreground sm:inline-flex"
          data-authority-lock={rt.bridge.lock.isHeld() ? 'held' : 'lost'}
          title={`Folder lock at ${rt.bridge.lock.lockPath} · ${rt.bridge.lock.atomic ? 'atomic writes' : 'checked before rename'}`}
          variant="outline"
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              rt.bridge.lock.isHeld() ? 'bg-emerald-500' : 'bg-amber-500'
            )}
          />
          {lease?.holderLabel ?? 'Folder lock'}
        </Badge>
        <div className="ms-auto flex max-w-full min-w-0 flex-wrap items-center gap-0.5">
          {notice && (
            <span className="px-1 text-xs text-muted-foreground" role="status">
              {notice}
            </span>
          )}
          {draftProposal && (
            <Button
              data-vault-action="agent-diff"
              disabled={busy || !canPropose}
              onClick={() => void propose()}
              className={HEADER_ACTION}
              size="sm"
              variant="ghost"
            >
              <PlateAiIcon data-icon="inline-start" />
              Agent diff
            </Button>
          )}
          <Button
            data-vault-action="clash"
            disabled={busy || pending || note.local}
            onClick={() => void clash()}
            className={HEADER_ACTION}
            size="sm"
            variant="ghost"
          >
            <GitForkIcon data-icon="inline-start" />
            Clash
          </Button>
          <Button
            data-vault-action="reconcile"
            disabled={busy || pending}
            onClick={() => void reconcile()}
            className={HEADER_ACTION}
            size="sm"
            variant={rawDirty ? 'default' : 'ghost'}
          >
            <RefreshCwIcon data-icon="inline-start" />
            Reconcile
          </Button>
          <Button
            aria-pressed={note.local}
            data-vault-action="private"
            disabled={busy || note.local || pending}
            onClick={() => void markPrivate()}
            className={HEADER_ACTION}
            size="sm"
            variant="ghost"
          >
            <LockIcon data-icon="inline-start" />
            Private
          </Button>
          <Button
            data-vault-action="open-folder"
            disabled={busy || pending}
            onClick={() => void openFolder()}
            className={HEADER_ACTION}
            size="sm"
            variant="ghost"
          >
            Open folder
          </Button>
          <Button
            aria-pressed={sidePane === 'grounding'}
            data-vault-action="grounding"
            onClick={() =>
              setSidePane((pane) =>
                pane === 'grounding' ? 'none' : 'grounding'
              )
            }
            className={HEADER_ACTION}
            size="sm"
            variant={sidePane === 'grounding' ? 'secondary' : 'ghost'}
          >
            <LayersIcon data-icon="inline-start" />
            Retrieval
          </Button>
          <Button
            aria-pressed={sidePane === 'raw'}
            data-vault-action="raw"
            onClick={() =>
              setSidePane((pane) => (pane === 'raw' ? 'none' : 'raw'))
            }
            className={HEADER_ACTION}
            size="sm"
            variant={sidePane === 'raw' ? 'secondary' : 'ghost'}
          >
            <Columns2Icon data-icon="inline-start" />
            Raw .md
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label={`${vaultId} vault`}
          className="hidden w-48 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-border bg-muted/30 p-2 md:flex"
        >
          <span className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
            {vaultId}
          </span>
          {notes.map((item) => (
            <button
              aria-current={item.relPath === note.relPath ? 'page' : undefined}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground"
              data-vault-note={item.relPath}
              disabled={busy || pending}
              key={item.relPath}
              onClick={() => openNote(item.relPath)}
              type="button"
            >
              <span
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  item.local ? 'bg-red-500' : 'bg-emerald-500'
                )}
                title={item.local ? 'Private · Local only' : 'CloudSafe'}
              />
              <span className="min-w-0 flex-1 truncate">{item.name}</span>
              {item.conflicts.length > 0 && (
                <GitCompareArrowsIcon
                  aria-label="Has a conflict file"
                  className="size-3.5 shrink-0 text-amber-600"
                />
              )}
              {item.backlinks > 0 && (
                <span
                  className="flex shrink-0 items-center gap-0.5 text-xs tabular-nums"
                  title={`${item.backlinks} backlinks`}
                >
                  <LinkIcon className="size-3" />
                  {item.backlinks}
                </span>
              )}
            </button>
          ))}
          <button
            aria-pressed={sidePane === 'grounding'}
            className="mt-auto flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-start text-xs text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
            data-slot="vault-grounding-trigger"
            data-state={
              groundingRunning || groundingStale ? 'attention' : 'idle'
            }
            onClick={() => setSidePane('grounding')}
            type="button"
          >
            <LayersIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              Retrieval · {groundingState.sources.length} sources
            </span>
            {(groundingRunning || groundingStale) && (
              <span className="size-1.5 shrink-0 rounded-full bg-amber-500" />
            )}
          </button>
        </nav>
        <div
          className={cn(
            'grid min-h-0 min-w-0 flex-1 grid-cols-1',
            sidePane === 'raw' &&
              'lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]',
            sidePane === 'grounding' &&
              'lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]'
          )}
        >
          <section className="flex min-h-0 min-w-0 flex-col">
            {proposal && proposal.status === 'pending' && (
              <div
                className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-4 py-2 text-xs"
                data-vault-proposal={proposal.status}
              >
                <PlateAiIcon className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">
                  <b className="font-medium">{proposal.authorId}</b> ·{' '}
                  {proposal.summary}
                </span>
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
              </div>
            )}
            {note.conflicts.map((conflictPath) => {
              const sidecarText = view.conflictTexts[conflictPath] ?? '';
              const diskLines = new Set(view.disk.split('\n'));
              const sidecarChanges = sidecarText
                .split('\n')
                .map((line, index) => ({ line, number: index + 1 }))
                .filter(({ line }) => line.trim() && !diskLines.has(line));

              return (
                <div
                  className="border-b border-amber-500/30 bg-amber-500/5 text-xs"
                  data-vault-conflict={conflictPath}
                  key={conflictPath}
                >
                  <div className="flex flex-wrap items-center gap-2 px-4 py-2">
                    <TriangleAlertIcon className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <MiddleTruncate className="min-w-0 font-mono text-amber-950 dark:text-amber-100">
                      {conflictPath}
                    </MiddleTruncate>
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-amber-800 dark:text-amber-200">
                      Non-destructive sidecar
                    </span>
                    <div className="ms-auto flex flex-wrap gap-1.5">
                      {(['editor', 'disk', 'both'] as const).map((keep) => (
                        <Button
                          data-vault-resolve={keep}
                          disabled={busy || pending}
                          key={keep}
                          onClick={() => void resolve(conflictPath, keep)}
                          size="xs"
                          variant={keep === 'both' ? 'default' : 'outline'}
                        >
                          {keep === 'editor'
                            ? 'Keep editor'
                            : keep === 'disk'
                              ? 'Keep disk'
                              : 'Keep both'}
                        </Button>
                      ))}
                    </div>
                  </div>
                  {sidecarChanges.length > 0 && (
                    <ol className="border-t border-amber-500/20 py-1.5 font-mono leading-5">
                      {sidecarChanges.map(({ line, number }) => (
                        <li className="flex gap-3 px-4" key={number}>
                          <span className="w-6 shrink-0 text-right text-muted-foreground tabular-nums">
                            {number}
                          </span>
                          <span className="min-w-0 whitespace-pre-wrap text-amber-900 dark:text-amber-100">
                            {line}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                  {sidecarText && (
                    <details className="border-t border-amber-500/20">
                      <summary className="cursor-pointer px-4 py-1.5 text-muted-foreground">
                        Full sidecar file
                      </summary>
                      <pre className="max-h-40 overflow-auto px-4 pb-2.5 font-mono leading-5 whitespace-pre-wrap text-muted-foreground">
                        {sidecarText}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}
            {note.local && (
              <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">
                This note stays on this device.{' '}
                {sidePane === 'raw'
                  ? 'Edit the file on the right'
                  : 'Open Raw .md to edit the file'}
                ; the preview updates when you reconcile.
              </p>
            )}
            <EditorRoot
              editor={view.editor}
              key={`${note.docId}-${note.local}`}
              onValueChange={flushSoon}
              readOnly={note.local}
            >
              <EditorContainer>
                <Editor
                  aria-label={`${note.name} note`}
                  className="size-full px-6 pt-5 pb-10 text-sm leading-relaxed sm:px-8 [&_h1]:mt-0 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-5 [&_h2]:mb-1 [&_h2]:text-sm [&_h2]:font-semibold"
                  variant="none"
                />
              </EditorContainer>
            </EditorRoot>
          </section>
          {sidePane === 'grounding' && (
            <VaultGroundingDrawer
              disabled={busy || pending}
              dispatch={dispatchGrounding}
              onOpenNote={openNote}
              seed={grounding}
              state={groundingState}
            />
          )}
          {sidePane === 'raw' && (
            <section
              className="flex min-h-64 min-w-0 flex-col border-t border-border bg-muted/20 lg:border-s lg:border-t-0"
              data-vault-raw={note.relPath}
            >
              <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2 text-xs text-muted-foreground">
                <span className="font-mono text-foreground">
                  {note.relPath}
                </span>
                {rawDirty ? (
                  <span className="text-amber-700 dark:text-amber-300">
                    Edited · Reconcile to merge
                  </span>
                ) : (
                  <span>on disk</span>
                )}
                <span className="ms-auto flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
                  <Badge
                    className="font-normal text-muted-foreground"
                    data-block-id-tags={blockIds}
                    variant="outline"
                  >
                    {blockIds === 0 && <CheckIcon />}
                    {blockIds} block id tags
                  </Badge>
                  {untouched !== null && (
                    <Badge
                      className="font-normal text-muted-foreground"
                      data-untouched-spans={untouched}
                      variant="outline"
                    >
                      {untouched} spans untouched
                    </Badge>
                  )}
                </span>
              </div>
              <div className="flex min-h-0 flex-1 p-2">
                <textarea
                  aria-label={`${note.relPath} on disk`}
                  className="min-h-0 w-full flex-1 resize-none rounded-md bg-transparent px-2 py-2 font-mono text-xs leading-relaxed text-foreground outline-none"
                  disabled={pending}
                  onChange={(event) => setDraft(event.target.value)}
                  spellCheck={false}
                  value={draft}
                />
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function VaultGroundingDrawer({
  disabled,
  dispatch,
  onOpenNote,
  seed,
  state,
}: {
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
  const running = state.sources.some(
    (source) => source.ingestion.status === 'running'
  );
  const stale = !!state.ran && state.indexVersion > state.ran.indexVersion;
  const hasSample = state.sources.some(
    (source) => source.name === SAMPLE_POLICY.name
  );
  const terms = queryTerms(state.ran?.query ?? '');
  const hits = (state.ran?.hits ?? []).toSorted((a, b) =>
    rerank ? a.rerankRank - b.rerankRank : a.cosineRank - b.cosineRank
  );

  React.useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(
      () => dispatch({ type: 'tick' }),
      INGESTION_TICK_MS
    );

    return () => clearInterval(timer);
  }, [dispatch, running]);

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
      className="flex min-h-64 min-w-0 flex-col border-t border-border bg-muted/20 lg:border-s lg:border-t-0"
      data-slot="vault-grounding-drawer"
      data-state={tab}
    >
      <div
        aria-label="Grounding pipeline"
        className="flex items-center gap-1 border-b border-border px-2 py-1.5"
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
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="relative h-1.5 w-12 overflow-hidden rounded-full bg-muted">
                        <span
                          className={cn(
                            'absolute inset-0 origin-left rounded-full transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                            rerank ? 'bg-violet-500' : 'bg-blue-500'
                          )}
                          data-score-tone={rerank ? 'rerank' : 'cosine'}
                          data-slot="retrieval-score-bar"
                          style={{ transform: `scaleX(${score})` }}
                        />
                      </span>
                      <span className="w-7 text-end font-mono text-xs tabular-nums">
                        {score.toFixed(2)}
                      </span>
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
