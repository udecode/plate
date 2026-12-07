import {
  type MigrationArchiveReadResult,
  type MigrationLimits,
  type MigrationReport,
  type ResolvedMigrationLimits,
  UTF8_DECODER_FATAL,
  UTF8_ENCODER,
  WorkspaceMigrationError,
  compareBytewise,
  computeCrc32,
} from './migrator-01';
import {
  canonicalJson,
  decodeCp437,
  resolveMigrationLimits,
} from './migrator-02';
import {
  ZIP_CDH_SIG,
  ZIP_DATA_DESCRIPTOR_FLAG,
  ZIP_ENCRYPTION_MASK,
  ZIP_EOCD_SIG,
  ZIP_LFH_SIG,
  ZIP_UTF8_FLAG,
  type ZipReadBudget,
  findEocdOffset,
  inflateRawBounded,
  isControlOrOsJunkPath,
  validateZipEntryPath,
} from './migrator-03';

async function readZipLayer(
  bytes: Uint8Array,
  depth: number,
  limits: ResolvedMigrationLimits,
  budget: ZipReadBudget,
  options: Readonly<{
    unpackNestedZips: boolean;
  }>
): Promise<void> {
  if (bytes.byteLength < 22) {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'Archive is too small to be a valid PKZIP file.'
    );
  }
  const eocdPos = findEocdOffset(bytes);
  if (eocdPos < 0) {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'Missing ZIP End of Central Directory record.'
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const diskNum = view.getUint16(eocdPos + 4, true);
  const cdDisk = view.getUint16(eocdPos + 6, true);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);

  if (
    diskNum !== 0 ||
    cdDisk !== 0 ||
    totalEntries === 0xff_ff ||
    cdOffset === 0xff_ff_ff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    cdOffset + cdSize > eocdPos
  ) {
    throw new WorkspaceMigrationError(
      'migration-zip-invalid',
      'Unsupported multi-disk, ZIP64, or truncated Central Directory.'
    );
  }

  type ParsedCdh = Readonly<{
    compressedSize: number;
    crc32: number;
    dataEnd: number;
    dataStart: number;
    externalAttr: number;
    flags: number;
    localOffset: number;
    method: number;
    name: string;
    uncompressedSize: number;
  }>;

  const records: ParsedCdh[] = [];
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd || view.getUint32(cursor, true) !== ZIP_CDH_SIG) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'Invalid Central Directory header signature or bounds.'
      );
    }
    const versionMadeBy = view.getUint16(cursor + 4, true);
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compSize = view.getUint32(cursor + 20, true);
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    const localOffset = view.getUint32(cursor + 42, true);

    if ((flags & ZIP_ENCRYPTION_MASK) !== 0) {
      throw new WorkspaceMigrationError(
        'migration-zip-encrypted',
        'Encrypted ZIP entries are rejected fail-closed.'
      );
    }

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > cdEnd) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'Truncated Central Directory entry metadata.'
      );
    }
    const nameBytes = bytes.subarray(nameStart, nameEnd);
    let rawName: string;
    try {
      rawName = UTF8_DECODER_FATAL.decode(nameBytes);
    } catch {
      if ((flags & ZIP_UTF8_FLAG) !== 0) {
        throw new WorkspaceMigrationError(
          'migration-zip-invalid',
          'ZIP entry marked UTF-8 contains invalid UTF-8 bytes.'
        );
      }
      rawName = decodeCp437(nameBytes);
    }

    cursor = nameEnd + extraLen + commentLen;

    // Check UNIX symlink mode bits when created on UNIX-like host (or whenever mode indicates symlink).
    const unixMode = (externalAttr >>> 16) & 0o17_0000;
    const hostOs = versionMadeBy >>> 8;
    if (
      unixMode === 0o12_0000 &&
      (hostOs === 3 || hostOs === 19 || hostOs === 0)
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-symlink',
        'ZIP archive contains a symbolic link entry.',
        rawName
      );
    }

    if (
      localOffset + 30 > cdOffset ||
      view.getUint32(localOffset, true) !== ZIP_LFH_SIG
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'Invalid Local File Header offset or signature.',
        rawName
      );
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc = view.getUint32(localOffset + 14, true);
    const localCompSize = view.getUint32(localOffset + 18, true);
    const localUncompSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);

    if ((localFlags & ZIP_ENCRYPTION_MASK) !== 0) {
      throw new WorkspaceMigrationError(
        'migration-zip-encrypted',
        'Encrypted Local File Header is rejected fail-closed.',
        rawName
      );
    }
    if (localMethod !== method) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP Local File Header compression method mismatches Central Directory.',
        rawName
      );
    }
    const usesDataDescriptor = (localFlags & ZIP_DATA_DESCRIPTOR_FLAG) !== 0;
    if (!usesDataDescriptor) {
      if (
        localCrc !== crc ||
        localCompSize !== compSize ||
        localUncompSize !== uncompSize
      ) {
        throw new WorkspaceMigrationError(
          'migration-zip-invalid',
          'ZIP Local File Header size or CRC mismatches Central Directory.',
          rawName
        );
      }
    } else if (
      (localCrc !== 0 && localCrc !== crc) ||
      (localCompSize !== 0 && localCompSize !== compSize) ||
      (localUncompSize !== 0 && localUncompSize !== uncompSize)
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP Data Descriptor Local File Header mismatches Central Directory.',
        rawName
      );
    }

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP entry payload extends past Central Directory.',
        rawName
      );
    }

    records.push({
      compressedSize: compSize,
      crc32: crc,
      dataEnd,
      dataStart,
      externalAttr,
      flags,
      localOffset,
      method,
      name: rawName,
      uncompressedSize: uncompSize,
    });
  }

  // Reject overlapping local entry spans (overlapping-entry ZIP bombs / zbsm).
  const spans = records
    .map((r) => ({ end: r.dataEnd, name: r.name, start: r.localOffset }))
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i].start < spans[i - 1].end) {
      throw new WorkspaceMigrationError(
        'migration-zip-overlapping-entries',
        'ZIP archive contains overlapping entry byte spans.',
        spans[i].name
      );
    }
  }

  for (const rec of records) {
    if (isControlOrOsJunkPath(rec.name)) {
      budget.skippedControlEntries.push(rec.name);
      continue;
    }
    if (rec.name.endsWith('/')) continue;

    const safePath = validateZipEntryPath(rec.name);
    if (safePath.length === 0) continue;

    const lowerPath = safePath.toLowerCase();
    const isNestedZip = lowerPath.endsWith('.zip');

    // Allow depth-0 nested .zip container entries up to maxInputBytes (Notion double-ZIP exports),
    // while enforcing maxEntryBytes on leaf entries.
    const entryByteCap =
      options.unpackNestedZips &&
      isNestedZip &&
      depth < limits.maxZipNestingDepth
        ? limits.maxInputBytes
        : limits.maxEntryBytes;

    if (rec.uncompressedSize > entryByteCap) {
      throw new WorkspaceMigrationError(
        'migration-zip-bomb',
        'ZIP entry declared size exceeds entry byte cap.',
        safePath
      );
    }

    const remainingExpanded =
      limits.maxExpandedBytes - budget.totalExpandedBytes;
    if (remainingExpanded <= 0) {
      throw new WorkspaceMigrationError(
        'migration-zip-bomb',
        'ZIP archive exceeded cumulative expanded byte budget.',
        safePath
      );
    }

    const payload = bytes.subarray(rec.dataStart, rec.dataEnd);
    let inflated: Uint8Array;
    if (rec.method === 0) {
      if (payload.byteLength > Math.min(entryByteCap, remainingExpanded)) {
        throw new WorkspaceMigrationError(
          'migration-zip-bomb',
          'Stored ZIP entry exceeds expanded byte limit.',
          safePath
        );
      }
      inflated = new Uint8Array(payload);
    } else if (rec.method === 8) {
      inflated = await inflateRawBounded(
        payload,
        entryByteCap,
        remainingExpanded,
        limits.maxCompressionRatio,
        limits.minRatioCheckBytes,
        rec.compressedSize
      );
    } else {
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        `Unsupported ZIP compression method ${rec.method}.`,
        safePath
      );
    }

    if (computeCrc32(inflated) !== rec.crc32) {
      throw new WorkspaceMigrationError(
        'migration-zip-crc-mismatch',
        'ZIP entry CRC-32 checksum mismatch.',
        safePath
      );
    }

    budget.totalCompressedBytes += rec.compressedSize;
    budget.totalExpandedBytes += inflated.byteLength;

    if (
      budget.totalExpandedBytes >= limits.minRatioCheckBytes &&
      budget.totalExpandedBytes / Math.max(1, budget.outerInputBytes) >
        limits.maxCompressionRatio
    ) {
      throw new WorkspaceMigrationError(
        'migration-zip-bomb',
        'Cumulative archive expansion ratio exceeded limit.',
        safePath
      );
    }

    if (options.unpackNestedZips && isNestedZip) {
      if (depth >= limits.maxZipNestingDepth) {
        throw new WorkspaceMigrationError(
          'migration-zip-nesting-exceeded',
          'Nested ZIP depth exceeded maximum allowed nesting depth.',
          safePath
        );
      }
      await readZipLayer(inflated, depth + 1, limits, budget, options);
      continue;
    }

    if (budget.entries.length >= limits.maxEntries) {
      throw new WorkspaceMigrationError(
        'migration-zip-entries-exceeded',
        'ZIP archive exceeded maximum entry count.',
        safePath
      );
    }

    if (budget.seenLowerPaths.has(lowerPath)) {
      // Deterministic conflict rejection on duplicate archive paths.
      throw new WorkspaceMigrationError(
        'migration-zip-invalid',
        'ZIP archive contains duplicate normalized entry path.',
        safePath
      );
    }
    budget.seenLowerPaths.add(lowerPath);

    budget.entries.push({
      bytes: inflated,
      compressedSize: rec.compressedSize,
      crc32: rec.crc32,
      depth,
      path: safePath,
      uncompressedSize: inflated.byteLength,
    });
  }
}

/** Evaluates read migration archive safe in the workspace migrator and CloudSafe import engine. */
export async function readMigrationArchiveSafe(
  bytes: Uint8Array,
  limitsInput?: MigrationLimits,
  options?: Readonly<{ unpackNestedZips?: boolean }>
): Promise<MigrationArchiveReadResult> {
  const limits = resolveMigrationLimits(limitsInput);
  if (bytes.byteLength > limits.maxInputBytes) {
    throw new WorkspaceMigrationError(
      'migration-input-too-large',
      `Archive input (${bytes.byteLength} bytes) exceeds limit (${limits.maxInputBytes} bytes).`
    );
  }
  const budget: ZipReadBudget = {
    entries: [],
    outerInputBytes: bytes.byteLength,
    seenLowerPaths: new Set<string>(),
    skippedControlEntries: [],
    totalCompressedBytes: 0,
    totalExpandedBytes: 0,
  };
  await readZipLayer(bytes, 0, limits, budget, {
    unpackNestedZips: options?.unpackNestedZips ?? true,
  });
  budget.entries.sort((a, b) => compareBytewise(a.path, b.path));
  return {
    entries: budget.entries,
    skippedControlEntries: budget.skippedControlEntries,
    totalCompressedBytes: budget.totalCompressedBytes,
    totalExpandedBytes: budget.totalExpandedBytes,
  };
}

/** Evaluates build deterministic zip archive in the workspace migrator and CloudSafe import engine. */
export function buildDeterministicZipArchive(
  entries: ReadonlyArray<Readonly<{ bytes: Uint8Array; path: string }>>
): Uint8Array {
  const sorted = [...entries].sort((a, b) => compareBytewise(a.path, b.path));
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBytes = UTF8_ENCODER.encode(entry.path);
    const data = entry.bytes;
    const crc = computeCrc32(data);

    // Local File Header (fixed DOS time 00:00:00, date 1980-01-01 = 0x0021)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, ZIP_LFH_SIG, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, ZIP_UTF8_FLAG, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x00_21, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.byteLength, true);
    lv.setUint32(22, data.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, ZIP_CDH_SIG, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, ZIP_UTF8_FLAG, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x00_21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.byteLength, true);
    cv.setUint32(24, data.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    cdParts.push(cdh);

    offset += lfh.byteLength + data.byteLength;
  }

  let cdSize = 0;
  for (const p of cdParts) cdSize += p.byteLength;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, ZIP_EOCD_SIG, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, sorted.length, true);
  ev.setUint16(10, sorted.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of cdParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

/** Evaluates export migrated vault zip in the workspace migrator and CloudSafe import engine. */
export function exportMigratedVaultZip(report: MigrationReport): Uint8Array {
  const zipEntries: Array<{ bytes: Uint8Array; path: string }> = [];
  for (const doc of report.documents) {
    zipEntries.push({
      bytes: UTF8_ENCODER.encode(doc.markdown),
      path: doc.vaultPath,
    });
  }
  for (const rec of report.records) {
    zipEntries.push({
      bytes: UTF8_ENCODER.encode(rec.baseYaml),
      path: rec.basePath,
    });
  }
  for (const asset of report.assets) {
    if (asset.bytes && asset.bytes.byteLength > 0) {
      zipEntries.push({
        bytes: asset.bytes,
        path: asset.vaultPath,
      });
    }
  }
  // Safe ledger summary (zero raw secrets, zero raw DLP excerpts).
  const ledgerSummary = canonicalJson({
    cloudSafePrivateCount: report.cloudSafePrivateCount,
    createdAt: report.createdAt,
    dlpHitCount: report.dlpHitCount,
    fidelityScore: report.fidelityScore,
    ledger: report.ledger,
    linkGraph: report.linkGraph,
    manifest: report.manifest,
    quarantine: report.quarantine,
    source: report.source,
    stats: report.stats,
  });
  zipEntries.push({
    bytes: UTF8_ENCODER.encode(`${ledgerSummary}\n`),
    path: 'migration-ledger.json',
  });
  return buildDeterministicZipArchive(zipEntries);
}

// Hardened XXE-Safe XML Scanner & HTML-Aware Scanner

const XHTML_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  apos: "'",
  bull: '\u2022',
  copy: '\u00A9',
  divide: '\u00F7',
  gt: '>',
  hellip: '\u2026',
  laquo: '\u00AB',
  ldquo: '\u201C',
  lsquo: '\u2018',
  lt: '<',
  mdash: '\u2014',
  middot: '\u00B7',
  nbsp: '\u00A0',
  ndash: '\u2013',
  quot: '"',
  raquo: '\u00BB',
  rdquo: '\u201D',
  reg: '\u00AE',
  rsquo: '\u2019',
  times: '\u00D7',
  trade: '\u2122',
});

/** Evaluates decode html xml entities in the workspace migrator and CloudSafe import engine. */
export function decodeHtmlXmlEntities(text: string): string {
  return text.replaceAll(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,16});/g,
    (match, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const cp = Number.parseInt(body.slice(2), 16);
        if (cp > 0 && cp <= 0x10_ff_ff) return String.fromCodePoint(cp);
        return match;
      }
      if (body.startsWith('#')) {
        const cp = Number.parseInt(body.slice(1), 10);
        if (cp > 0 && cp <= 0x10_ff_ff) return String.fromCodePoint(cp);
        return match;
      }
      const mapped = XHTML_NAMED_ENTITIES[body.toLowerCase()];
      return mapped ?? match;
    }
  );
}

export const EVERNOTE_OUTER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-export\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/evernote-export[234]?\.dtd["']\s*>$/i;

export const EVERNOTE_INNER_DOCTYPE_RE =
  /^<!DOCTYPE\s+en-note\s+SYSTEM\s+["']https?:\/\/xml\.evernote\.com\/pub\/enml2?\.dtd["']\s*>$/i;

export function parseXmlAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([A-Za-z_:@][A-Za-z0-9_.:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(raw)) !== null) {
    const name = m[1];
    const val = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[name] = decodeHtmlXmlEntities(val);
  }
  return attrs;
}
