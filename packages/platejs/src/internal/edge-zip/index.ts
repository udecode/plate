const UTF8_ENCODER = new TextEncoder();

const ZIP_LFH_SIG = 0x04_03_4b_50;
const ZIP_CDH_SIG = 0x02_01_4b_50;
const ZIP_EOCD_SIG = 0x06_05_4b_50;
const ZIP_UTF8_FLAG = 0x08_00;
const ZIP_DOS_TIME = 0x00_00;
const ZIP_DOS_DATE = 0x00_21;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }

  return table;
})();

/** Entry payload for pure-TS PKZIP STORE archive generation. */
export type StoredZipEntry = Readonly<{
  data: Uint8Array;
  name: string;
}>;

/** Pure ES2023+DOM IEEE 802.3 CRC-32 checksum with zero Node dependencies. */
export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0;
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

/**
 * Pure ES2023+DOM deterministic PKZIP STORE archive builder with UTF-8 filenames
 * and fixed DOS timestamp (1980-01-01 00:00:00).
 */
export function buildStoredZip(entries: readonly StoredZipEntry[]): Uint8Array {
  const prepared = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const dataBytes = entry.data;

    return {
      crc: computeCrc32(dataBytes),
      dataBytes,
      nameBytes,
      offset: 0,
    };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.byteLength + item.dataBytes.byteLength;
    cdTotal += 46 + item.nameBytes.byteLength;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  let cursor = 0;

  for (const item of prepared) {
    view.setUint32(cursor, ZIP_LFH_SIG, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, ZIP_DOS_TIME, true);
    view.setUint16(cursor + 12, ZIP_DOS_DATE, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.dataBytes.byteLength, true);
    view.setUint32(cursor + 22, item.dataBytes.byteLength, true);
    view.setUint16(cursor + 26, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 28, 0, true);
    out.set(item.nameBytes, cursor + 30);
    out.set(item.dataBytes, cursor + 30 + item.nameBytes.byteLength);
    cursor += 30 + item.nameBytes.byteLength + item.dataBytes.byteLength;
  }

  const cdStart = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, ZIP_CDH_SIG, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, ZIP_UTF8_FLAG, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, ZIP_DOS_TIME, true);
    view.setUint16(cursor + 14, ZIP_DOS_DATE, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.dataBytes.byteLength, true);
    view.setUint32(cursor + 24, item.dataBytes.byteLength, true);
    view.setUint16(cursor + 28, item.nameBytes.byteLength, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, item.offset, true);
    out.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.byteLength;
  }

  view.setUint32(cursor, ZIP_EOCD_SIG, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, cdTotal, true);
  view.setUint32(cursor + 16, cdStart, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}
