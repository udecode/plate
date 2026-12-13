import type {
  AnyEditor as Editor,
  EditorDocumentValue,
} from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import {
  DocumentChange,
  documentChangeWritesOnlyElementProperties,
  valueRootNodes,
} from './change/document-change';
import {
  admissionBound,
  DOCUMENT_SETTLED_TAG,
  documentAdmissionPoint,
  onlyDocumentAdmission,
  withoutRepairOrphans,
} from './document-admission';
import { getEditorRuntimeOwner } from './editor-runtime';
import { type Topology, topologyChangedHolders } from './identity-owner';
import { reportEditorLifecycleError } from './lifecycle-error';
import {
  documentReplacement,
  getActiveEditorUpdateTags,
  getTransactionSnapshot,
  rootSourceOf,
} from './owner-store';
import {
  getCompiledEditorSchema,
  getPluginContributions,
} from './plugin-registry';
import { getChangeValue } from './projection-index';
import { MAIN_ROOT_KEY } from './public-root';
import { uniquePropertiesOf } from './schema-compiler';
import { snapshotIndexOf, uniqueTopologyOf } from './snapshot-index';
import { retainTransactionSnapshotIndex } from './state-snapshots';
import { applyTransactionSpecDocumentChangeStep } from './transaction-step';
import {
  onlyRemovesHolders,
  rootsThatCanMoveHolders,
  stateUniqueHolders,
  updateIncumbent,
} from './unique-directory';
import { repairUniqueHolders } from './unique-values';
import { applyEditorUpdateTag } from './update-policy';

export const admitTransactionDraft = (editor: Editor) => {
  const snapshot = getTransactionSnapshot(editor);

  if (!snapshot || snapshot.activeChange.change.empty) return;

  const admission = onlyDocumentAdmission(
    getPluginContributions(editor, documentAdmissionPoint)
  );
  const schema = getCompiledEditorSchema(editor);
  const unique = uniquePropertiesOf(schema).size > 0;

  if (!admission && !unique) return;
  const replace = snapshot.reason === 'replace';
  const rootsThatCanRepeat = () => {
    const { change } = snapshot.builder;
    const roots = rootsThatCanMoveHolders(
      change,
      replace,
      snapshot.builder.value as EditorDocumentValue,
      snapshot.roots
    );

    return replace
      ? roots
      : new Set([...roots].filter((root) => !onlyRemovesHolders(change, root)));
  };

  const unadmittedRoots = admission ? null : rootsThatCanRepeat();

  if (unadmittedRoots?.size === 0) return;

  const stored = getChangeValue(
    snapshot.roots,
    snapshot.records
  ) as EditorDocumentValue;
  const collaboration =
    getActiveEditorUpdateTags(editor).includes('collaboration');
  const replaces =
    snapshot.annotations.get(documentReplacement.key)?.value === true;
  const loads = replaces && !collaboration;
  const owner = getEditorRuntimeOwner(editor);
  const write = admissionBound('commit');
  let rootsToCheck: Set<string> | null = null;
  let takeBack: {
    admitted: EditorDocumentValue;
    change: DocumentChange | null;
  } | null = null;
  const applyRepair = (
    after: EditorDocumentValue,
    repaired: DocumentChange,
    options: Readonly<{ renames?: boolean; settles?: 'all' | undefined }> = {}
  ) => {
    const repair = withoutRepairOrphans(schema, after, {
      change: repaired,
      value: repaired.apply(after),
    }).change;

    applyTransactionSpecDocumentChangeStep(
      editor,
      options.renames
        ? snapshot.builder.applyPropertyWrites(repair)
        : snapshot.builder.apply(repair),
      {
        notifyTransactionListeners: false,
        selectionMapping: 'representation',
        settles: options.settles,
      }
    );

    // A settling repair's canonical merge settles too, so the take-back
    // never lands inside the text the merge joined.
    const constructed = snapshot.builder.finalize();

    if (constructed) {
      applyTransactionSpecDocumentChangeStep(editor, constructed, {
        notifyTransactionListeners: false,
        selectionMapping: 'representation',
        settles: options.settles,
      });
    }
    const change = constructed ? repair.compose(constructed.change) : repair;

    snapshot.admissionBase ??= after;
    snapshot.admissionRepair =
      snapshot.admissionRepair?.compose(change) ?? change;
    if (!options.renames) {
      rootsToCheck ??= new Set();
      for (const root of rootsThatCanMoveHolders(
        change,
        false,
        after,
        undefined
      )) {
        rootsToCheck.add(root);
      }
    }
    if (takeBack) takeBack.change = takeBack.change?.compose(change) ?? change;

    return change;
  };
  const admit = (from: EditorDocumentValue, by: DocumentChange) => {
    if (!admission) return;
    let before = from;
    let change = by;

    for (;;) {
      const after = snapshot.builder.value as EditorDocumentValue;
      const repaired = admission.commit({
        after,
        before,
        change,
        editor,
        indexOf: (root) => snapshot.builder.getIndex(root),
        loads,
      });

      if (!repaired) return;
      write();
      change = DocumentChange.isDocumentChange(repaired)
        ? applyRepair(after, repaired)
        : (repaired.reduce<DocumentChange | null>((applied, part) => {
            const next = applyRepair(
              snapshot.builder.value as EditorDocumentValue,
              part.change,
              part.settles ? { settles: 'all' } : {}
            );

            return applied ? applied.compose(next) : next;
          }, null) ?? DocumentChange.empty);
      before = after;
    }
  };
  const checkedTopology = new Map<string, Topology>();
  const repeatsIn = (roots: ReadonlySet<string>) => {
    const after = snapshot.builder.value as EditorDocumentValue;
    const held: Array<readonly [property: string, value: unknown]> = [];

    rootsToCheck = null;
    for (const root of roots) {
      if (root !== MAIN_ROOT_KEY && !Object.hasOwn(after.roots ?? {}, root)) {
        continue;
      }
      const before = Object.hasOwn(snapshot.roots, root)
        ? rootSourceOf(snapshot.roots, root)
        : null;
      const index = snapshot.builder.getIndex(root);
      const topology = getDefined(
        uniqueTopologyOf(
          owner,
          retainTransactionSnapshotIndex(owner, snapshot, root),
          valueRootNodes(after, root)
        )
      );

      topologyChangedHolders(
        checkedTopology.get(root) ??
          (before &&
            uniqueTopologyOf(
              owner,
              snapshot.baseRuntimeIndexes.get(root)?.() ??
                snapshotIndexOf(owner, before),
              before
            )),
        topology,
        (property, path) => held.push([property, index.node(path)[property]])
      );
      checkedTopology.set(root, topology);
    }

    return repairUniqueHolders({
      held,
      holdersOf: (key, value) => stateUniqueHolders(owner, key, value),
      incumbentOf: (key, value) => updateIncumbent(owner, key, value),
      indexOf: (root) => snapshot.builder.getIndex(root),
      schema,
    });
  };

  admit(stored, snapshot.activeChange.change);
  rootsToCheck = unadmittedRoots ?? rootsThatCanRepeat();
  let settledAt: DocumentChange | null = null;

  for (;;) {
    const after = snapshot.builder.value as EditorDocumentValue;
    const renamed = unique && rootsToCheck ? repeatsIn(rootsToCheck) : null;

    if (renamed) {
      write();
      const rename = applyRepair(after, renamed, { renames: true });

      admit(after, rename);
      continue;
    }
    if (!admission?.settle || settledAt === snapshot.builder.change) break;
    const settled = admission.settle(after, schema, {
      before: stored,
      change: snapshot.builder.change,
      editor,
      indexOf: (root) => snapshot.builder.getIndex(root),
    });

    if (!settled) break;
    write();
    applyEditorUpdateTag(snapshot.tags, DOCUMENT_SETTLED_TAG);
    takeBack ??= { admitted: after, change: null };

    const settlement = applyRepair(after, settled, {
      settles: snapshot.settlementSplit?.kind === 'carried' ? 'all' : undefined,
    });

    settledAt = snapshot.builder.change;
    admit(after, settlement);
  }
  if (!takeBack?.change) return;
  const { admitted, change } = takeBack;

  if (!documentChangeWritesOnlyElementProperties(change, admitted)) {
    reportEditorLifecycleError({
      cause: new Error(
        'The settle stage wrote more than element properties, so history replays it.'
      ),
      editor,
      phase: 'after-commit',
      pluginName: '$editor',
    });
    return;
  }
  snapshot.settlement = { admitted, change };
};
