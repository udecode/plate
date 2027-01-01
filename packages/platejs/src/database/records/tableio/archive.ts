import { XmlCursor } from '../../../internal/edge-xml';
import { buildStoredZip, SafeZipReader } from '../../../internal/edge-zip';
import {
  failureOf,
  resolveTableIoLimits,
  type TableIoFailure,
  type TableIoLimits,
} from './tables';

/** Structured payload carrying `onCloseTag`, `onOpenTag`, `onText` for the edge-safe engine. */
export type SafeXmlHandlers = Readonly<{
  onCloseTag?: (localName: string) => void;
  onOpenTag?: (
    localName: string,
    attrs: Readonly<Record<string, string>>,
    selfClosing: boolean
  ) => void;
  onText?: (text: string) => void;
}>;

/** Discriminated union of 2 safe xml scan result shapes in the edge-safe engine. */
export type SafeXmlScanResult =
  | TableIoFailure
  | Readonly<{ nodeCount: number; ok: true }>;

/** Structured payload carrying `data`, `name` for the edge-safe engine. */
export type ZipArchiveEntryInput = Readonly<{
  data: Uint8Array | string;
  name: string;
}>;

/** Structured payload carrying `compressedSize`, `compressionMethod`, `crc32`, `data`, `name`, and more for the edge-safe engine. */
export type SafeZipEntry = Readonly<{
  compressedSize: number;
  compressionMethod: 0 | 8;
  crc32: number;
  data: Uint8Array;
  name: string;
  uncompressedSize: number;
}>;

/** Discriminated union of 2 safe zip read result shapes in the edge-safe engine. */
export type SafeZipReadResult =
  | TableIoFailure
  | Readonly<{
      entries: readonly SafeZipEntry[];
      ok: true;
      totalCompressedBytes: number;
      totalExpandedBytes: number;
    }>;

/** Runs scan safe xml from `xml`, `handlers`, `limitsInput` within the edge-safe engine. */
export function scanSafeXml(
  xml: string,
  handlers: SafeXmlHandlers,
  limitsInput?: TableIoLimits
): SafeXmlScanResult {
  try {
    const cursor = new XmlCursor(xml, resolveTableIoLimits(limitsInput));
    for (let event = cursor.next(); event; event = cursor.next()) {
      if (event.kind === 'text') handlers.onText?.(event.text);
      else if (event.kind === 'close') handlers.onCloseTag?.(event.name);
      else handlers.onOpenTag?.(event.name, event.attrs, event.selfClosing);
    }
    return { nodeCount: cursor.nodeCount, ok: true };
  } catch (error) {
    return failureOf(error);
  }
}

/** Runs read safe zip archive from `bytes`, `limitsInput` within the edge-safe engine. */
export async function readSafeZipArchive(
  bytes: Uint8Array,
  limitsInput?: TableIoLimits
): Promise<SafeZipReadResult> {
  try {
    const reader = new SafeZipReader(bytes, resolveTableIoLimits(limitsInput));
    const entries: SafeZipEntry[] = [];
    for (const entry of reader.entries) {
      const { compressedSize, crc32, method, name, uncompressedSize } = entry;
      entries.push({
        compressedSize,
        compressionMethod: method,
        crc32,
        data: await reader.read(entry),
        name,
        uncompressedSize,
      });
    }
    return {
      entries,
      ok: true,
      totalCompressedBytes: reader.compressedBytes,
      totalExpandedBytes: reader.expandedBytes,
    };
  } catch (error) {
    return failureOf(error);
  }
}

/** Constructs table io zip archive from `entries` for the edge-safe engine. */
export function buildTableIoZipArchive(
  entries: readonly ZipArchiveEntryInput[]
): Uint8Array {
  const encoder = new TextEncoder();
  return buildStoredZip(
    entries.map(({ data, name }) => ({
      data: typeof data === 'string' ? encoder.encode(data) : data,
      name,
    }))
  );
}
