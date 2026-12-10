import { ContextValidationError } from '../../context';
import type { DocumentChange } from '../../core/change/document-change';
import type { EditorDocumentValue } from '../../interfaces';
import type { Frontiers } from '../../sync/wire/coordinates';
import type { DocId, Workspace } from '../types';
import { memoizedDocumentDigest } from './checkpoints-shared';
import type {
  CausalCheckpointOplog,
  CheckpointSnapshotRef,
  NamedCheckpoint,
  NamedCheckpointDocPointer,
  WorkspaceCheckpointCompareOptions,
  WorkspaceCheckpointCompareResult,
  WorkspaceCheckpointDocComparison,
} from './checkpoints-types';

type ResolvedWorkspaceDoc = Readonly<{
  digest: string;
  document: EditorDocumentValue;
  frontiers?: Frontiers;
}>;

type ResolvedWorkspaceSide =
  | Readonly<{
      docs: ReadonlyMap<DocId, ResolvedWorkspaceDoc>;
      ok: true;
      ref: CheckpointSnapshotRef;
    }>
  | Readonly<{
      actualDigest?: string;
      docId?: DocId;
      expectedDigest?: string;
      ok: false;
      side: 'from' | 'to';
      status: 'compacted' | 'digest-mismatch' | 'not-found' | 'unavailable';
    }>;

const projectCheckpointForScope = (
  record: NamedCheckpoint,
  scopeFilter: ReadonlySet<DocId> | undefined
): NamedCheckpoint => {
  if (!scopeFilter) return record;
  const projectedDocs: Record<DocId, NamedCheckpointDocPointer> = {};

  for (const [rawDocId, pointer] of Object.entries(record.docs)) {
    const docId = rawDocId as DocId;

    if (scopeFilter.has(docId)) {
      projectedDocs[docId] = pointer;
    }
  }

  return Object.freeze({
    ...record,
    docs: Object.freeze(projectedDocs),
  });
};

const toCompareError = (
  failed: Extract<ResolvedWorkspaceSide, { ok: false }>
): WorkspaceCheckpointCompareResult =>
  Object.freeze({
    ...(failed.actualDigest !== undefined
      ? { actualDigest: failed.actualDigest }
      : {}),
    ...(failed.docId !== undefined ? { docId: failed.docId } : {}),
    ...(failed.expectedDigest !== undefined
      ? { expectedDigest: failed.expectedDigest }
      : {}),
    side: failed.side,
    status: failed.status,
  });

export const compareWorkspaceSnapshots = async (params: {
  compareOptions?: WorkspaceCheckpointCompareOptions;
  fromId: string | null;
  getOplog?: (docId: DocId) => CausalCheckpointOplog | undefined;
  records: ReadonlyMap<string, NamedCheckpoint>;
  resolveLiveDocSnapshot: (
    checkpointId: string,
    docId: DocId
  ) => Promise<EditorDocumentValue | undefined>;
  toId: string | null;
  touchedSinceLast: ReadonlySet<DocId>;
  workspace: Workspace<any>;
}): Promise<WorkspaceCheckpointCompareResult> => {
  const {
    compareOptions,
    fromId,
    getOplog,
    records,
    resolveLiveDocSnapshot,
    toId,
    touchedSinceLast,
    workspace,
  } = params;

  if (fromId === null && toId === null) {
    throw new ContextValidationError(
      'At least one side of compare() must reference a checkpoint ID.'
    );
  }

  const authorizedIds = new Set(workspace.list().map((s) => s.id));
  let scopeFilter: ReadonlySet<DocId> | undefined;
  let explicitScopeList: readonly DocId[] | undefined;

  if (compareOptions?.docIds !== undefined) {
    const deduped: DocId[] = [];
    const seen = new Set<DocId>();

    for (const docId of compareOptions.docIds) {
      if (!authorizedIds.has(docId)) {
        return Object.freeze({
          docId,
          side: fromId !== null ? ('from' as const) : ('to' as const),
          status: 'not-found' as const,
        });
      }
      if (!seen.has(docId)) {
        seen.add(docId);
        deduped.push(docId);
      }
    }
    deduped.sort();
    scopeFilter = seen;
    explicitScopeList = deduped;
  }

  const resolveCheckpointSide = async (
    checkpointId: string,
    side: 'from' | 'to'
  ): Promise<ResolvedWorkspaceSide> => {
    const record = records.get(checkpointId);

    if (!record) {
      return { ok: false, side, status: 'not-found' };
    }

    const docs = new Map<DocId, ResolvedWorkspaceDoc>();

    for (const [rawDocId, pointer] of Object.entries(record.docs)) {
      const docId = rawDocId as DocId;

      if (scopeFilter && !scopeFilter.has(docId)) continue;
      if (!authorizedIds.has(docId)) {
        return { docId, ok: false, side, status: 'not-found' };
      }

      const docOplog = getOplog?.(docId);

      if (docOplog && pointer.frontiers) {
        const checkedOut = docOplog.checkout(pointer.frontiers);

        if (checkedOut.status !== 'ok') {
          return { docId, ok: false, side, status: 'compacted' };
        }

        const actualDigest = memoizedDocumentDigest(checkedOut.document);

        if (
          !pointer.documentDigest ||
          actualDigest !== pointer.documentDigest
        ) {
          return {
            actualDigest,
            docId,
            ...(pointer.documentDigest
              ? { expectedDigest: pointer.documentDigest }
              : {}),
            ok: false,
            side,
            status: 'digest-mismatch',
          };
        }

        docs.set(docId, {
          digest: actualDigest,
          document: checkedOut.document,
          frontiers: pointer.frontiers,
        });
      } else {
        const liveDoc = await resolveLiveDocSnapshot(checkpointId, docId);

        if (!liveDoc) {
          return { docId, ok: false, side, status: 'not-found' };
        }
        docs.set(docId, {
          digest: memoizedDocumentDigest(liveDoc),
          document: liveDoc,
        });
      }
    }

    return {
      docs,
      ok: true,
      ref: Object.freeze({
        checkpoint: projectCheckpointForScope(record, scopeFilter),
        kind: 'checkpoint' as const,
      }),
    };
  };

  const resolveLiveSide = async (
    liveDocIds: readonly DocId[],
    side: 'from' | 'to'
  ): Promise<ResolvedWorkspaceSide> => {
    const docs = new Map<DocId, ResolvedWorkspaceDoc>();

    for (const docId of liveDocIds) {
      if (!authorizedIds.has(docId)) {
        return { docId, ok: false, side, status: 'not-found' };
      }
      const docOplog = getOplog?.(docId);

      if (docOplog) {
        const frontiers = docOplog.frontiers();
        const checkedOut = docOplog.checkout(frontiers);

        if (checkedOut.status !== 'ok') {
          return { docId, ok: false, side, status: 'compacted' };
        }
        docs.set(docId, {
          digest: memoizedDocumentDigest(checkedOut.document),
          document: checkedOut.document,
          frontiers: Object.freeze([...frontiers]),
        });
      } else {
        const liveEditor = workspace.doc(docId).editor();
        const docValue = liveEditor
          ? liveEditor.read.value()
          : await workspace.readDocument(docId);

        if (!docValue) {
          return { docId, ok: false, side, status: 'unavailable' };
        }
        docs.set(docId, {
          digest: memoizedDocumentDigest(docValue),
          document: docValue,
        });
      }
    }

    return {
      docs,
      ok: true,
      ref: Object.freeze({ kind: 'live' as const }),
    };
  };

  const computeLiveScopeDocIds = (
    otherCheckpoint: NamedCheckpoint
  ): readonly DocId[] => {
    if (explicitScopeList !== undefined) return explicitScopeList;
    const union = new Set<DocId>();

    for (const rawDocId of Object.keys(otherCheckpoint.docs)) {
      const docId = rawDocId as DocId;

      if (authorizedIds.has(docId)) union.add(docId);
    }
    for (const docId of touchedSinceLast) {
      if (authorizedIds.has(docId)) union.add(docId);
    }
    for (const summary of workspace.list()) {
      if (
        workspace.doc(summary.id).editor() !== null ||
        getOplog?.(summary.id) !== undefined
      ) {
        union.add(summary.id);
      }
    }

    return [...union].sort();
  };

  let fromSide: ResolvedWorkspaceSide;
  let toSide: ResolvedWorkspaceSide;

  if (fromId !== null && toId !== null) {
    fromSide = await resolveCheckpointSide(fromId, 'from');
    if (!fromSide.ok) return toCompareError(fromSide);
    toSide = await resolveCheckpointSide(toId, 'to');
  } else if (fromId !== null) {
    fromSide = await resolveCheckpointSide(fromId, 'from');
    if (!fromSide.ok) return toCompareError(fromSide);
    const otherCheckpoint =
      fromSide.ref.kind === 'checkpoint' ? fromSide.ref.checkpoint : undefined;

    toSide = await resolveLiveSide(
      otherCheckpoint ? computeLiveScopeDocIds(otherCheckpoint) : [],
      'to'
    );
  } else {
    const resolvedToId = toId as string;

    toSide = await resolveCheckpointSide(resolvedToId, 'to');
    if (!toSide.ok) return toCompareError(toSide);
    const otherCheckpoint =
      toSide.ref.kind === 'checkpoint' ? toSide.ref.checkpoint : undefined;

    fromSide = await resolveLiveSide(
      otherCheckpoint ? computeLiveScopeDocIds(otherCheckpoint) : [],
      'from'
    );
  }

  if (!fromSide.ok) return toCompareError(fromSide);
  if (!toSide.ok) return toCompareError(toSide);

  const allDocIds = [
    ...new Set<DocId>([...fromSide.docs.keys(), ...toSide.docs.keys()]),
  ].sort();
  const changedDocIds: DocId[] = [];
  const unchangedDocIds: DocId[] = [];
  const onlyInFromDocIds: DocId[] = [];
  const onlyInToDocIds: DocId[] = [];
  const documents: Record<DocId, WorkspaceCheckpointDocComparison> = {};

  for (const docId of allDocIds) {
    const fromDoc = fromSide.docs.get(docId);
    const toDoc = toSide.docs.get(docId);

    if (!fromDoc && toDoc) {
      onlyInToDocIds.push(docId);
      documents[docId] = Object.freeze({
        docId,
        status: 'only-in-to' as const,
        toDigest: toDoc.digest,
        toDocument: toDoc.document,
        ...(toDoc.frontiers !== undefined
          ? { toFrontiers: toDoc.frontiers }
          : {}),
      });
      continue;
    }

    if (fromDoc && !toDoc) {
      onlyInFromDocIds.push(docId);
      documents[docId] = Object.freeze({
        docId,
        fromDigest: fromDoc.digest,
        fromDocument: fromDoc.document,
        ...(fromDoc.frontiers !== undefined
          ? { fromFrontiers: fromDoc.frontiers }
          : {}),
        status: 'only-in-from' as const,
      });
      continue;
    }

    if (fromDoc && toDoc) {
      const isChanged =
        fromDoc.document !== toDoc.document && fromDoc.digest !== toDoc.digest;
      let change: DocumentChange | undefined;
      const docOplog = getOplog?.(docId);

      if (docOplog && fromDoc.frontiers && toDoc.frontiers) {
        const diffRes = docOplog.diff(fromDoc.frontiers, toDoc.frontiers);

        if (diffRes.status === 'ok') {
          ({ change } = diffRes);
        }
      }

      if (isChanged) {
        changedDocIds.push(docId);
      } else {
        unchangedDocIds.push(docId);
      }

      documents[docId] = Object.freeze({
        ...(change !== undefined ? { change } : {}),
        docId,
        fromDigest: fromDoc.digest,
        fromDocument: fromDoc.document,
        ...(fromDoc.frontiers !== undefined
          ? { fromFrontiers: fromDoc.frontiers }
          : {}),
        status: isChanged ? ('changed' as const) : ('unchanged' as const),
        toDigest: toDoc.digest,
        toDocument: toDoc.document,
        ...(toDoc.frontiers !== undefined
          ? { toFrontiers: toDoc.frontiers }
          : {}),
      });
    }
  }

  return Object.freeze({
    changed:
      changedDocIds.length > 0 ||
      onlyInFromDocIds.length > 0 ||
      onlyInToDocIds.length > 0,
    changedDocIds: Object.freeze(changedDocIds),
    docIds: Object.freeze(allDocIds),
    documents: Object.freeze(documents),
    from: fromSide.ref,
    onlyInFromDocIds: Object.freeze(onlyInFromDocIds),
    onlyInToDocIds: Object.freeze(onlyInToDocIds),
    status: 'ok' as const,
    to: toSide.ref,
    unchangedDocIds: Object.freeze(unchangedDocIds),
  });
};
