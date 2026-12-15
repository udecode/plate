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
  isDatabase?: boolean;
};

/** Resolved copy, print, selection, and AI-menu capability flags for a preview surface. */
export type WorkspacePreviewPolicy = {
  blockCopy: boolean;
  blockPrint: boolean;
  blockSelection: boolean;
  showPageAiMenu: boolean;
};

/** Inputs used to compute preview header status, edit capability, and shareable URL. */
export type WorkspacePreviewCapabilitiesInput = WorkspacePreviewPolicyInput & {
  canEdit?: boolean;
  documentId?: string;
  isPublished?: boolean;
  isSignedIn: boolean;
  origin?: string | null;
  previewPathPrefix?: string;
};

/** Combined preview policy, header status label, edit flag, and canonical preview URL. */
export type WorkspacePreviewCapabilities = WorkspacePreviewPolicy & {
  canEdit: boolean;
  exportDisabledAttr: 'true' | undefined;
  pageUrl: string | null;
  statusLabel: string;
};

/** Options for attaching capture-phase DOM export guard listeners to a preview document. */
export type AttachWorkspacePreviewExportGuardOptions = {
  blockCopy: boolean;
  blockPrint: boolean;
  doc?: Document | null;
  onBlocked?: (kind: WorkspacePreviewBlockedKind) => void;
  win?: Window | null;
};

const SHORTCUT_KINDS: Record<string, WorkspacePreviewBlockedKind> = {
  c: 'copy',
  p: 'print',
  s: 'print',
  x: 'copy',
};

/** Resolves copy, print, selection, and page-AI menu visibility rules for a document preview. */
export const resolveWorkspacePreviewPolicy = ({
  disableExport,
  isDatabase = false,
}: WorkspacePreviewPolicyInput): WorkspacePreviewPolicy => ({
  blockCopy: disableExport,
  blockPrint: disableExport,
  blockSelection: disableExport,
  showPageAiMenu: !disableExport && !isDatabase,
});

/** Resolves full preview capabilities, status label, edit permission, and canonical preview URL. */
export const resolveWorkspacePreviewCapabilities = ({
  canEdit,
  disableExport,
  documentId,
  isDatabase = false,
  isPublished = false,
  isSignedIn,
  origin,
  previewPathPrefix = '/preview',
}: WorkspacePreviewCapabilitiesInput): WorkspacePreviewCapabilities => {
  const policy = resolveWorkspacePreviewPolicy({ disableExport, isDatabase });
  const normalizedPrefix = previewPathPrefix.replace(/\/+$/, '');
  const includeUrl = Boolean(
    origin && documentId && (!isSignedIn || isPublished)
  );

  return {
    ...policy,
    canEdit: canEdit ?? isSignedIn,
    exportDisabledAttr: disableExport ? 'true' : undefined,
    pageUrl: includeUrl ? `${origin}${normalizedPrefix}/${documentId}` : null,
    statusLabel: isSignedIn
      ? disableExport
        ? 'Preview · Export off'
        : 'Published preview'
      : disableExport
        ? 'Read-only · Export off'
        : 'Read-only',
  };
};

/** Classifies whether a `Cmd`/`Ctrl` keyboard event triggers a copy/cut or print/save shortcut. */
export const resolveWorkspacePreviewBlockedShortcut = ({
  altKey,
  ctrlKey,
  key,
  metaKey,
}: WorkspacePreviewShortcutEvent): WorkspacePreviewBlockedKind | null => {
  if (!(metaKey || ctrlKey) || altKey) return null;

  return SHORTCUT_KINDS[key.toLowerCase()] ?? null;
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
