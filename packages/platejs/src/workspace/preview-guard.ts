/** Keyboard event fields inspected to classify export-blocking shortcuts. */
export type WorkspacePreviewShortcutEvent = {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
};

/** Category of user action blocked by a read-only preview export guard. */
export type WorkspacePreviewBlockedKind = 'copy' | 'print';

/** Inputs used to compute preview export/copy/print restrictions. */
export type WorkspacePreviewPolicyInput = {
  disableExport: boolean;
};

/** Resolved copy, print, and selection restriction flags for a preview surface. */
export type WorkspacePreviewPolicy = {
  blockCopy: boolean;
  blockPrint: boolean;
  blockSelection: boolean;
};

/** Options for attaching capture-phase DOM export guard listeners to a preview document. */
export type AttachWorkspacePreviewExportGuardOptions = {
  blockCopy: boolean;
  blockPrint: boolean;
  doc?: Document | null;
  onBlocked?: (kind: WorkspacePreviewBlockedKind) => void;
  win?: Window | null;
};

const SHORTCUT_KINDS: Readonly<Record<string, WorkspacePreviewBlockedKind>> =
  Object.assign(
    Object.create(null) as Record<string, WorkspacePreviewBlockedKind>,
    {
      c: 'copy',
      p: 'print',
      s: 'print',
      x: 'copy',
    }
  );

/** Resolves copy, print, and selection restriction rules for a document preview. */
export const resolveWorkspacePreviewPolicy = ({
  disableExport,
}: WorkspacePreviewPolicyInput): WorkspacePreviewPolicy => ({
  blockCopy: disableExport,
  blockPrint: disableExport,
  blockSelection: disableExport,
});

/** Classifies whether a `Cmd`/`Ctrl` keyboard event triggers a copy/cut or print/save shortcut. */
export const resolveWorkspacePreviewBlockedShortcut = ({
  altKey,
  ctrlKey,
  key,
  metaKey,
}: WorkspacePreviewShortcutEvent): WorkspacePreviewBlockedKind | null => {
  if (!(metaKey || ctrlKey) || altKey || typeof key !== 'string') return null;

  const lower = key.toLowerCase();

  return Object.hasOwn(SHORTCUT_KINDS, lower) ? SHORTCUT_KINDS[lower] : null;
};

/** Returns the blocked shortcut kind when the event violates the active preview policy, or `null`. */
export const shouldBlockWorkspacePreviewShortcut = (
  event: WorkspacePreviewShortcutEvent,
  policy: Pick<WorkspacePreviewPolicy, 'blockCopy' | 'blockPrint'>
): WorkspacePreviewBlockedKind | null => {
  const kind = resolveWorkspacePreviewBlockedShortcut(event);

  if (
    (kind === 'copy' && policy.blockCopy) ||
    (kind === 'print' && policy.blockPrint)
  ) {
    return kind;
  }

  return null;
};

/**
 * Attaches capture-phase `copy`, `cut`, `dragstart`, and `keydown` guards to enforce
 * read-only preview export restrictions. Returns a cleanup function.
 */
export const attachWorkspacePreviewExportGuard = ({
  blockCopy,
  blockPrint,
  doc = typeof document === 'undefined' ? null : document,
  onBlocked,
  win = typeof window === 'undefined' ? null : window,
}: AttachWorkspacePreviewExportGuardOptions): (() => void) => {
  if (!blockCopy && !blockPrint) return () => undefined;

  const blockClipboard = (event: ClipboardEvent) => {
    // native-override: enforce read-only preview export restriction by blocking clipboard extraction
    event.preventDefault();
    event.stopImmediatePropagation();
    event.clipboardData?.clearData();
    onBlocked?.('copy');
  };
  const blockDrag = (event: DragEvent) => {
    // native-override: enforce read-only preview export restriction by blocking drag extraction
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const blockShortcut = (event: KeyboardEvent) => {
    const kind = shouldBlockWorkspacePreviewShortcut(event, {
      blockCopy,
      blockPrint,
    });

    if (kind) {
      // native-override: enforce read-only preview export restriction by blocking copy/print shortcuts
      event.preventDefault();
      event.stopImmediatePropagation();
      onBlocked?.(kind);
    }
  };

  if (blockCopy && doc) {
    doc.addEventListener('copy', blockClipboard, true);
    doc.addEventListener('cut', blockClipboard, true);
    doc.addEventListener('dragstart', blockDrag, true);
  }
  if (win) {
    win.addEventListener('keydown', blockShortcut, true);
  }

  return () => {
    if (blockCopy && doc) {
      doc.removeEventListener('copy', blockClipboard, true);
      doc.removeEventListener('cut', blockClipboard, true);
      doc.removeEventListener('dragstart', blockDrag, true);
    }
    if (win) {
      win.removeEventListener('keydown', blockShortcut, true);
    }
  };
};
