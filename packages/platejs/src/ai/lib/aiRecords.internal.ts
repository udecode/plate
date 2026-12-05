import { type Editor, type Element, ElementApi, type Path } from '../../core';

const DEFAULT_MAX_RECORDS = 50;

/**
 * Structured reference to an external or embedded record (such as a database)
 * extracted directly from a visible editor AST node without Markdown regexes.
 */
export type AIContextRecordRef = Readonly<{
  blockId: string;
  id: string;
  kind: string;
  label?: string;
  metadata?: Readonly<Record<string, unknown>>;
}>;

/**
 * Resolved structured-record context entry returned by an
 * `AIContextRecordProvider` resolver on either client or server.
 */
export type AIContextRecord = Readonly<{
  blockId?: string;
  data?: Readonly<Record<string, unknown>>;
  id: string;
  kind: string;
  markdown: string;
  title?: string;
}>;

/**
 * Read-only AST extraction context passed to `AIContextRecordProvider.extract`.
 * Receives the visibility-pruned, proposed-projected element and `editor.read`
 * rather than the full `Editor` instance.
 */
export type AIContextRecordExtractContext = Readonly<{
  blockId: string;
  node: Element;
  path: Path;
  read: Editor['read'];
}>;

/**
 * Pluggable structured-record / database context provider hook.
 * `extract` discovers typed record refs from visible editor AST nodes;
 * `resolve` hydrates refs into formatted context records on client or server.
 */
export type AIContextRecordProvider = Readonly<{
  extract?: (
    ctx: AIContextRecordExtractContext
  ) => AIContextRecordRef | readonly AIContextRecordRef[] | null | undefined;
  kind: string;
  resolve?: (
    refs: readonly AIContextRecordRef[],
    ctx: Readonly<{ maxRecords?: number; signal?: AbortSignal }>
  ) => Promise<readonly AIContextRecord[]> | readonly AIContextRecord[];
}>;

/** Options for `resolveAIContextRecords`. */
export type ResolveAIContextRecordsOptions = Readonly<{
  maxRecords?: number;
  signal?: AbortSignal;
}>;

const isPlainRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const canonicalizeValue = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).toSorted();

  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeValue(record[key])}`)
    .join(',')}}`;
};

const normalizeRecordRef = (
  raw: AIContextRecordRef,
  fallbackKind: string,
  fallbackBlockId: string
): AIContextRecordRef | null => {
  if (!isPlainRecord(raw)) return null;

  const kind =
    typeof raw.kind === 'string' && raw.kind.trim().length > 0
      ? raw.kind.trim()
      : fallbackKind;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';

  if (!kind || !id) return null;

  const blockId =
    typeof raw.blockId === 'string' && raw.blockId.length > 0
      ? raw.blockId
      : fallbackBlockId;
  const label =
    typeof raw.label === 'string' && raw.label.trim().length > 0
      ? raw.label.trim()
      : undefined;
  const metadata = isPlainRecord(raw.metadata)
    ? Object.freeze({ ...raw.metadata })
    : undefined;

  return Object.freeze({
    blockId,
    id,
    kind,
    ...(label !== undefined ? { label } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  });
};

const recordRefKey = (ref: AIContextRecordRef): string =>
  `${ref.kind}\0${ref.id}\0${canonicalizeValue(ref.metadata ?? null)}`;

/**
 * Walk one already visibility-pruned, proposed-projected block (and its visible
 * element descendants) to collect typed structured-record references via
 * `providers`. Preserves distinct metadata/view projections while deduplicating
 * identical `(kind, id, metadata)` tuples.
 *
 * @internal
 */
export const collectRecordRefsFromVisibleBlock = (
  editor: Editor,
  visibleBlock: Element,
  blockPath: Path,
  fallbackBlockId: string,
  providers: readonly AIContextRecordProvider[],
  resolveElementBlockId: (editor: Editor, node: Element) => string,
  seenKeys: Set<string>,
  out: AIContextRecordRef[],
  maxRecords: number = DEFAULT_MAX_RECORDS
): void => {
  if (providers.length === 0 || out.length >= maxRecords) return;

  const extractors = providers.filter(
    (provider) => typeof provider.extract === 'function'
  );

  if (extractors.length === 0) return;

  const walk = (element: Element, path: Path, inheritedBlockId: string) => {
    if (out.length >= maxRecords) return;

    const currentBlockId =
      resolveElementBlockId(editor, element) || inheritedBlockId;

    for (const provider of extractors) {
      if (out.length >= maxRecords) break;

      let extracted:
        | AIContextRecordRef
        | readonly AIContextRecordRef[]
        | null
        | undefined;

      try {
        extracted = provider.extract?.({
          blockId: currentBlockId,
          node: element,
          path,
          read: editor.read,
        });
      } catch {
        continue;
      }

      if (!extracted) continue;

      const items = Array.isArray(extracted) ? extracted : [extracted];

      for (const item of items) {
        if (out.length >= maxRecords) break;

        const normalized = normalizeRecordRef(
          item,
          provider.kind,
          currentBlockId
        );

        if (!normalized) continue;

        const key = recordRefKey(normalized);

        if (seenKeys.has(key)) continue;

        seenKeys.add(key);
        out.push(normalized);
      }
    }

    for (let index = 0; index < element.children.length; index += 1) {
      if (out.length >= maxRecords) break;

      const child = element.children[index];

      if (child && ElementApi.isElement(child)) {
        walk(child, [...path, index], currentBlockId);
      }
    }
  };

  walk(visibleBlock, blockPath, fallbackBlockId);
};

/**
 * Resolve extracted `AIContextRecordRef` entries into structured context
 * records through matching `providers` (matching by `provider.kind`). Runs on
 * either client or zero-editor server routes under the caller's own ACL.
 */
export const resolveAIContextRecords = async (
  refs: readonly AIContextRecordRef[],
  providers: readonly AIContextRecordProvider[],
  options: ResolveAIContextRecordsOptions = {}
): Promise<readonly AIContextRecord[]> => {
  const maxRecords =
    typeof options.maxRecords === 'number' &&
    Number.isInteger(options.maxRecords) &&
    options.maxRecords >= 1
      ? options.maxRecords
      : DEFAULT_MAX_RECORDS;

  if (refs.length === 0 || providers.length === 0) {
    return Object.freeze([]);
  }

  if (options.signal?.aborted) {
    return Object.freeze([]);
  }

  const byKind = new Map<string, AIContextRecordRef[]>();
  const seenKeys = new Set<string>();
  let accepted = 0;

  for (const rawRef of refs) {
    if (accepted >= maxRecords) break;

    const normalized = normalizeRecordRef(rawRef, '', '');

    if (!normalized) continue;

    const key = recordRefKey(normalized);

    if (seenKeys.has(key)) continue;

    seenKeys.add(key);
    accepted += 1;

    const bucket = byKind.get(normalized.kind);

    if (bucket) {
      bucket.push(normalized);
    } else {
      byKind.set(normalized.kind, [normalized]);
    }
  }

  const resolved: AIContextRecord[] = [];

  for (const provider of providers) {
    if (options.signal?.aborted || resolved.length >= maxRecords) break;
    if (typeof provider.resolve !== 'function') continue;

    const matchingRefs = byKind.get(provider.kind);

    if (!matchingRefs || matchingRefs.length === 0) continue;

    const remaining = maxRecords - resolved.length;
    const records = await provider.resolve(
      Object.freeze(matchingRefs.slice(0, remaining)),
      {
        maxRecords: remaining,
        ...(options.signal ? { signal: options.signal } : {}),
      }
    );

    if (options.signal?.aborted) break;

    for (const record of records) {
      if (resolved.length >= maxRecords) break;
      if (
        !isPlainRecord(record) ||
        typeof record.id !== 'string' ||
        record.id.trim().length === 0 ||
        typeof record.markdown !== 'string'
      ) {
        continue;
      }

      resolved.push(
        Object.freeze({
          ...(typeof record.blockId === 'string' && record.blockId.length > 0
            ? { blockId: record.blockId }
            : {}),
          ...(isPlainRecord(record.data)
            ? { data: Object.freeze({ ...record.data }) }
            : {}),
          id: record.id.trim(),
          kind:
            typeof record.kind === 'string' && record.kind.trim().length > 0
              ? record.kind.trim()
              : provider.kind,
          markdown: record.markdown,
          ...(typeof record.title === 'string' && record.title.trim().length > 0
            ? { title: record.title.trim() }
            : {}),
        })
      );
    }
  }

  return Object.freeze(resolved);
};
