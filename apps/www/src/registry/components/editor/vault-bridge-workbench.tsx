'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  Columns2Icon,
  FileTextIcon,
  GitCompareArrowsIcon,
  GitForkIcon,
  LinkIcon,
  Loader2Icon,
  LockIcon,
  RefreshCwIcon,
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
  type Element as PlateElement,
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

export type VaultBridgeWorkbenchProps = Readonly<{
  className?: string;
  initialFiles: Readonly<Record<string, string>>;
  initialPath?: string;
  proposal?: VaultAgentProposalDraft;
  vaultId: string;
}>;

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

const pointIn = (block: PlateElement, path: Path, offset: number) => {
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

/**
 * Split Plate + raw Markdown workbench over a local vault: wikilinks, CloudSafe
 * egress, a folder authority lock, staged coding-agent proposals and
 * non-destructive `.conflict-<sha>.md` resolution.
 */
export function VaultBridgeWorkbench({
  className,
  initialFiles,
  initialPath,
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
  const [showRaw, setShowRaw] = React.useState(true);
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
          decision.status === 'applied' || decision.status === 'unchanged';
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
      <header className="flex min-h-11 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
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
            size="sm"
            variant="ghost"
          >
            Open folder
          </Button>
          <Button
            aria-pressed={showRaw}
            data-vault-action="raw"
            onClick={() => setShowRaw((value) => !value)}
            size="sm"
            variant={showRaw ? 'secondary' : 'ghost'}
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
              onClick={() =>
                void run(async () => {
                  clearTimeout(flushTimer.current);
                  setResult(null);
                  await open(rt, item.relPath);
                  return undefined;
                })
              }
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
        </nav>
        <div
          className={cn(
            'grid min-h-0 min-w-0 flex-1 grid-cols-1',
            showRaw && 'lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]'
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
                This note stays on this device. Edit the file on the right; the
                preview updates when you reconcile.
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
          {showRaw && (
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
