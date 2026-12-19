/**
 * Pure TypeScript PKZIP / OPC archive writer with zero DOM, Node, or external deps.
 * Emits deterministic STORE-mode OPC ZIP archives (valid PK\x03\x04 headers + CRC32).
 */

import { crc32 } from '../core/crc32';

export interface ZipEntryInput {
  readonly data: Uint8Array;
  readonly name: string;
}

const SIG_LOCAL_FILE_HEADER = 0x04_03_4b_50;
const SIG_CENTRAL_DIR_HEADER = 0x02_01_4b_50;
const SIG_EOCD = 0x06_05_4b_50;
const ZIP_UTF8_FLAG = 0x08_00;
const ZIP_VERSION = 20;
const ZIP_DOS_DATE = 0x00_21;

const UTF8_ENCODER = new TextEncoder();

/** Creates a valid uncompressed (STORE) PKZIP archive suitable for OOXML/OPC `.docx` packages. */
export function createZipArchive(
  entries: readonly ZipEntryInput[]
): Uint8Array {
  const encodedEntries = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const checksum = crc32(entry.data);
    return {
      checksum,
      data: entry.data,
      nameBytes,
    };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const e of encodedEntries) {
    localTotal += 30 + e.nameBytes.byteLength + e.data.byteLength;
    centralTotal += 46 + e.nameBytes.byteLength;
  }

  const totalSize = localTotal + centralTotal + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  const offsets: number[] = [];
  let cursor = 0;

  for (const e of encodedEntries) {
    offsets.push(cursor);
    view.setUint32(cursor, SIG_LOCAL_FILE_HEADER, true);
    view.setUint16(cursor + 4, ZIP_VERSION, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, ZIP_DOS_DATE, true);
    view.setUint32(cursor + 14, e.checksum, true);
    view.setUint32(cursor + 18, e.data.byteLength, true);
    view.setUint32(cursor + 22, e.data.byteLength, true);
    view.setUint16(cursor + 26, e.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    out.set(e.nameBytes, cursor);
    cursor += e.nameBytes.byteLength;
    out.set(e.data, cursor);
    cursor += e.data.byteLength;
  }

  const cdOffset = cursor;
  for (let i = 0; i < encodedEntries.length; i += 1) {
    const e = encodedEntries[i];
    view.setUint32(cursor, SIG_CENTRAL_DIR_HEADER, true);
    view.setUint16(cursor + 4, ZIP_VERSION, true);
    view.setUint16(cursor + 6, ZIP_VERSION, true);
    view.setUint16(cursor + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, 0, true);
    view.setUint16(cursor + 14, ZIP_DOS_DATE, true);
    view.setUint32(cursor + 16, e.checksum, true);
    view.setUint32(cursor + 20, e.data.byteLength, true);
    view.setUint32(cursor + 24, e.data.byteLength, true);
    view.setUint16(cursor + 28, e.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, offsets[i], true);
    cursor += 46;
    out.set(e.nameBytes, cursor);
    cursor += e.nameBytes.byteLength;
  }

  const cdSize = cursor - cdOffset;
  view.setUint32(cursor, SIG_EOCD, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, encodedEntries.length, true);
  view.setUint16(cursor + 10, encodedEntries.length, true);
  view.setUint32(cursor + 12, cdSize, true);
  view.setUint32(cursor + 16, cdOffset, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}
