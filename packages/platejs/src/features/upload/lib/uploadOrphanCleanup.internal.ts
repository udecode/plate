import type { Element, NamedRootKey } from '../../../core';
import type { UploadKind } from './BaseUploadPlugin';

const STORAGE_PREFIX = 'editor:upload-orphan:v1:';
const LOCK_PREFIX = 'editor:upload-orphan:lock:v1:';

export type PersistedOrphanDraft = Readonly<{
  authorId?: string;
  fingerprint: string;
  id: string;
  intent: 'edit' | 'propose';
  kind: UploadKind;
  root?: NamedRootKey;
}>;

type PersistedJournal = Readonly<{
  closed?: boolean;
  drafts: readonly PersistedOrphanDraft[];
  ownerLockId: string;
}>;

const canonicalValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    const record = value as Record<string, unknown>;

    for (const key of Object.keys(value).sort()) {
      const entry = record[key];

      if (entry !== undefined) sorted[key] = canonicalValue(entry);
    }

    return sorted;
  }

  return value;
};

export const fingerprintUploadDraft = (node: Element): string =>
  JSON.stringify(canonicalValue(node));

const generateOwnerLockId = (): string => {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }

  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
};

const getSessionStorage = (): Storage | null => {
  try {
    return typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis
      ? globalThis.sessionStorage
      : null;
  } catch {
    return null;
  }
};

type WebLocksLike = Readonly<{
  request: <T>(
    name: string,
    optionsOrCallback:
      | Readonly<{ ifAvailable?: boolean; mode?: 'exclusive' | 'shared' }>
      | ((lock: unknown) => Promise<T> | T),
    callback?: (lock: unknown) => Promise<T> | T
  ) => Promise<T>;
}>;

const getWebLocks = (): WebLocksLike | null => {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.locks &&
      typeof navigator.locks.request === 'function'
    ) {
      return navigator.locks as unknown as WebLocksLike;
    }
  } catch {
    // ignore
  }

  return null;
};

const isUploadKindValue = (value: unknown): value is UploadKind =>
  value === 'audio' ||
  value === 'file' ||
  value === 'image' ||
  value === 'video';

const parsePersistedDraft = (value: unknown): PersistedOrphanDraft | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;

  if (
    typeof record.id !== 'string' ||
    record.id.length === 0 ||
    typeof record.fingerprint !== 'string' ||
    !isUploadKindValue(record.kind) ||
    (record.intent !== 'edit' && record.intent !== 'propose')
  ) {
    return null;
  }
  if (record.authorId !== undefined && typeof record.authorId !== 'string') {
    return null;
  }
  if (record.root !== undefined && typeof record.root !== 'string') {
    return null;
  }

  return {
    ...(record.authorId === undefined ? {} : { authorId: record.authorId }),
    fingerprint: record.fingerprint,
    id: record.id,
    intent: record.intent,
    kind: record.kind,
    ...(record.root === undefined ? {} : { root: record.root }),
  };
};

const parseJournal = (raw: string | null): PersistedJournal | null => {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;

    if (
      typeof record.ownerLockId !== 'string' ||
      record.ownerLockId.length === 0 ||
      !Array.isArray(record.drafts)
    ) {
      return null;
    }

    const drafts: PersistedOrphanDraft[] = [];

    for (const item of record.drafts) {
      const draft = parsePersistedDraft(item);

      if (draft) drafts.push(draft);
    }

    return {
      closed: record.closed === true,
      drafts,
      ownerLockId: record.ownerLockId,
    };
  } catch {
    return null;
  }
};

class PageDocumentOrphanJournal {
  readonly adoptedOrphans = new Map<string, PersistedOrphanDraft>();
  readonly adoptedReady: Promise<void>;
  private closed = false;
  private readonly documentKey: string;
  private readonly liveDraftsByEditor = new Map<
    object,
    Map<string, PersistedOrphanDraft>
  >();
  private readonly ownerLockId = generateOwnerLockId();
  private releaseLock: (() => void) | null = null;
  private readonly storageKey: string;

  constructor(documentKey: string) {
    this.documentKey = documentKey;
    this.storageKey = `${STORAGE_PREFIX}${documentKey}`;
    this.adoptedReady = this.adoptOnce();
    this.attachPageListeners();
  }

  private readonly onPageHide = (event: Event) => {
    const persisted =
      'persisted' in event && Boolean((event as PageTransitionEvent).persisted);

    if (persisted) return;

    this.closed = true;
    this.flush(true);
    this.releaseOwnLock();
    this.detachPageListeners();
    pageJournals.delete(this.documentKey);
  };

  private readonly onPageShow = (event: Event) => {
    const persisted =
      'persisted' in event && Boolean((event as PageTransitionEvent).persisted);

    if (!persisted || this.closed) return;
    // Browsers may terminate held Web Locks on bfcache entry; re-acquire on restore.
    this.releaseLock = null;
    this.acquireOwnLock();
    this.flush(false);
  };

  private attachPageListeners() {
    if (
      typeof globalThis !== 'undefined' &&
      typeof globalThis.addEventListener === 'function'
    ) {
      globalThis.addEventListener('pagehide', this.onPageHide);
      globalThis.addEventListener('pageshow', this.onPageShow);
    }
  }

  private detachPageListeners() {
    if (
      typeof globalThis !== 'undefined' &&
      typeof globalThis.removeEventListener === 'function'
    ) {
      globalThis.removeEventListener('pagehide', this.onPageHide);
      globalThis.removeEventListener('pageshow', this.onPageShow);
    }
  }

  private acquireOwnLock() {
    const locks = getWebLocks();

    if (!locks || this.releaseLock) return;
    try {
      void locks
        .request(`${LOCK_PREFIX}${this.ownerLockId}`, async () => {
          if (this.closed) return;

          await new Promise<void>((resolve) => {
            this.releaseLock = resolve;
          });
        })
        .catch(() => {
          // ignore
        });
    } catch {
      // ignore
    }
  }

  private releaseOwnLock() {
    const release = this.releaseLock;

    this.releaseLock = null;
    release?.();
  }

  private async adoptOnce(): Promise<void> {
    const storage = getSessionStorage();
    const raw = storage ? storage.getItem(this.storageKey) : null;
    const prior = parseJournal(raw);

    if (prior && prior.drafts.length > 0) {
      const locks = getWebLocks();
      let safeToAdopt = false;

      if (locks) {
        try {
          safeToAdopt = await locks.request(
            `${LOCK_PREFIX}${prior.ownerLockId}`,
            { ifAvailable: true },
            (lock) => lock !== null
          );
        } catch {
          safeToAdopt = prior.closed === true;
        }
      } else {
        safeToAdopt = prior.closed === true;
      }

      if (safeToAdopt && !this.closed) {
        for (const draft of prior.drafts) {
          if (!this.isLiveInAnyEditor(draft.id)) {
            this.adoptedOrphans.set(draft.id, draft);
          }
        }
      }
    }

    if (!this.closed) {
      this.acquireOwnLock();
      this.flush(false);
    }
  }

  private collectUnion(): PersistedOrphanDraft[] {
    const merged = new Map<string, PersistedOrphanDraft>();

    for (const [id, draft] of this.adoptedOrphans) {
      merged.set(id, draft);
    }
    for (const editorDrafts of this.liveDraftsByEditor.values()) {
      for (const [id, draft] of editorDrafts) {
        merged.set(id, draft);
      }
    }

    return [...merged.values()];
  }

  private flush(closed: boolean) {
    const storage = getSessionStorage();

    if (!storage) return;
    const drafts = this.collectUnion();

    try {
      if (drafts.length === 0 && !closed) {
        storage.setItem(
          this.storageKey,
          JSON.stringify({
            closed: false,
            drafts: [],
            ownerLockId: this.ownerLockId,
          } satisfies PersistedJournal)
        );

        return;
      }
      storage.setItem(
        this.storageKey,
        JSON.stringify({
          closed,
          drafts,
          ownerLockId: this.ownerLockId,
        } satisfies PersistedJournal)
      );
    } catch {
      // Storage quota or private mode failures never block editing.
    }
  }

  isLiveInAnyEditor(id: string): boolean {
    for (const editorDrafts of this.liveDraftsByEditor.values()) {
      if (editorDrafts.has(id)) return true;
    }

    return false;
  }

  recordLive(editorToken: object, draft: PersistedOrphanDraft) {
    let editorDrafts = this.liveDraftsByEditor.get(editorToken);

    if (!editorDrafts) {
      editorDrafts = new Map();
      this.liveDraftsByEditor.set(editorToken, editorDrafts);
    }
    editorDrafts.set(draft.id, draft);
    this.adoptedOrphans.delete(draft.id);
    if (!this.closed) this.flush(false);
  }

  removeLive(editorToken: object, id: string) {
    const editorDrafts = this.liveDraftsByEditor.get(editorToken);

    if (!editorDrafts?.delete(id)) return;
    if (editorDrafts.size === 0) this.liveDraftsByEditor.delete(editorToken);
    if (!this.closed) this.flush(false);
  }

  markOrphanSettled(id: string) {
    if (!this.adoptedOrphans.delete(id)) return;
    if (!this.closed) this.flush(false);
  }

  detachEditor(editorToken: object) {
    // Keep live drafts in sessionStorage across unmount so a page reload or
    // StrictMode remount still sees them until they complete or are removed.
    const editorDrafts = this.liveDraftsByEditor.get(editorToken);

    if (!editorDrafts) return;
    this.liveDraftsByEditor.delete(editorToken);
    if (this.closed) return;
    for (const [id, draft] of editorDrafts) {
      if (!this.isLiveInAnyEditor(id)) {
        this.adoptedOrphans.set(id, draft);
      }
    }
    this.flush(false);
  }
}

const pageJournals = new Map<string, PageDocumentOrphanJournal>();

export const getOrphanJournal = (
  documentKey: string
): PageDocumentOrphanJournal => {
  let journal = pageJournals.get(documentKey);

  if (!journal) {
    journal = new PageDocumentOrphanJournal(documentKey);
    pageJournals.set(documentKey, journal);
  }

  return journal;
};
