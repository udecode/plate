import {
  cloneValue,
  type DocumentValue,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
} from '../../core';
import { walkProjectedOriginChain as walkOriginChain } from '../../core/clone';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  isFormatMark,
  isSafePropKey,
  readMarkBeforeValue,
} from '../node-helpers';
import type { SuggestionRecord } from '../projection';
import type { AuthoredMark, AuthoredReview } from '../types';
import {
  firstNonEmptyString,
  getAuthoredMarkVerdictOutcome,
  getDocVerdicts,
  isPlainRecord,
} from '../verdict-helpers';
import {
  type AuthoredDocIndex,
  buildDocNodeLocationMap,
  findNodeLocationInDoc,
} from './doc-index';
import { COLLECTED_INLINE_KINDS } from './inline';

export function computeAuthoredReview(
  rawDoc: DocumentValue,
  readDoc: DocumentValue,
  suggestions: readonly SuggestionRecord[],
  viewMode: 'accepted' | 'proposed' | 'raw',
  rawNode: unknown,
  maskedBlocks?: {
    readonly main: ReadonlySet<number>;
    readonly roots: ReadonlyMap<string, ReadonlySet<number>>;
  },
  docIndex?: AuthoredDocIndex
): AuthoredReview {
  if (!isPlainRecord(rawNode)) {
    return Object.freeze({
      accepted: Object.freeze({}),
      hidden: false,
      marks: Object.freeze([]),
    });
  }
  const cached = docIndex?.reviewCache.get(rawNode);
  if (cached) return cached;

  // Follow projection origin chains ONLY to locate records.suggestions in rawDoc;
  // read inline marks strictly from rawNode so sensitivity-lens redactions stay intact.
  let origin: unknown = rawNode;
  walkOriginChain(rawNode, (cur) => {
    origin = cur;
    return undefined;
  });
  const originNode = isPlainRecord(origin) ? origin : rawNode;
  const inspected = rawNode;

  const marks: AuthoredMark[] = [];
  const pushMark = (mark: AuthoredMark) => {
    marks.push(Object.freeze(mark));
  };
  const accepted: Record<string, unknown> = {};
  let hasInlineInsert = false;
  let hasInlineDelete = false;
  let hasSettledDelete = false;
  const verdicts = getDocVerdicts(rawDoc.records);

  for (const entry of getAuthoredEntries(inspected)) {
    if (getAuthoredMarkVerdictOutcome(entry, verdicts) !== null) continue;
    const { kind } = entry;
    if (typeof kind !== 'string' || !COLLECTED_INLINE_KINDS.has(kind)) continue;
    if (kind === 'insert') hasInlineInsert = true;
    if (kind === 'delete') {
      hasInlineDelete = true;
      if (entry.settled === true || entry.hidden === true) {
        hasSettledDelete = true;
      }
    }
    if (isFormatMark(entry)) {
      if (
        typeof entry.key === 'string' &&
        isSafePropKey(entry.key) &&
        !Object.hasOwn(accepted, entry.key)
      ) {
        const before = readMarkBeforeValue(entry, entry.key).value;
        accepted[entry.key] =
          before === undefined ? undefined : cloneValue(before);
      }
      if (isPlainRecord(entry.prev)) {
        for (const k of Object.keys(entry.prev)) {
          if (isSafePropKey(k) && !Object.hasOwn(accepted, k)) {
            accepted[k] = cloneValue(entry.prev[k]);
          }
        }
      }
    }
    const author = firstNonEmptyString(entry.author, entry.authorId) ?? 'local';
    const id = firstNonEmptyString(entry.change, entry.id);
    const entryCreatedAt =
      typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
        ? entry.createdAt
        : typeof entry.at === 'number' && Number.isFinite(entry.at)
          ? entry.at
          : undefined;
    pushMark({
      ...(typeof entry.at === 'number' ? { at: entry.at } : {}),
      author,
      authorId: typeof entry.authorId === 'string' ? entry.authorId : author,
      ...(id ? { change: id, id } : {}),
      ...(entryCreatedAt !== undefined ? { createdAt: entryCreatedAt } : {}),
      ...(typeof entry.groupId === 'string'
        ? { groupId: entry.groupId }
        : id
          ? { groupId: id }
          : {}),
      ...(typeof entry.key === 'string' ? { key: entry.key } : {}),
      kind: kind as AuthoredMark['kind'],
      ...(typeof entry.move === 'string' ? { move: entry.move } : {}),
    });
  }

  let hasBareSuggestion = inspected.suggestion === true;
  for (const key of Object.keys(inspected)) {
    if (!key.startsWith('suggestion_')) continue;
    const val = inspected[key];
    const sugId = key.slice('suggestion_'.length);
    if (val === true) {
      hasBareSuggestion = true;
      pushMark({
        author: 'local',
        authorId: 'local',
        change: sugId,
        groupId: sugId,
        id: sugId,
        key,
        kind: 'insert',
      });
      continue;
    }
    if (!isPlainRecord(val)) continue;
    const rawType = val.type;
    if (rawType !== 'insert' && rawType !== 'delete' && rawType !== 'update') {
      continue;
    }
    if (rawType === 'insert') hasInlineInsert = true;
    if (rawType === 'delete') hasInlineDelete = true;
    const author =
      firstNonEmptyString(val.userId, val.authorId, val.author) ?? 'local';
    const id = firstNonEmptyString(val.id) ?? sugId;
    pushMark({
      author,
      authorId: author,
      change: id,
      ...(typeof val.createdAt === 'number'
        ? { createdAt: val.createdAt }
        : {}),
      groupId: id,
      id,
      key,
      kind: rawType,
    });
  }
  const isBareEl = isElementNode(inspected) && inspected.type === 'suggestion';
  if ((hasBareSuggestion && !hasInlineDelete) || isBareEl) {
    hasInlineInsert = true;
    if (marks.length === 0 && (isBareEl || inspected.suggestion === true)) {
      pushMark({ author: 'local', authorId: 'local', kind: 'insert' });
    }
  }

  let coversFullLeafDelete = false;
  if (suggestions.length > 0) {
    let loc: { readonly path: Path; readonly root?: string } | null = null;
    if (docIndex) {
      docIndex.rawNodeLocations ??= buildDocNodeLocationMap(rawDoc);
      loc =
        (originNode !== rawNode
          ? docIndex.rawNodeLocations.get(originNode)
          : undefined) ??
        docIndex.rawNodeLocations.get(rawNode) ??
        null;
      if (loc === null) {
        docIndex.readNodeLocations ??= buildDocNodeLocationMap(readDoc);
        loc =
          docIndex.readNodeLocations.get(rawNode) ??
          (originNode !== rawNode
            ? docIndex.readNodeLocations.get(originNode)
            : undefined) ??
          null;
      }
    } else {
      loc =
        (originNode !== rawNode
          ? findNodeLocationInDoc(rawDoc, originNode)
          : null) ??
        findNodeLocationInDoc(rawDoc, rawNode) ??
        findNodeLocationInDoc(readDoc, rawNode) ??
        (originNode !== rawNode
          ? findNodeLocationInDoc(readDoc, originNode)
          : null);
    }
    if (loc) {
      const normLocRoot = normalizeRoot(loc.root);
      let matching: readonly SuggestionRecord[];
      if (docIndex) {
        if (!docIndex.suggestionsByPath) {
          const byPath = new Map<string, SuggestionRecord[]>();
          for (const s of suggestions) {
            const k = `${normalizeRoot(s.root) ?? ''}:${s.path.join(',')}`;
            const bucket = byPath.get(k);
            if (bucket) bucket.push(s);
            else byPath.set(k, [s]);
          }
          docIndex.suggestionsByPath = byPath;
        }
        matching =
          docIndex.suggestionsByPath.get(
            `${normLocRoot ?? ''}:${loc.path.join(',')}`
          ) ?? [];
      } else {
        matching = suggestions.filter(
          (s) =>
            normalizeRoot(s.root) === normLocRoot &&
            pathEquals(s.path, loc.path)
        );
      }
      if (matching.length > 0) {
        let hasRecordInsert = false;
        for (const s of matching) {
          if (s.kind === 'insert' && s.text.length > 0) hasRecordInsert = true;
          pushMark({
            at: s.createdAt,
            author: s.authorId,
            authorId: s.authorId,
            change: s.id,
            createdAt: s.createdAt,
            groupId: s.groupId || s.id,
            id: s.id,
            kind: s.kind,
          });
        }
        const blockIdx = loc.path[0];
        const isBlockMasked =
          blockIdx !== undefined &&
          (normLocRoot === undefined
            ? (maskedBlocks?.main.has(blockIdx) ?? false)
            : (maskedBlocks?.roots.get(normLocRoot)?.has(blockIdx) ?? false));
        const isLeafRedacted =
          isBlockMasked ||
          (originNode !== rawNode &&
            isTextNode(originNode) &&
            isTextNode(rawNode) &&
            rawNode.text.length > 0 &&
            originNode.text !== rawNode.text &&
            viewMode === 'raw');
        const lengthLeaf = isTextNode(originNode) ? originNode : rawNode;
        if (!isLeafRedacted && isTextNode(lengthLeaf) && !hasRecordInsert) {
          const textLen = lengthLeaf.text.length;
          if (textLen > 0) {
            const delIntervals = matching
              .filter((s) => s.kind === 'delete')
              .map((s) => ({
                end: Math.min(textLen, Math.max(0, s.offset) + s.text.length),
                start: Math.max(0, Math.min(textLen, s.offset)),
              }))
              .filter((iv) => iv.end > iv.start)
              .sort((a, b) => a.start - b.start || a.end - b.end);
            let covered = 0;
            for (const iv of delIntervals) {
              if (iv.start <= covered && iv.end > covered) covered = iv.end;
            }
            if (covered >= textLen) coversFullLeafDelete = true;
          }
        }
      }
    }
  }

  const hidden =
    hasSettledDelete ||
    (viewMode === 'proposed' && (hasInlineDelete || coversFullLeafDelete)) ||
    (viewMode === 'accepted' && hasInlineInsert);

  const result = Object.freeze({
    accepted: Object.freeze(accepted),
    hidden,
    marks: Object.freeze(marks),
  });
  docIndex?.reviewCache.set(rawNode, result);
  return result;
}
