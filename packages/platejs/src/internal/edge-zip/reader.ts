import { EdgeError } from '../engine-kit';
import {
  computeCrc32,
  findEocdOffset,
  inflateDeflateRawBounded,
} from './codec';

const LOCAL_HEADER = 0x04_03_4b_50;
const DIRECTORY_HEADER = 0x02_01_4b_50;
const UTF8_FLAG = 0x08_00;
const MAX_UINT16 = 0xff_ff;
const MAX_UINT32 = 0xff_ff_ff_ff;

export type ZipLimits = Readonly<{
  maxCompressionRatio: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxExpandedBytes: number;
  maxInputBytes: number;
  minRatioCheckBytes: number;
}>;
/** What the central directory says about one file. */
export type ZipDirectoryEntry = Readonly<{
  compressedSize: number;
  crc32: number;
  /** Where its bytes are. No other entry has a byte of them. */
  dataEnd: number;
  dataStart: number;
  localOffset: number;
  method: 0 | 8;
  name: string;
  uncompressedSize: number;
}>;

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0';
const NESTED_ARCHIVE =
  /\.(?:docx|jar|od[fgpst]|pptx|xlam|xlsb|xlsm|xlsx|zip)$/i;
/** A control character, a backslash, an absolute path, a Windows drive, or a `.` or `..` segment. */
const UNSAFE_PATH = /[\p{Cc}\\]|^\/|^[a-z]:|(?:^|\/)\.{1,2}(?:\/|$)/iu;
/** The same without the `.` segment, which some tools put first. */
const UNSAFE_EXPORT_PATH = /\p{Cc}|^\/|^[a-z]:|(?:^|\/)\.\.(?:\/|$)/iu;
/** Encryption in any of its forms. */
const ENCRYPTED = 0x20_41;
const MULTI_DISK = 'Multi-disk ZIP archives are not supported.';
const invalid = (message: string, detail?: string) =>
  new EdgeError('invalid-zip', message, detail);
const bomb = (message: string, detail?: string) =>
  new EdgeError('zip-bomb', message, detail);
/** For an archive that a person made with any tool, where `\\` may split a path and other archives may be inside. */
export type ZipExport = Readonly<{
  /** How large a `.zip` inside may be. All other files keep to `maxEntryBytes`. */
  maxNestedZipBytes: number;
}>;

/**
 * Reads an archive that nobody vouches for. The constructor checks the whole central directory against each local header
 * before any byte is expanded, and `read` counts what comes out while it expands. Both throw an `EdgeError`.
 */
export class SafeZipReader {
  /** The files of the archive. Directories have no bytes, so they are not here. */
  readonly entries: readonly ZipDirectoryEntry[];
  compressedBytes = 0;
  expandedBytes = 0;
  readonly #bytes: Uint8Array;
  readonly #limits: ZipLimits;
  readonly #export?: ZipExport;

  constructor(bytes: Uint8Array, limits: ZipLimits, from?: ZipExport) {
    this.#bytes = bytes;
    this.#limits = limits;
    this.#export = from;
    this.entries = this.#directory().filter(({ name }) => !name.endsWith('/'));
  }

  #maxBytes(name: string): number {
    const isNested = this.#export && /\.zip$/i.test(name);
    return isNested
      ? this.#export.maxNestedZipBytes
      : this.#limits.maxEntryBytes;
  }
  #directory(): readonly ZipDirectoryEntry[] {
    const [bytes, limits] = [this.#bytes, this.#limits];
    if (bytes.byteLength > limits.maxInputBytes) {
      throw bomb(
        `Input archive exceeds maxInputBytes (${limits.maxInputBytes}).`
      );
    }
    const end = findEocdOffset(bytes);
    if (end < 0) {
      throw invalid('Missing or invalid ZIP End of Central Directory record.');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const short = (at: number) => view.getUint16(at, true);
    const long = (at: number) => view.getUint32(at, true);
    const count = short(end + 10);
    const [size, start] = [long(end + 12), long(end + 16)];
    // A field that is full says that the real value is in a ZIP64 record.
    if (
      [4, 6, 8, 10].some((at) => short(end + at) === MAX_UINT16) ||
      size === MAX_UINT32 ||
      start === MAX_UINT32
    ) {
      throw invalid('ZIP64 archives are not supported.');
    }
    if (short(end + 4) || short(end + 6) || short(end + 8) !== count) {
      throw invalid(MULTI_DISK);
    }
    if (count > limits.maxEntries) {
      throw bomb(
        `ZIP entry count (${count}) exceeds maxEntries (${limits.maxEntries}).`
      );
    }
    if (start + size > end) {
      throw invalid('ZIP Central Directory extends past EOCD.');
    }
    const entries: ZipDirectoryEntry[] = [];
    const seen = new Set<string>();
    let [at, declared, isSame] = [start, 0, true];
    while (entries.length < count) {
      if (at + 46 > start + size || long(at) !== DIRECTORY_HEADER) {
        throw invalid('Invalid or truncated ZIP Central Directory entry.');
      }
      const [flags, nameSize, extraSize] = [8, 28, 30].map((by) =>
        short(at + by)
      );
      const extra = at + 46 + nameSize;
      const next = extra + extraSize + short(at + 32);
      if (next > start + size) {
        throw invalid('Truncated ZIP Central Directory metadata.');
      }
      if (short(at + 34)) throw invalid(MULTI_DISK);
      if (flags & ENCRYPTED) {
        throw new EdgeError(
          'zip-encrypted',
          'Encrypted ZIP entries are not allowed.'
        );
      }
      if (((long(at + 38) >>> 16) & 0o17_0000) === 0o12_0000) {
        throw new EdgeError(
          'path-traversal',
          'Symbolic link ZIP entries are not allowed.',
          'symlink'
        );
      }
      const method = short(at + 10);
      if (method !== 0 && method !== 8) {
        throw invalid(`Unsupported ZIP compression method: ${method}.`);
      }
      const [crc32, compressedSize, uncompressedSize] = [16, 20, 24].map((by) =>
        long(at + by)
      );
      const localOffset = long(at + 42);
      let hasZip64 =
        Math.max(compressedSize, uncompressedSize, localOffset) === MAX_UINT32;
      for (let tag = extra; tag + 4 <= extra + extraSize;) {
        hasZip64 ||= short(tag) === 1;
        tag += 4 + short(tag + 2);
      }
      if (hasZip64) throw invalid('ZIP64 entry sizes are not supported.');
      const rawName = bytes.subarray(at + 46, extra);
      const name = this.#name(rawName, (flags & UTF8_FLAG) !== 0, seen);
      declared += uncompressedSize;
      if (
        uncompressedSize > this.#maxBytes(name) ||
        declared > limits.maxExpandedBytes ||
        (uncompressedSize >= limits.minRatioCheckBytes &&
          uncompressedSize >
            Math.max(1, compressedSize) * limits.maxCompressionRatio)
      ) {
        throw bomb(`ZIP entry "${name.slice(0, 64)}" expands beyond a limit.`);
      }

      if (localOffset + 30 > start || long(localOffset) !== LOCAL_HEADER) {
        throw invalid('Invalid or out-of-bounds ZIP Local File Header.');
      }
      const localFlags = short(localOffset + 6);
      const dataStart = localOffset + 30 + nameSize + short(localOffset + 28);
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > start) {
        throw invalid('ZIP entry payload extends into Central Directory.');
      }
      // With bit 3, the sizes come behind the data, and the header may have zeros.
      const isLate = (localFlags & 0x00_08) !== 0;
      isSame &&=
        short(localOffset + 8) === method &&
        !(localFlags & ENCRYPTED) &&
        short(localOffset + 26) === nameSize &&
        rawName.every((byte, i) => bytes[localOffset + 30 + i] === byte) &&
        [crc32, compressedSize, uncompressedSize].every((value, i) => {
          const local = long(localOffset + 14 + i * 4);
          return local === value || (isLate && local === 0);
        });
      entries.push({
        compressedSize,
        crc32,
        dataEnd,
        dataStart,
        localOffset,
        method,
        name,
        uncompressedSize,
      });
      at = next;
    }
    const sorted = [...entries].sort((a, b) => a.localOffset - b.localOffset);
    if (sorted.some((entry, i) => entry.localOffset < sorted[i - 1]?.dataEnd)) {
      throw bomb(
        'Overlapping ZIP entry byte ranges rejected.',
        'overlapping-entries'
      );
    }
    if (!isSame) {
      throw invalid('ZIP Local File Header does not match its entry.');
    }
    return entries;
  }

  #name(bytes: Uint8Array, isUtf8: boolean, seen: Set<string>): string {
    let name = '';
    // Many tools write UTF-8 and do not say so.
    try {
      name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      if (isUtf8) throw invalid('Invalid UTF-8 ZIP entry filename.');
      for (const byte of bytes) {
        name += CP437_HIGH[byte - 0x80] ?? String.fromCharCode(byte);
      }
    }
    if (this.#export) name = name.replaceAll('\\', '/');
    if (!name || name.length > 4096) throw invalid('Invalid ZIP entry name.');
    // Two names that a file system cannot tell apart would overwrite each other.
    const folded = name.normalize('NFC').toLowerCase();
    const shown = name.slice(0, 64);
    const unsafe = this.#export ? UNSAFE_EXPORT_PATH : UNSAFE_PATH;
    if (unsafe.test(name) || unsafe.test(folded)) {
      throw new EdgeError('path-traversal', `Unsafe ZIP entry path: ${shown}`);
    }
    if (!this.#export && NESTED_ARCHIVE.test(folded)) {
      throw new EdgeError(
        'nested-archive',
        `Nested archive entry rejected: ${shown}`
      );
    }
    if (seen.has(folded) && !folded.endsWith('/')) {
      throw invalid(`Duplicate ZIP entry rejected: ${shown}`);
    }
    seen.add(folded);
    return name;
  }

  /** The bytes of one file. The sizes and ratios count over all files that were read before. */
  async read(entry: ZipDirectoryEntry): Promise<Uint8Array> {
    const limits = this.#limits;
    const packed = this.#bytes.subarray(entry.dataStart, entry.dataEnd);
    let data = packed;
    this.compressedBytes += packed.byteLength;
    if (entry.method === 8) {
      const result = await inflateDeflateRawBounded(packed, {
        ...limits,
        maxEntryBytes: this.#maxBytes(entry.name),
        aggregateCompressedBasis: this.compressedBytes,
        totalExpandedBefore: this.expandedBytes,
      });
      if (!result.ok) {
        const isBroken = /^(?:invalid|unavailable)$/.test(result.kind);
        throw (isBroken ? invalid : bomb)(result.message);
      }
      ({ data } = result);
    } else data = packed.slice();
    this.expandedBytes += data.byteLength;
    if (this.expandedBytes > limits.maxExpandedBytes) {
      throw bomb('ZIP archive expanded bytes exceed maxExpandedBytes.');
    }
    if (
      data.byteLength !== entry.uncompressedSize ||
      computeCrc32(data) !== entry.crc32
    ) {
      throw invalid(
        `ZIP entry "${entry.name.slice(0, 64)}" does not match its size or CRC-32.`,
        'crc-mismatch'
      );
    }
    return data;
  }
}
