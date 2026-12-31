/** Where the times of refreshes are kept between visits, such as `localStorage`. */
type SourceStorage = Pick<
  Storage,
  'getItem' | 'key' | 'length' | 'removeItem' | 'setItem'
>;
type SourceRecord = Readonly<{ refreshedAt: number; sourceHash: string }>;

const PREFIX = 'ai-block-source:';
const keyFor = (pageId: string | undefined, blockId: string): string =>
  `${PREFIX}${pageId ?? 'local'}:${blockId}`;
const records =
  /*#__PURE__*/
  new Map<string, SourceRecord>();
const listeners =
  /*#__PURE__*/
  new Set<() => void>();
let storageOf: (() => SourceStorage | null) | null = null;
const tell = () => {
  for (const listener of [...listeners]) listener();
};
/** A browser can refuse storage at any time. The records in memory hold then. */
function inStorage<T>(run: (storage: SourceStorage) => T): T | null {
  try {
    const storage = storageOf?.();
    return storage ? run(storage) : null;
  } catch {
    return null;
  }
}

/** Says where to keep when AI blocks were refreshed. Without it that is forgotten with the page. */
export function setAiBlockSourceStorage(
  resolve: (() => SourceStorage | null) | null
): void {
  storageOf = resolve;
  records.clear();
  tell();
}
/** Calls a listener when an AI block was refreshed or the records were cleared. */
export function subscribeAiBlockSourceRecords(
  listener: () => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
/** When an AI block was refreshed last and what it read then, or null. */
export function readAiBlockSourceRecord(
  pageId: string | undefined,
  blockId: string
): SourceRecord | null {
  const key = keyFor(pageId, blockId);
  const known = records.get(key);
  if (known) return known;
  const { refreshedAt, sourceHash } =
    inStorage((storage): Partial<SourceRecord> | null =>
      JSON.parse(storage.getItem(key) ?? 'null')
    ) ?? {};
  if (typeof refreshedAt !== 'number' || typeof sourceHash !== 'string') {
    return null;
  }
  const record = { refreshedAt, sourceHash };
  records.set(key, record);
  return record;
}
/** Forgets when AI blocks were refreshed, such as when somebody signs out. */
export function clearAiBlockSourceRecords(): void {
  records.clear();
  inStorage((storage) => {
    const keys = Array.from({ length: storage.length }, (_, i) =>
      storage.key(i)
    );
    for (const key of keys) {
      if (key?.startsWith(PREFIX)) storage.removeItem(key);
    }
  });
  tell();
}
/** Keeps when an AI block was refreshed and what it read. */
export function writeAiBlockSourceRecord(
  pageId: string | undefined,
  blockId: string,
  record: SourceRecord
): void {
  const key = keyFor(pageId, blockId);
  records.set(key, record);
  inStorage((storage) => storage.setItem(key, JSON.stringify(record)));
  tell();
}
