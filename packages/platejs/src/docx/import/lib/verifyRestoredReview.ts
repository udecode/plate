import { projectAuthoredDocument } from '../../../authored/projection-document';
import { type Descendant, isElementNode } from '../../../core';
import type {
  DocxDecodeContext,
  DocxImportNodeKind,
} from '../../internal/docxMappingTypes.internal';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';
import {
  dequal,
  stripMovedStandingDocument,
  type Value,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  type CompiledEditorSchema,
  type NativeAuthoredDocumentCapability,
  type createPluginFormatOperationContext,
} from '../../internal/plateAdapter.internal';
import {
  createReviewTreeMatcher,
  verifyReviewAuthorInvariants,
} from './verifyReviewAuthors';
import { createReviewTreeNormalizer } from './verifyReviewNormalize';

export type ElementDecoderEntry = Readonly<{
  decode: (
    context: DocxDecodeContext
  ) => Descendant | readonly Descendant[] | null | undefined;
  node: DocxImportNodeKind;
  owner: string;
  targetType: string;
}>;

type FormatOperationContext = ReturnType<
  ReturnType<typeof createPluginFormatOperationContext>
>;

export type VerifyRestoredReviewContext = Readonly<{
  authored: NativeAuthoredDocumentCapability | undefined;
  compiled: CompiledEditorSchema;
  defaultBlockType: string;
  droppedDocxPropertyKeys: ReadonlySet<string>;
  editorSchema: EditorStateSchemaApi;
  elementDecoders: ReadonlyMap<DocxImportNodeKind, ElementDecoderEntry[]>;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  readFormatContext: (ownerName: string) => FormatOperationContext;
}>;

export const verifyRestoredReviewDocument = <V extends Value>(
  ctx: VerifyRestoredReviewContext,
  review: EditorDocumentValue<V>,
  proposed: EditorDocumentValue<V>,
  nativeReview: EditorDocumentValue<V>,
  nativeRawReview: EditorDocumentValue<V>,
  wordRevisionAuthors: ReadonlySet<string>,
  hasUnbackedPendingMarks: boolean,
  hasReviewBindings: boolean,
  resolveAuthorName: (userId: string) => string = (userId) => userId
): boolean => {
  const {
    authored,
    compiled,
    defaultBlockType,
    droppedDocxPropertyKeys,
    editorSchema,
    elementDecoders,
    generated,
    readFormatContext,
  } = ctx;
  if (hasUnbackedPendingMarks) return false;
  const linkDecoders = elementDecoders.get('link') ?? [];
  const imageDecoders = elementDecoders.get('blockImage') ?? [];
  const urlProps = ['url', 'href', 'src'] as const;
  const collectNativeUrls = (
    nodes: readonly Descendant[],
    urls = new Set<string>()
  ): Set<string> => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const record = node as Record<string, unknown>;

      for (const prop of urlProps) {
        if (typeof record[prop] === 'string') {
          urls.add(`${node.type}\0${prop}\0${record[prop]}`);
        }
      }
      collectNativeUrls(node.children, urls);
    }

    return urls;
  };
  const collectTypes = (
    nodes: readonly Descendant[],
    types = new Set<string>()
  ): Set<string> => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      types.add(node.type);
      collectTypes(node.children, types);
    }

    return types;
  };
  const admittedElementTypes = collectTypes(nativeReview.children);

  admittedElementTypes.add(defaultBlockType);
  for (const entries of elementDecoders.values()) {
    for (const entry of entries) {
      admittedElementTypes.add(entry.targetType);
    }
  }
  const nativeUrls = collectNativeUrls(nativeReview.children);
  const isUrlProp = (key: string): boolean =>
    key === 'url' || key === 'href' || key === 'src';
  const admitsUrlValue = (
    nodeType: string,
    prop: string,
    value: string
  ): boolean => {
    if (!nativeUrls.has(`${nodeType}\0${prop}\0${value}`)) {
      return false;
    }
    const linkDecoder = linkDecoders.findLast(
      (entry) => entry.targetType === nodeType
    );

    if (linkDecoder && prop === 'url') {
      const decoded = linkDecoder.decode({
        ...readFormatContext(linkDecoder.owner),
        decodeBlocks: () => [],
        decodeInlines: () => [{ text: '' }],
        node: { children: [], kind: 'link', url: value },
        report: () => {},
      });

      return Boolean(
        decoded &&
        !Array.isArray(decoded) &&
        isElementNode(decoded) &&
        decoded.type === linkDecoder.targetType &&
        typeof decoded.url === 'string'
      );
    }
    if (
      imageDecoders.some((entry) => entry.targetType === nodeType) &&
      prop === 'url'
    ) {
      return decideUrl('image', value).ok;
    }

    return decideUrl('navigation', value).ok || decideUrl('image', value).ok;
  };
  const admitsPropertyValue = (
    nodeType: string,
    key: string,
    value: unknown
  ): boolean => {
    if (droppedDocxPropertyKeys.has(key)) return false;
    if (key === 'type') {
      return typeof value === 'string' && admittedElementTypes.has(value);
    }
    if (isUrlProp(key) && typeof value === 'string') {
      return admitsUrlValue(nodeType, key, value);
    }

    return true;
  };
  const admitsWrite = (
    nodeType: string,
    key: string,
    write: unknown
  ): boolean => {
    if (!write || typeof write !== 'object' || Array.isArray(write)) {
      return true;
    }
    const rec = write as Record<string, unknown>;

    if (rec.kind === 'set') {
      return admitsPropertyValue(nodeType, key, rec.value);
    }

    return true;
  };
  const admitsOverWrites = (
    nodeType: string,
    key: string,
    over: unknown
  ): boolean => {
    if (!Array.isArray(over)) return true;

    for (const item of over) {
      if (Array.isArray(item)) {
        if (!admitsOverWrites(nodeType, key, item)) return false;
        continue;
      }
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;

        if (!admitsWrite(nodeType, key, rec.write)) return false;
      }
    }

    return true;
  };
  const admitsAuthoredMembers = (
    nodeType: string,
    authoredMembers: unknown
  ): boolean => {
    if (!Array.isArray(authoredMembers)) return true;

    for (const member of authoredMembers) {
      if (!member || typeof member !== 'object' || Array.isArray(member)) {
        continue;
      }
      const entry = member as Record<string, unknown>;

      if (entry.kind === 'format' && typeof entry.key === 'string') {
        if (droppedDocxPropertyKeys.has(entry.key)) return false;
        if (
          entry.over === undefined &&
          entry.write &&
          typeof entry.write === 'object' &&
          !Array.isArray(entry.write)
        ) {
          const writeRec = entry.write as Record<string, unknown>;

          if (
            (writeRec.kind === 'remove' &&
              (entry.before === undefined || entry.before === false)) ||
            (writeRec.kind === 'set' &&
              'before' in entry &&
              dequal(entry.before, writeRec.value))
          ) {
            return false;
          }
        }
        if (
          'before' in entry &&
          entry.before !== undefined &&
          !admitsPropertyValue(nodeType, entry.key, entry.before)
        ) {
          return false;
        }
        if (!admitsWrite(nodeType, entry.key, entry.write)) {
          return false;
        }
        if (!admitsWrite(nodeType, entry.key, entry.base)) {
          return false;
        }
        if (!admitsOverWrites(nodeType, entry.key, entry.over)) {
          return false;
        }
      }
      if (
        entry.kind === 'as' &&
        entry.values &&
        typeof entry.values === 'object' &&
        !Array.isArray(entry.values)
      ) {
        for (const [key, value] of Object.entries(entry.values)) {
          if (!admitsPropertyValue(nodeType, key, value)) {
            return false;
          }
        }
      }
      if (entry.kind === 'split') {
        if (
          entry.kept &&
          typeof entry.kept === 'object' &&
          !Array.isArray(entry.kept)
        ) {
          for (const [key, value] of Object.entries(entry.kept)) {
            if (!admitsPropertyValue(nodeType, key, value)) {
              return false;
            }
          }
        }
        if (
          entry.gave &&
          typeof entry.gave === 'object' &&
          !Array.isArray(entry.gave)
        ) {
          for (const [key, value] of Object.entries(entry.gave)) {
            if (
              droppedDocxPropertyKeys.has(key) ||
              !admitsWrite(nodeType, key, value)
            ) {
              return false;
            }
          }
        }
      }
      if (
        entry.kind === 'reserve' &&
        entry.node &&
        typeof entry.node === 'object' &&
        !Array.isArray(entry.node) &&
        !admitsReviewNodes([entry.node as Descendant])
      ) {
        return false;
      }
    }

    return true;
  };
  const admitsReviewNodes = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;
      const nodeType = isElementNode(node) ? node.type : '';

      for (const key of droppedDocxPropertyKeys) {
        if (record[key] !== undefined) return false;
      }
      if (!admitsAuthoredMembers(nodeType, record.authored)) {
        return false;
      }
      if (!isElementNode(node)) continue;
      if (!admittedElementTypes.has(node.type)) return false;
      for (const prop of urlProps) {
        const value = record[prop];

        if (typeof value !== 'string') continue;
        if (!admitsUrlValue(node.type, prop, value)) {
          return false;
        }
      }
      if (!admitsReviewNodes(node.children)) return false;
    }

    return true;
  };

  const project = (
    doc: EditorDocumentValue,
    projection: 'accepted' | 'proposed'
  ) =>
    authored
      ? authored.projectDecided(doc, projection, compiled)
      : projectAuthoredDocument(stripMovedStandingDocument(doc), {
          projection,
        });

  const projectedProposed = project(review, 'proposed');
  const projectedAccepted = project(review, 'accepted');
  const nativeAccepted = project(nativeReview, 'accepted');

  if (!projectedProposed.ok || !projectedAccepted.ok || !nativeAccepted.ok) {
    return false;
  }
  const fittedProposedDoc = editorSchema.fitDocument(
    projectedProposed.document
  );
  const fittedAcceptedDoc = editorSchema.fitDocument(
    projectedAccepted.document
  );
  const fittedNativeAccepted = editorSchema.fitDocument(
    nativeAccepted.document
  ).children;

  if (
    !admitsReviewNodes(review.children) ||
    !admitsReviewNodes(fittedProposedDoc.children) ||
    !admitsReviewNodes(fittedAcceptedDoc.children)
  ) {
    return false;
  }
  const reserveRecords = review.records?.['authored-reserves'];

  if (reserveRecords && typeof reserveRecords === 'object') {
    for (const entry of Object.values(reserveRecords)) {
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        'node' in entry &&
        entry.node &&
        typeof entry.node === 'object' &&
        !Array.isArray(entry.node) &&
        !admitsReviewNodes([entry.node as Descendant])
      ) {
        return false;
      }
    }
  }

  const normalizer = createReviewTreeNormalizer({
    defaultBlockType,
    editorSchema,
    generated,
    imageDecoders,
  });
  const treesMatch = createReviewTreeMatcher(normalizer);

  const hasPendingMarks = (nodes: readonly Descendant[]): boolean =>
    nodes.some(
      (n) =>
        ('authored' in n && n.authored !== undefined) ||
        (isElementNode(n) && hasPendingMarks(n.children))
    );
  const hasAnyReviewRecords = (
    records: EditorDocumentRecords | undefined
  ): boolean =>
    Boolean(
      records &&
      Object.values(records).some(
        (set) =>
          Boolean(set) && typeof set === 'object' && Object.keys(set).length > 0
      )
    );
  const ALLOWED_VERDICT_KEYS = new Set([
    'change',
    'changeId',
    'decision',
    'order',
    'outcome',
  ]);
  const ALLOWED_VERDICT_OUTCOMES = new Set([
    'accepted',
    'contested',
    'rejected',
  ]);
  const parseValidVerdictChange = (
    verdictKey: string,
    entry: unknown,
    maxOrder: number
  ): string | null => {
    if (!verdictKey) return null;
    if (entry === 'accepted' || entry === 'rejected') {
      return verdictKey;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return null;
    }
    const rec = entry as Record<string, unknown>;

    for (const key of Object.keys(rec)) {
      if (!ALLOWED_VERDICT_KEYS.has(key)) return null;
    }
    if (typeof rec.change !== 'string' || rec.change.length === 0) return null;
    if (rec.changeId !== undefined && rec.changeId !== rec.change) return null;
    if (
      rec.outcome !== undefined &&
      (typeof rec.outcome !== 'string' ||
        !ALLOWED_VERDICT_OUTCOMES.has(rec.outcome))
    ) {
      return null;
    }
    if (rec.decision !== undefined && typeof rec.decision !== 'string') {
      return null;
    }
    if (rec.outcome === undefined && rec.decision === undefined) {
      return null;
    }
    if (
      rec.order !== undefined &&
      (typeof rec.order !== 'number' ||
        !Number.isSafeInteger(rec.order) ||
        rec.order < 1 ||
        rec.order > maxOrder)
    ) {
      return null;
    }

    return rec.change;
  };
  const admitsZeroRevisionRecords = (
    records: EditorDocumentRecords | undefined
  ): boolean => {
    if (!records) return true;
    const verdicts = records['authored-verdicts'];

    if (verdicts && typeof verdicts === 'object') {
      for (const [verdictKey, entry] of Object.entries(verdicts)) {
        if (!parseValidVerdictChange(verdictKey, entry, 0)) {
          return false;
        }
      }
    }
    for (const [bucketKey, bucket] of Object.entries(records)) {
      if (
        !bucket ||
        typeof bucket !== 'object' ||
        Object.keys(bucket).length === 0
      ) {
        continue;
      }
      if (bucketKey !== 'authored-verdicts') return false;
    }

    return true;
  };

  const hasWordRevisions = hasPendingMarks(nativeReview.children);

  if (
    !hasWordRevisions &&
    (hasReviewBindings ||
      hasPendingMarks(review.children) ||
      !admitsZeroRevisionRecords(review.records))
  ) {
    return false;
  }
  if (hasAnyReviewRecords(review.records)) {
    const liveChanges = new Set<string>();
    const liveCtxIds = new Set<string>();
    const collectOverRefs = (over: unknown): void => {
      if (!Array.isArray(over)) return;
      for (const item of over) {
        if (Array.isArray(item)) {
          collectOverRefs(item);
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;

        if (typeof rec.change === 'string') {
          liveChanges.add(rec.change);
        }
        if (typeof rec.ctx === 'string') {
          liveCtxIds.add(rec.ctx);
        }
        if (rec.member && typeof rec.member === 'object') {
          const member = rec.member as Record<string, unknown>;

          if (typeof member.change === 'string') {
            liveChanges.add(member.change);
          }
          if (typeof member.ctx === 'string') {
            liveCtxIds.add(member.ctx);
          }
        }
      }
    };
    const collectLiveRefs = (nodes: readonly Descendant[]): void => {
      for (const node of nodes) {
        const record = node as Record<string, unknown>;

        if (Array.isArray(record.authored)) {
          for (const member of record.authored) {
            if (
              !member ||
              typeof member !== 'object' ||
              Array.isArray(member)
            ) {
              continue;
            }
            const entry = member as Record<string, unknown>;

            if (typeof entry.change === 'string') {
              liveChanges.add(entry.change);
            }
            if (typeof entry.ctx === 'string') {
              liveCtxIds.add(entry.ctx);
            }
            collectOverRefs(entry.over);
            if (
              entry.kind === 'reserve' &&
              entry.node &&
              typeof entry.node === 'object' &&
              !Array.isArray(entry.node)
            ) {
              collectLiveRefs([entry.node as Descendant]);
            }
          }
        }
        if (isElementNode(node)) {
          collectLiveRefs(node.children);
        }
      }
    };

    collectLiveRefs(review.children);
    if (reserveRecords && typeof reserveRecords === 'object') {
      for (const entry of Object.values(reserveRecords)) {
        if (
          entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          'node' in entry &&
          entry.node &&
          typeof entry.node === 'object' &&
          !Array.isArray(entry.node)
        ) {
          collectLiveRefs([entry.node as Descendant]);
        }
      }
    }

    const contexts = review.records?.['authored-contexts'];

    if (contexts && typeof contexts === 'object') {
      const reachableCtxIds = new Set<string>();
      const queue = [...liveCtxIds];

      while (queue.length > 0) {
        const ctxId = queue.pop();

        if (!ctxId || reachableCtxIds.has(ctxId)) continue;
        const entry = contexts[ctxId];

        if (!entry || typeof entry !== 'object') continue;
        reachableCtxIds.add(ctxId);
        const rec = entry as Record<string, unknown>;

        if (typeof rec.base === 'string') queue.push(rec.base);
        if (
          rec.member &&
          typeof rec.member === 'object' &&
          typeof (rec.member as Record<string, unknown>).change === 'string'
        ) {
          liveChanges.add(
            (rec.member as Record<string, unknown>).change as string
          );
        }
      }
      for (const key of Object.keys(contexts)) {
        if (!reachableCtxIds.has(key)) return false;
      }
    }

    const hasChangeIn = (
      set: Record<string, Record<string, unknown>> | undefined,
      allowed: ReadonlySet<string>
    ): boolean => {
      if (!set || typeof set !== 'object') return true;
      for (const entry of Object.values(set)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return false;
        }
        if (typeof entry.change !== 'string' || !allowed.has(entry.change)) {
          return false;
        }
      }

      return true;
    };

    if (
      !hasChangeIn(review.records?.['authored-reserves'], liveChanges) ||
      !hasChangeIn(review.records?.['authored-landed'], liveChanges)
    ) {
      return false;
    }

    const meta = review.records?.['authored-meta'];

    if (meta && typeof meta === 'object') {
      for (const changeId of Object.keys(meta)) {
        if (!liveChanges.has(changeId)) return false;
      }
    }

    const events = review.records?.['authored-events'];
    const eventEntries =
      events && typeof events === 'object' ? Object.values(events) : [];
    const verdicts = review.records?.['authored-verdicts'];

    if (verdicts && typeof verdicts === 'object') {
      for (const [verdictKey, entry] of Object.entries(verdicts)) {
        if (!parseValidVerdictChange(verdictKey, entry, eventEntries.length)) {
          return false;
        }
      }
    }

    const nodeAuthorsByChange = new Map<string, Set<string>>();
    const collectChangeAuthors = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) collectChangeAuthors(item);

        return;
      }
      if (!value || typeof value !== 'object') return;
      const rec = value as Record<string, unknown>;

      if (typeof rec.change === 'string' && typeof rec.author === 'string') {
        let set = nodeAuthorsByChange.get(rec.change);

        if (!set) {
          set = new Set();
          nodeAuthorsByChange.set(rec.change, set);
        }
        set.add(rec.author);
      }
      if (Array.isArray(rec.authored)) {
        collectChangeAuthors(rec.authored);
      }
      if (Array.isArray(rec.over)) collectChangeAuthors(rec.over);
      if (rec.member) collectChangeAuthors(rec.member);
      if (Array.isArray(rec.children)) {
        collectChangeAuthors(rec.children);
      }
    };

    collectChangeAuthors(review.children);
    if (contexts && typeof contexts === 'object') {
      collectChangeAuthors(Object.values(contexts));
    }

    if (eventEntries.length > 0) {
      const scopeClocks = new Map<string, Set<number>>();

      for (const entry of eventEntries) {
        if (
          !entry ||
          typeof entry !== 'object' ||
          Array.isArray(entry) ||
          typeof entry.author !== 'string' ||
          typeof entry.change !== 'string' ||
          !liveChanges.has(entry.change) ||
          typeof entry.scope !== 'string' ||
          typeof entry.clock !== 'number' ||
          !Number.isSafeInteger(entry.clock) ||
          entry.clock < 1 ||
          typeof entry.lamport !== 'number' ||
          !Number.isSafeInteger(entry.lamport) ||
          entry.lamport < 1 ||
          entry.lamport > eventEntries.length
        ) {
          return false;
        }
        const expectedAuthors = nodeAuthorsByChange.get(entry.change);

        if (!expectedAuthors || !expectedAuthors.has(entry.author)) {
          return false;
        }
        let clocks = scopeClocks.get(entry.scope);

        if (!clocks) {
          clocks = new Set<number>();
          scopeClocks.set(entry.scope, clocks);
        }
        if (clocks.has(entry.clock)) return false;
        clocks.add(entry.clock);
      }
      for (const entry of eventEntries) {
        const rec = entry as Record<string, unknown>;
        const scope = rec.scope as string;
        const clock = rec.clock as number;
        const scopeMax = scopeClocks.get(scope)?.size ?? 0;

        if (clock > scopeMax) return false;
        if (rec.vv && typeof rec.vv === 'object') {
          for (const [seenScope, seenClock] of Object.entries(
            rec.vv as Record<string, unknown>
          )) {
            if (
              typeof seenClock !== 'number' ||
              !Number.isSafeInteger(seenClock) ||
              seenClock < 1 ||
              seenClock > (scopeClocks.get(seenScope)?.size ?? 0)
            ) {
              return false;
            }
          }
        }
      }
    }
  }

  if (
    !verifyReviewAuthorInvariants({
      editorSchema,
      hasWordRevisions,
      nativeRawReview,
      nativeReview,
      resolveAuthorName,
      review,
      wordRevisionAuthors,
    })
  ) {
    return false;
  }

  return (
    treesMatch(
      fittedProposedDoc.children,
      proposed.children,
      false,
      hasWordRevisions
    ) &&
    treesMatch(
      fittedAcceptedDoc.children,
      fittedNativeAccepted,
      hasWordRevisions,
      hasWordRevisions
    )
  );
};
