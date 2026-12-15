import type {
  EditorCommit,
  EditorDocumentValue,
  ReadValue,
  Value,
} from '../interfaces/editor';
import type { Descendant } from '../interfaces/node';
import type { ActiveProjectionLane } from './active-scope';
import { DocumentChange } from './change/document-change';
import { jsonEqual } from './change/json';
import {
  createEditorCommit,
  getCommitReboundNodeKeys,
  getEditorCommitSessionRecords,
  getEditorCommitValue,
} from './commit';
import {
  areProjectedDocsEqual,
  areRecordStoresEqual,
  diffProjectedDocuments,
} from './document-equality';
import { COMMIT_DOCUMENT_VALUE_SOURCES } from './document-revisions';
import type { LensSession } from './lens-runtime';
import { rootChildrenOfDoc } from './lens-tree-utils';
import type { LensProjectionSnapshot } from './lens-types';
import { getEditorSessionRecords } from './owner-store';
import { getCompiledEditorSchema, getPluginRegistry } from './plugin-registry';
import { MAIN_ROOT_KEY, toInternalRoot } from './public-root';
import { getValueRecords } from './record-store';
import { snapshotIndexOf } from './snapshot-index';
import { countCoreWork } from './work';

export const projectCommit = <V extends Value>(
  session: LensSession,
  sourceCommit: EditorCommit<V>,
  streamKey?: object,
  baseLane: ActiveProjectionLane = 'stored'
): EditorCommit<V> | null => {
  if (session.emittedCommits.has(sourceCommit)) {
    return sourceCommit;
  }
  const stream = session.streamOf(streamKey);

  if (stream.projectedCommits.has(sourceCommit)) {
    return (stream.projectedCommits.get(sourceCommit) ??
      null) as EditorCommit<V> | null;
  }

  countCoreWork('lensCommitProjections');
  const beforeDoc = getEditorCommitValue(sourceCommit, 'before');
  const afterDoc = getEditorCommitValue(sourceCommit, 'after');
  const commitSessions = getEditorCommitSessionRecords(sourceCommit);
  const currentSession = getEditorSessionRecords(session.owner);
  const beforeSession = commitSessions?.before ?? currentSession;
  const afterSession = commitSessions?.after ?? currentSession;
  const beforeSnap = session.project(beforeDoc, beforeSession, baseLane, {
    persistCache: false,
  });
  const afterSnap = session.project(afterDoc, afterSession, baseLane, {
    persistCache: false,
  });

  const selectionBeforeRoot = toInternalRoot(sourceCommit.selectionBeforeRoot);
  const selectionAfterRoot = toInternalRoot(sourceCommit.selectionAfterRoot);
  const selectionBefore = session.mapSelectionToView(
    sourceCommit.selectionBefore,
    selectionBeforeRoot,
    beforeSnap
  );
  const selectionAfter = session.mapSelectionToView(
    sourceCommit.selectionAfter,
    selectionAfterRoot,
    afterSnap
  );

  const docChanged = !areProjectedDocsEqual(
    beforeSnap.document,
    afterSnap.document
  );
  const sessionChanged = !areRecordStoresEqual(
    beforeSnap.sessionRecords,
    afterSnap.sessionRecords
  );
  const selectionChanged =
    !jsonEqual(selectionBefore, selectionAfter) ||
    (selectionBefore !== null &&
      selectionAfter !== null &&
      selectionBeforeRoot !== selectionAfterRoot);

  const configChanged = sourceCommit.changed.hasAny('configuration');
  const stateFieldsChanged =
    session.getStateFieldsPolicy() !== 'deny' &&
    sourceCommit.dirtyStateKeys.length > 0;

  // Suppress commits that touched ONLY hidden blocks, hidden roots, hidden records,
  // or hidden selection (zero side-channel leaks and zero wasted React re-renders).
  if (
    !docChanged &&
    !sessionChanged &&
    !selectionChanged &&
    !configChanged &&
    !stateFieldsChanged
  ) {
    stream.projectedCommits.set(sourceCommit, null);
    return null;
  }

  const prevVersion = stream.committedVersion;
  const nextVersion = prevVersion + 1;

  stream.committedVersion = nextVersion;

  const projectedChanges: DocumentChange = docChanged
    ? diffProjectedDocuments(
        beforeSnap.document,
        afterSnap.document,
        getCompiledEditorSchema(session.owner)
      )
    : DocumentChange.empty;

  const beforeIndex = snapshotIndexOf(
    session.owner,
    beforeSnap.document.children,
    baseLane
  );
  const afterIndex = snapshotIndexOf(
    session.owner,
    afterSnap.document.children,
    baseLane
  );

  const beforeSnapshot = Object.freeze({
    children: beforeSnap.document.children as unknown as ReadValue<V>,
    index: beforeIndex,
    selection: selectionBefore,
    version: prevVersion,
  });
  const afterSnapshot = Object.freeze({
    children: afterSnap.document.children as unknown as ReadValue<V>,
    index: afterIndex,
    selection: selectionAfter,
    version: nextVersion,
  });

  const projected = createEditorCommit<V>(
    {
      after: afterSnapshot,
      afterIndexAt: (root) => {
        const children = rootChildrenOfDoc(afterSnap.document, root);

        return children
          ? snapshotIndexOf(session.owner, children, baseLane)
          : undefined;
      },
      afterValue: afterSnap.document as unknown as EditorDocumentValue<V>,
      annotations: {},
      ...(sourceCommit.author !== undefined
        ? { author: sourceCommit.author }
        : {}),
      before: beforeSnapshot,
      beforeIndexAt: (root) => {
        const children = rootChildrenOfDoc(beforeSnap.document, root);

        return children
          ? snapshotIndexOf(session.owner, children, baseLane)
          : undefined;
      },
      beforeValue: beforeSnap.document as unknown as EditorDocumentValue<V>,
      changes: projectedChanges,
      configurationChanged: configChanged,
      dirtyStateKeys:
        session.getStateFieldsPolicy() === 'deny'
          ? []
          : sourceCommit.dirtyStateKeys,
      editor: session.owner,
      effects: [],
      reboundNodeKeys: getCommitReboundNodeKeys(sourceCommit),
      ...(sourceCommit.origin !== undefined
        ? { origin: sourceCommit.origin }
        : {}),
      schemas: {
        after: getCompiledEditorSchema(session.owner),
        before: getCompiledEditorSchema(session.owner),
      },
      selectionAfter,
      selectionAfterRoot: selectionAfter ? selectionAfterRoot : MAIN_ROOT_KEY,
      selectionBefore,
      selectionBeforeRoot: selectionBefore
        ? selectionBeforeRoot
        : MAIN_ROOT_KEY,
      selectionChanged,
      sessionRecordsAfter: afterSnap.sessionRecords,
      sessionRecordsBefore: beforeSnap.sessionRecords,
      tags: sourceCommit.tags,
    },
    {
      previousVersion: prevVersion,
      version: nextVersion,
    }
  );

  const afterRootsRecord: Record<string, readonly Descendant[]> = {
    [MAIN_ROOT_KEY]: afterSnap.document.children,
  };

  if (afterSnap.document.roots) {
    for (const [rootName, rootChildren] of Object.entries(
      afterSnap.document.roots
    )) {
      if (rootChildren) afterRootsRecord[rootName] = rootChildren;
    }
  }

  COMMIT_DOCUMENT_VALUE_SOURCES.set(projected, {
    editor: session.owner,
    fields: getPluginRegistry(session.owner).stateFieldIdentities,
    meta: afterSnap.document.meta,
    records: getValueRecords(afterSnap.document),
    roots: Object.freeze(afterRootsRecord),
  });

  session.emittedCommits.add(projected);
  stream.projectedCommits.set(sourceCommit, projected);
  stream.lastVisibleCommitValue = projected;

  return projected;
};

/** Build a zero-delta projected commit from `snap` (used when no visible commit has occurred yet). */
export const createEmptyProjectedCommit = <V extends Value = Value>(
  session: LensSession,
  snap: LensProjectionSnapshot,
  tags: readonly string[] = [],
  streamKey?: object,
  baseLane: ActiveProjectionLane = snap.baseLane
): EditorCommit<V> => {
  const version = session.streamOf(streamKey).committedVersion;
  const idx = snapshotIndexOf(session.owner, snap.document.children, baseLane);
  const emptySnapshot = Object.freeze({
    children: snap.document.children as unknown as ReadValue<V>,
    index: idx,
    selection: null,
    version,
  });
  const projected = createEditorCommit<V>(
    {
      after: emptySnapshot,
      afterIndexAt: (root) => {
        const children = rootChildrenOfDoc(snap.document, root);

        return children
          ? snapshotIndexOf(session.owner, children, baseLane)
          : undefined;
      },
      afterValue: snap.document as unknown as EditorDocumentValue<V>,
      annotations: {},
      before: emptySnapshot,
      beforeIndexAt: (root) => {
        const children = rootChildrenOfDoc(snap.document, root);

        return children
          ? snapshotIndexOf(session.owner, children, baseLane)
          : undefined;
      },
      beforeValue: snap.document as unknown as EditorDocumentValue<V>,
      changes: DocumentChange.empty,
      configurationChanged: false,
      dirtyStateKeys: [],
      editor: session.owner,
      effects: [],
      schemas: {
        after: getCompiledEditorSchema(session.owner),
        before: getCompiledEditorSchema(session.owner),
      },
      selectionAfter: null,
      selectionAfterRoot: MAIN_ROOT_KEY,
      selectionBefore: null,
      selectionBeforeRoot: MAIN_ROOT_KEY,
      selectionChanged: false,
      sessionRecordsAfter: snap.sessionRecords,
      sessionRecordsBefore: snap.sessionRecords,
      tags,
    },
    {
      previousVersion: version,
      version,
    }
  );

  session.emittedCommits.add(projected);

  return projected;
};
