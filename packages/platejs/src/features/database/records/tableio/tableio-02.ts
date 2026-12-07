import {
  assertSafeZipEntryName,
  crc32,
  decodeCp437,
  type ResolvedTableIoLimits,
  resolveTableIoLimits,
  type SafeZipEntry,
  type SafeZipReadResult,
  type TableIoErrorCode,
  type TableIoLimits,
  UTF8_ENCODER,
  type ZipArchiveEntryInput,
} from './tableio-01';

async function inflateDeflateRawBounded(
  compressed: Uint8Array,
  limits: ResolvedTableIoLimits,
  totalExpandedBefore: number,
  totalCompressedSoFar: number
): Promise<
  | Readonly<{ code: TableIoErrorCode; message: string; ok: false }>
  | Readonly<{ data: Uint8Array; ok: true }>
> {
  if (typeof DecompressionStream !== 'function') {
    return {
      code: 'tableio-invalid-zip',
      message: 'Web DecompressionStream is unavailable in this runtime.',
      ok: false,
    };
  }

  const SLICE_SIZE = 4096;
  let offset = 0;
  const sourceStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= compressed.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + SLICE_SIZE, compressed.byteLength);
      const chunk = new Uint8Array(end - offset);
      chunk.set(compressed.subarray(offset, end));
      offset = end;
      controller.enqueue(chunk);
    },
  });

  const ds = new DecompressionStream('deflate-raw');
  const piped = sourceStream.pipeThrough(
    ds as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
  );
  const reader = piped.getReader();

  const chunks: Uint8Array[] = [];
  let entryBytes = 0;
  const compressedDenom = Math.max(1, compressed.byteLength);
  const totalCompressedDenom = Math.max(1, totalCompressedSoFar);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      entryBytes += value.byteLength;
      const totalExpanded = totalExpandedBefore + entryBytes;

      if (entryBytes > limits.maxEntryBytes) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `ZIP entry expanded beyond maxEntryBytes (${String(limits.maxEntryBytes)}).`,
          ok: false,
        };
      }
      if (totalExpanded > limits.maxExpandedBytes) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `ZIP archive expanded beyond maxExpandedBytes (${String(limits.maxExpandedBytes)}).`,
          ok: false,
        };
      }
      if (
        entryBytes >= limits.minRatioCheckBytes &&
        entryBytes > compressedDenom * limits.maxCompressionRatio
      ) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `ZIP entry compression ratio exceeded ${String(limits.maxCompressionRatio)}:1.`,
          ok: false,
        };
      }
      if (
        totalExpanded >= limits.minRatioCheckBytes &&
        totalExpanded > totalCompressedDenom * limits.maxCompressionRatio
      ) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `Aggregate ZIP compression ratio exceeded ${String(limits.maxCompressionRatio)}:1.`,
          ok: false,
        };
      }

      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return {
      code: 'tableio-invalid-zip',
      message: 'Failed to decompress DEFLATE ZIP entry.',
      ok: false,
    };
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(entryBytes);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return { data: out, ok: true };
}

/** Runs read safe zip archive from `bytes`, `limitsInput` within the edge-safe engine. */
export async function readSafeZipArchive(
  bytes: Uint8Array,
  limitsInput?: TableIoLimits
): Promise<SafeZipReadResult> {
  const limits = resolveTableIoLimits(limitsInput);
  if (bytes.byteLength > limits.maxInputBytes) {
    return {
      code: 'tableio-zip-bomb',
      message: `Input archive exceeds maxInputBytes (${String(limits.maxInputBytes)}).`,
      ok: false,
    };
  }
  if (bytes.byteLength < 22) {
    return {
      code: 'tableio-invalid-zip',
      message: 'Input is too small to be a valid ZIP archive.',
      ok: false,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD scanning backwards while ensuring exact trailing extent.
  const minEocdOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === 0x06_05_4b_50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    return {
      code: 'tableio-invalid-zip',
      message: 'Missing or invalid ZIP End of Central Directory record.',
      ok: false,
    };
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNum === 0xff_ff ||
    cdDisk === 0xff_ff ||
    diskEntries === 0xff_ff ||
    totalEntries === 0xff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    cdOffset === 0xff_ff_ff_ff
  ) {
    return {
      code: 'tableio-invalid-zip',
      message: 'ZIP64 archives are not supported.',
      ok: false,
    };
  }
  if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    return {
      code: 'tableio-invalid-zip',
      message: 'Multi-disk ZIP archives are not supported.',
      ok: false,
    };
  }
  if (totalEntries > limits.maxEntries) {
    return {
      code: 'tableio-zip-bomb',
      message: `ZIP entry count (${String(totalEntries)}) exceeds maxEntries (${String(limits.maxEntries)}).`,
      ok: false,
    };
  }
  if (cdOffset + cdSize > eocdOffset) {
    return {
      code: 'tableio-invalid-zip',
      message: 'ZIP Central Directory extends past EOCD.',
      ok: false,
    };
  }

  type ParsedCdEntry = Readonly<{
    cdCompressedSize: number;
    cdCrc32: number;
    cdFlags: number;
    cdMethod: 0 | 8;
    cdUncompressedSize: number;
    dataEnd: number;
    dataStart: number;
    localOffset: number;
    name: string;
  }>;

  const parsedEntries: ParsedCdEntry[] = [];
  const seenLower = new Set<string>();
  let cdCursor = cdOffset;
  let declaredTotalExpanded = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cdCursor + 46 > cdOffset + cdSize) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Truncated ZIP Central Directory entry.',
        ok: false,
      };
    }
    if (view.getUint32(cdCursor, true) !== 0x02_01_4b_50) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Invalid ZIP Central Directory signature.',
        ok: false,
      };
    }
    const cdFlags = view.getUint16(cdCursor + 8, true);
    const cdMethod = view.getUint16(cdCursor + 10, true);
    const cdCrc32 = view.getUint32(cdCursor + 16, true);
    const cdCompressedSize = view.getUint32(cdCursor + 20, true);
    const cdUncompressedSize = view.getUint32(cdCursor + 24, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const externalAttr = view.getUint32(cdCursor + 38, true);
    const localOffset = view.getUint32(cdCursor + 42, true);

    const recordEnd = cdCursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Truncated ZIP Central Directory metadata.',
        ok: false,
      };
    }

    if ((cdFlags & 0x20_41) !== 0) {
      return {
        code: 'tableio-zip-encrypted',
        message: 'Encrypted ZIP entries are not allowed.',
        ok: false,
      };
    }
    if (((externalAttr >>> 16) & 0o17_0000) === 0o12_0000) {
      return {
        code: 'tableio-path-traversal',
        message: 'Symbolic link ZIP entries are not allowed.',
        ok: false,
      };
    }
    if (cdMethod !== 0 && cdMethod !== 8) {
      return {
        code: 'tableio-invalid-zip',
        message: `Unsupported ZIP compression method: ${String(cdMethod)}.`,
        ok: false,
      };
    }
    if (
      cdCompressedSize === 0xff_ff_ff_ff ||
      cdUncompressedSize === 0xff_ff_ff_ff ||
      localOffset === 0xff_ff_ff_ff
    ) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP64 entry sizes are not supported.',
        ok: false,
      };
    }

    // Check CD extra field for ZIP64 tag 0x0001.
    const extraStart = cdCursor + 46 + nameLen;
    let exPos = extraStart;
    const extraEnd = extraStart + extraLen;
    while (exPos + 4 <= extraEnd) {
      const headerId = view.getUint16(exPos, true);
      const dataSize = view.getUint16(exPos + 2, true);
      if (headerId === 0x00_01) {
        return {
          code: 'tableio-invalid-zip',
          message: 'ZIP64 extra field is not supported.',
          ok: false,
        };
      }
      exPos += 4 + dataSize;
    }

    const nameBytes = bytes.subarray(cdCursor + 46, cdCursor + 46 + nameLen);
    let name: string;
    if ((cdFlags & 0x08_00) !== 0) {
      try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
      } catch {
        return {
          code: 'tableio-invalid-zip',
          message: 'Invalid UTF-8 ZIP entry filename.',
          ok: false,
        };
      }
    } else {
      name = decodeCp437(nameBytes);
    }

    const nameErr = assertSafeZipEntryName(name, seenLower);
    if (nameErr) {
      return { ...nameErr, ok: false };
    }

    if (cdUncompressedSize > limits.maxEntryBytes) {
      return {
        code: 'tableio-zip-bomb',
        message: `ZIP entry "${name.slice(0, 64)}" exceeds maxEntryBytes.`,
        ok: false,
      };
    }
    declaredTotalExpanded += cdUncompressedSize;
    if (declaredTotalExpanded > limits.maxExpandedBytes) {
      return {
        code: 'tableio-zip-bomb',
        message: 'ZIP declared total expanded bytes exceed maxExpandedBytes.',
        ok: false,
      };
    }
    if (
      cdUncompressedSize >= limits.minRatioCheckBytes &&
      cdUncompressedSize >
        Math.max(1, cdCompressedSize) * limits.maxCompressionRatio
    ) {
      return {
        code: 'tableio-zip-bomb',
        message: `ZIP entry "${name.slice(0, 64)}" exceeds maxCompressionRatio.`,
        ok: false,
      };
    }

    // Validate Local File Header.
    if (localOffset + 30 > cdOffset) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP Local File Header lies out of bounds.',
        ok: false,
      };
    }
    if (view.getUint32(localOffset, true) !== 0x04_03_4b_50) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Invalid ZIP Local File Header signature.',
        ok: false,
      };
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc32 = view.getUint32(localOffset + 14, true);
    const localCompressedSize = view.getUint32(localOffset + 18, true);
    const localUncompressedSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);

    if (
      localMethod !== cdMethod ||
      (localFlags & 0x20_41) !== 0 ||
      localNameLen !== nameLen
    ) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP Local File Header does not match Central Directory.',
        ok: false,
      };
    }

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + cdCompressedSize;
    if (dataEnd > cdOffset) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP entry payload extends into Central Directory.',
        ok: false,
      };
    }

    // Verify local filename matches CD filename byte-for-byte.
    for (let k = 0; k < nameLen; k++) {
      if (bytes[localOffset + 30 + k] !== nameBytes[k]) {
        return {
          code: 'tableio-invalid-zip',
          message: 'ZIP Local File Header filename mismatch.',
          ok: false,
        };
      }
    }

    const hasDataDescriptor = (localFlags & 0x00_08) !== 0;
    if (hasDataDescriptor) {
      if (
        (localCrc32 !== 0 && localCrc32 !== cdCrc32) ||
        (localCompressedSize !== 0 &&
          localCompressedSize !== cdCompressedSize) ||
        (localUncompressedSize !== 0 &&
          localUncompressedSize !== cdUncompressedSize)
      ) {
        return {
          code: 'tableio-invalid-zip',
          message: 'ZIP bit-3 Local File Header metadata mismatch.',
          ok: false,
        };
      }
    } else if (
      localCrc32 !== cdCrc32 ||
      localCompressedSize !== cdCompressedSize ||
      localUncompressedSize !== cdUncompressedSize
    ) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP Local File Header size/CRC mismatch.',
        ok: false,
      };
    }

    parsedEntries.push({
      cdCompressedSize,
      cdCrc32,
      cdFlags,
      cdMethod,
      cdUncompressedSize,
      dataEnd,
      dataStart,
      localOffset,
      name,
    });
    cdCursor = recordEnd;
  }

  // Reject overlapping local entry ranges (chameleon/overlapping ZIP bombs).
  const sortedRanges = [...parsedEntries].sort(
    (a, b) => a.localOffset - b.localOffset
  );
  for (let i = 1; i < sortedRanges.length; i++) {
    if (sortedRanges[i].localOffset < sortedRanges[i - 1].dataEnd) {
      return {
        code: 'tableio-zip-bomb',
        message: 'Overlapping ZIP entry byte ranges rejected.',
        ok: false,
      };
    }
  }

  const outEntries: SafeZipEntry[] = [];
  let totalExpandedBytes = 0;
  let totalCompressedBytes = 0;

  for (const entry of parsedEntries) {
    // Skip directory entries cleanly.
    if (entry.name.endsWith('/')) continue;

    const compressedSlice = bytes.subarray(entry.dataStart, entry.dataEnd);
    totalCompressedBytes += compressedSlice.byteLength;

    let data: Uint8Array;
    if (entry.cdMethod === 0) {
      if (entry.cdCompressedSize !== entry.cdUncompressedSize) {
        return {
          code: 'tableio-invalid-zip',
          message: 'STORE ZIP entry compressed/uncompressed size mismatch.',
          ok: false,
        };
      }
      if (
        totalExpandedBytes + compressedSlice.byteLength >
        limits.maxExpandedBytes
      ) {
        return {
          code: 'tableio-zip-bomb',
          message: 'ZIP archive expanded bytes exceed maxExpandedBytes.',
          ok: false,
        };
      }
      data = new Uint8Array(compressedSlice.byteLength);
      data.set(compressedSlice);
    } else {
      const inflated = await inflateDeflateRawBounded(
        compressedSlice,
        limits,
        totalExpandedBytes,
        totalCompressedBytes
      );
      if (!inflated.ok) return inflated;
      ({ data } = inflated);
    }

    if (data.byteLength !== entry.cdUncompressedSize) {
      return {
        code: 'tableio-invalid-zip',
        message: `ZIP entry "${entry.name.slice(0, 64)}" expanded size does not match Central Directory.`,
        ok: false,
      };
    }
    if (crc32(data) !== entry.cdCrc32) {
      return {
        code: 'tableio-invalid-zip',
        message: `ZIP entry "${entry.name.slice(0, 64)}" failed CRC-32 check.`,
        ok: false,
      };
    }

    totalExpandedBytes += data.byteLength;
    outEntries.push({
      compressedSize: entry.cdCompressedSize,
      compressionMethod: entry.cdMethod,
      crc32: entry.cdCrc32,
      data,
      name: entry.name,
      uncompressedSize: entry.cdUncompressedSize,
    });
  }

  return {
    entries: outEntries,
    ok: true,
    totalCompressedBytes,
    totalExpandedBytes,
  };
}

/** Constructs table io zip archive from `entries` for the edge-safe engine. */
export function buildTableIoZipArchive(
  entries: readonly ZipArchiveEntryInput[]
): Uint8Array {
  const prepared = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const dataBytes =
      typeof entry.data === 'string'
        ? UTF8_ENCODER.encode(entry.data)
        : entry.data;
    return {
      crc: crc32(dataBytes),
      dataBytes,
      nameBytes,
      offset: 0,
    };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    cdTotal += 46 + item.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  // Fixed deterministic DOS timestamp: 1980-01-01 00:00:00
  const DOS_TIME = 0x00_00;
  const DOS_DATE = 0x00_21;
  const UTF8_FLAG = 0x08_00;
  const STORE_METHOD = 0;

  let cursor = 0;
  for (const item of prepared) {
    view.setUint32(cursor, 0x04_03_4b_50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, UTF8_FLAG, true);
    view.setUint16(cursor + 8, STORE_METHOD, true);
    view.setUint16(cursor + 10, DOS_TIME, true);
    view.setUint16(cursor + 12, DOS_DATE, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.dataBytes.length, true);
    view.setUint32(cursor + 22, item.dataBytes.length, true);
    view.setUint16(cursor + 26, item.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true);
    out.set(item.nameBytes, cursor + 30);
    out.set(item.dataBytes, cursor + 30 + item.nameBytes.length);
    cursor += 30 + item.nameBytes.length + item.dataBytes.length;
  }

  const cdStart = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, 0x02_01_4b_50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, UTF8_FLAG, true);
    view.setUint16(cursor + 10, STORE_METHOD, true);
    view.setUint16(cursor + 12, DOS_TIME, true);
    view.setUint16(cursor + 14, DOS_DATE, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.dataBytes.length, true);
    view.setUint32(cursor + 24, item.dataBytes.length, true);
    view.setUint16(cursor + 28, item.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, item.offset, true);
    out.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.length;
  }

  view.setUint32(cursor, 0x06_05_4b_50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, cdTotal, true);
  view.setUint32(cursor + 16, cdStart, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7_ff) ||
    (cp >= 0xe0_00 && cp <= 0xff_fd) ||
    (cp >= 0x1_00_00 && cp <= 0x10_ff_ff)
  );
}

export function stripIllegalXmlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc_00 && code <= 0xdf_ff) {
      continue;
    }
    if (isValidXml10CodePoint(code)) {
      out += value[i];
    }
  }
  return out;
}

export function escapeXml(value: string): string {
  const clean = stripIllegalXmlChars(value);
  return clean
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function decodeXmlEntities(text: string): string | null {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf('&', i);
    if (amp === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, amp);
    const semi = text.indexOf(';', amp + 1);
    if (semi === -1 || semi - amp > 12) return null;
    const entity = text.slice(amp + 1, semi);
    if (entity === 'amp') out += '&';
    else if (entity === 'lt') out += '<';
    else if (entity === 'gt') out += '>';
    else if (entity === 'quot') out += '"';
    else if (entity === 'apos') out += "'";
    else if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else if (entity.startsWith('#')) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else {
      return null;
    }
    i = semi + 1;
  }
  return out;
}

export function getLocalXmlName(rawName: string): string {
  const colon = rawName.indexOf(':');
  return colon !== -1 ? rawName.slice(colon + 1) : rawName;
}
