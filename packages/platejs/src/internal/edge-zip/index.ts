import { computeCrc32, joinBytes, sizeOf, ZIP_EOCD_SIG } from './codec';

export {
  computeCrc32,
  findEocdOffset,
  inflateDeflateRawBounded,
} from './codec';
export { SafeZipReader } from './reader';

const UTF8_ENCODER = new TextEncoder();

const ZIP_LFH_SIG = 0x04_03_4b_50;
const ZIP_CDH_SIG = 0x02_01_4b_50;
const ZIP_UTF8_FLAG = 0x08_00;
const ZIP_DOS_TIME = 0x00_00;
const ZIP_DOS_DATE = 0x00_21;

/** Entry payload for pure-TS PKZIP STORE archive generation. */
export type StoredZipEntry = Readonly<{
  data: Uint8Array;
  name: string;
}>;

/** Prepared entry payload for pure-TS PKZIP STORE or DEFLATE archive generation. */
export type ZipArchiveEntry = Readonly<{
  compressedData: Uint8Array;
  crc32: number;
  method: 0 | 8;
  name: string;
  uncompressedSize: number;
}>;

const MAX_UINT16 = 0xff_ff;
const MAX_UINT32 = 0xff_ff_ff_ff;

/** The fields of a header, little-endian. Each one is its size in bytes and its value. */
function header(fields: ReadonlyArray<readonly [2 | 4, number]>): Uint8Array {
  const out = new Uint8Array(fields.reduce((sum, [size]) => sum + size, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return out;
}
/**
 * Pure ES2023+DOM PKZIP archive builder supporting STORE (0) and DEFLATE (8)
 * entries with strict 16/32-bit header bounds validation.
 */
export function buildZipArchive(
  entries: readonly ZipArchiveEntry[],
  options?: Readonly<{ dosDate?: number; dosTime?: number }>
): Uint8Array {
  if (entries.length > MAX_UINT16) {
    throw new RangeError(
      `ZIP entry count ${String(entries.length)} exceeds 16-bit header limit.`
    );
  }
  const dosDate = options?.dosDate ?? ZIP_DOS_DATE;
  const dosTime = options?.dosTime ?? ZIP_DOS_TIME;
  const local: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = UTF8_ENCODER.encode(entry.name);
    const { compressedData: data, uncompressedSize } = entry;
    if (name.byteLength > MAX_UINT16) {
      throw new RangeError(
        `ZIP entry name length ${String(name.byteLength)} exceeds 16-bit header limit.`
      );
    }
    if (data.byteLength > MAX_UINT32 || uncompressedSize > MAX_UINT32) {
      throw new RangeError(
        `ZIP entry "${entry.name}" size exceeds 32-bit header limit.`
      );
    }
    if (offset > MAX_UINT32) {
      throw new RangeError(
        'ZIP local header offset exceeds 32-bit header limit.'
      );
    }
    // Both headers have these fields in a row: version, flags, method, time, date, checksum, sizes, name and extra.
    const shared = [
      [2, 20],
      [2, ZIP_UTF8_FLAG],
      [2, entry.method],
      [2, dosTime],
      [2, dosDate],
      [4, entry.crc32 >>> 0],
      [4, data.byteLength],
      [4, uncompressedSize],
      [2, name.byteLength],
      [2, 0],
    ] as const;
    local.push(header([[4, ZIP_LFH_SIG], ...shared]), name, data);
    directory.push(
      // Behind them are the comment, the disk, and the attributes.
      header([
        [4, ZIP_CDH_SIG],
        [2, 20],
        ...shared,
        [2, 0],
        [2, 0],
        [2, 0],
        [4, 0],
        [4, offset],
      ]),
      name
    );
    offset += 30 + name.byteLength + data.byteLength;
  }
  const directorySize = sizeOf(directory);
  if (offset > MAX_UINT32 || directorySize > MAX_UINT32) {
    throw new RangeError(
      'ZIP central directory bounds exceed 32-bit header limit.'
    );
  }
  const end = header([
    [4, ZIP_EOCD_SIG],
    [2, 0],
    [2, 0],
    [2, entries.length],
    [2, entries.length],
    [4, directorySize],
    [4, offset],
    [2, 0],
  ]);
  return joinBytes([...local, ...directory, end]);
}

/**
 * Pure ES2023+DOM deterministic PKZIP STORE archive builder with UTF-8 filenames
 * and fixed DOS timestamp (1980-01-01 00:00:00).
 */
export function buildStoredZip(entries: readonly StoredZipEntry[]): Uint8Array {
  return buildZipArchive(
    entries.map((entry) => ({
      compressedData: entry.data,
      crc32: computeCrc32(entry.data),
      method: 0,
      name: entry.name,
      uncompressedSize: entry.data.byteLength,
    }))
  );
}
