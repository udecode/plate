import type { MarkdownDiagnostic } from '../types';
import {
  dequal,
  type BlockIdSpanMap,
  type BlockSpanEntry,
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  type SpanFidelity,
  TextApi,
} from './coreCompat';
import { getMarkdownFrontmatter } from './markdownFrontmatter';

const UTF8_ENCODER = new TextEncoder();

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

const SHA256_H = new Uint32Array([
  0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
  0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
]);

const bytesToHex = (bytes: Uint8Array): string => {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return hex;
};

const sha256Bytes = (input: string | Uint8Array): Uint8Array => {
  const data = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  const byteLen = data.byteLength;
  const totalLen = Math.ceil((byteLen + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(data, 0);
  padded[byteLen] = 0x80;

  const dv = new DataView(padded.buffer);
  const lowBytes = byteLen >>> 0;
  const highBytes = Math.floor(byteLen / 0x1_00_00_00_00) >>> 0;
  const bitLow = (lowBytes << 3) >>> 0;
  const bitHigh = (((highBytes << 3) >>> 0) | (lowBytes >>> 29)) >>> 0;
  dv.setUint32(totalLen - 8, bitHigh, false);
  dv.setUint32(totalLen - 4, bitLow, false);

  const state = new Uint32Array(SHA256_H);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const p = offset + i * 4;
      w[i] =
        ((padded[p] << 24) |
          (padded[p + 1] << 16) |
          (padded[p + 2] << 8) |
          padded[p + 3]) >>>
        0;
    }

    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 =
        ((w15 >>> 7) | (w15 << 25)) ^
        ((w15 >>> 18) | (w15 << 14)) ^
        (w15 >>> 3);
      const s1 =
        ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = state[0];
    let b = state[1];
    let c = state[2];
    let d = state[3];
    let e = state[4];
    let f = state[5];
    let g = state[6];
    let h = state[7];

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
    state[4] = (state[4] + e) >>> 0;
    state[5] = (state[5] + f) >>> 0;
    state[6] = (state[6] + g) >>> 0;
    state[7] = (state[7] + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, state[i], false);
  }

  return out;
};

/** Pure synchronous FIPS 180-4 SHA-256 hex digest with zero Node dependencies. */
export const sha256HexSync = (input: string | Uint8Array): string =>
  bytesToHex(sha256Bytes(input));

const OBSIDIAN_BLOCK_ID_PATTERN = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

export type RawBlockSpan = Readonly<{
  endOffset: number;
  groupEndOffset: number;
  groupStartOffset: number;
  sourceExplicitId?: string;
  startOffset: number;
}>;

type NormalizedBlockSpanEntry = Readonly<{
  blockId: string;
  blockIndex: number;
  encodedHash: string;
  endOffset: number;
  explicitBlockId?: string;
  fidelity: SpanFidelity;
  groupEndOffset: number;
  groupStartOffset: number;
  rawHash: string;
  startOffset: number;
}>;

export type AtomicSpanGroup = Readonly<{
  blockIds: readonly string[];
  entries: readonly NormalizedBlockSpanEntry[];
  groupEndOffset: number;
  groupStartOffset: number;
}>;

export const detectLineEnding = (source: string): '\n' | '\r\n' => {
  const crlf = source.indexOf('\r\n');
  const lf = source.indexOf('\n');

  if (crlf !== -1 && (lf === -1 || crlf < lf)) return '\r\n';

  return '\n';
};

export const normalizeLineEnding = (
  text: string,
  ending: '\n' | '\r\n'
): string => {
  const lf = text.replaceAll(/\r\n?/g, '\n');

  return ending === '\r\n' ? lf.replaceAll('\n', '\r\n') : lf;
};

const stripTransientIdentity = (
  node: Descendant,
  listIdMap?: Map<string, string>
): unknown => {
  if (TextApi.isText(node)) return node;
  if (!ElementApi.isElement(node)) return node;
  const out: Record<string, unknown> = {};

  for (const key of Object.keys(node).sort()) {
    if (key === 'id') continue;
    if (key === 'listId') {
      if (listIdMap) {
        const rawListId = (node as Readonly<Record<string, unknown>>).listId;

        if (typeof rawListId === 'string' && rawListId.length > 0) {
          let canonical = listIdMap.get(rawListId);

          if (!canonical) {
            canonical = `list#${listIdMap.size}`;
            listIdMap.set(rawListId, canonical);
          }
          out.listId = canonical;
        }
      }
      continue;
    }
    if (key === 'children') {
      out.children = node.children.map((child) =>
        stripTransientIdentity(child, listIdMap)
      );
    } else {
      out[key] = (node as Readonly<Record<string, unknown>>)[key];
    }
  }

  return out;
};

export const semanticBlockHash = (node: Descendant): string =>
  sha256HexSync(JSON.stringify(stripTransientIdentity(node)));

const findLastTextLeaf = (
  children: readonly Descendant[]
): Readonly<Record<string, unknown>> | null => {
  let lastLeaf: Readonly<Record<string, unknown>> | null = null;

  for (const child of children) {
    if (TextApi.isText(child)) {
      if (child.text.length > 0 || lastLeaf === null) {
        lastLeaf = child;
      }
    } else if (ElementApi.isElement(child)) {
      const nested = findLastTextLeaf(child.children);

      if (nested !== null) {
        lastLeaf = nested;
      }
    }
  }

  return lastLeaf;
};

export const extractTrailingObsidianBlockId = (
  node: Descendant,
  rawSlice: string
): string | undefined => {
  if (!ElementApi.isElement(node)) return undefined;
  const lastLeaf = findLastTextLeaf(node.children);

  if (!lastLeaf) return undefined;
  if (lastLeaf.code === true) return undefined;
  const lastText = typeof lastLeaf.text === 'string' ? lastLeaf.text : '';
  const match = OBSIDIAN_BLOCK_ID_PATTERN.exec(lastText);

  if (!match?.[1]) return undefined;

  const trimmedRaw = rawSlice.trimEnd();
  const suffix = `^${match[1]}`;

  if (!trimmedRaw.endsWith(suffix)) return undefined;
  const caretPos = trimmedRaw.length - suffix.length;

  if (caretPos > 0) {
    const prevCh = trimmedRaw[caretPos - 1];

    if (prevCh !== ' ' && prevCh !== '\t') return undefined;
  }

  return match[1];
};

export const diagnosticOverlapsSpan = (
  diagnostic: MarkdownDiagnostic,
  span: RawBlockSpan
): boolean => {
  if (!('impact' in diagnostic) || diagnostic.impact !== 'lossy') {
    return false;
  }
  if (!('source' in diagnostic) || !diagnostic.source) return false;
  const start = diagnostic.source.start?.offset;
  const end = diagnostic.source.end?.offset;

  if (typeof start !== 'number') return false;
  const diagEnd = typeof end === 'number' ? end : start;

  return start < span.groupEndOffset && diagEnd >= span.groupStartOffset;
};

export const buildAtomicSpanGroups = (
  baseSpans: BlockIdSpanMap | readonly BlockSpanEntry[],
  baseDoc?: EditorDocumentValue,
  baseText = ''
): readonly AtomicSpanGroup[] => {
  const baseNodesById = new Map<
    string,
    Readonly<{ index: number; node: Descendant }>
  >();

  if (baseDoc) {
    for (let i = 0; i < baseDoc.children.length; i += 1) {
      const child = baseDoc.children[i];

      if (!ElementApi.isElement(child)) continue;
      const { id } = child as Readonly<Record<string, unknown>>;

      if (typeof id === 'string' && id.length > 0 && !baseNodesById.has(id)) {
        baseNodesById.set(id, { index: i, node: child });
      }
    }
  }

  const normalized: NormalizedBlockSpanEntry[] = [];

  const pushEntry = (
    entry: BlockSpanEntry,
    fallbackId: string | undefined,
    fallbackIndex: number
  ) => {
    const rawBlockId =
      typeof entry.blockId === 'string' && entry.blockId.length > 0
        ? entry.blockId
        : fallbackId;
    const baseInfo = rawBlockId ? baseNodesById.get(rawBlockId) : undefined;
    const blockIndex = entry.blockIndex ?? baseInfo?.index ?? fallbackIndex;
    const docNode = baseInfo?.node ?? baseDoc?.children[blockIndex];
    const resolvedBlockId =
      rawBlockId ??
      (docNode &&
      ElementApi.isElement(docNode) &&
      typeof (docNode as Readonly<Record<string, unknown>>).id === 'string' &&
      ((docNode as Readonly<Record<string, unknown>>).id as string).length > 0
        ? ((docNode as Readonly<Record<string, unknown>>).id as string)
        : undefined);

    if (!resolvedBlockId) return;

    const encodedHash =
      entry.encodedHash ?? (docNode ? semanticBlockHash(docNode) : undefined);

    if (!encodedHash) return;

    normalized.push({
      blockId: resolvedBlockId,
      blockIndex,
      encodedHash,
      endOffset: entry.endOffset,
      ...(entry.explicitBlockId !== undefined
        ? { explicitBlockId: entry.explicitBlockId }
        : {}),
      fidelity: entry.fidelity ?? 'exact',
      groupEndOffset: entry.groupEndOffset ?? entry.endOffset,
      groupStartOffset: entry.groupStartOffset ?? entry.startOffset,
      rawHash:
        entry.rawHash ??
        sha256HexSync(baseText.slice(entry.startOffset, entry.endOffset)),
      startOffset: entry.startOffset,
    });
  };

  if (Array.isArray(baseSpans)) {
    for (let i = 0; i < baseSpans.length; i += 1) {
      pushEntry(baseSpans[i], undefined, i);
    }
  } else {
    let idx = 0;

    for (const [key, entry] of Object.entries(baseSpans)) {
      pushEntry(entry, key, idx);
      idx += 1;
    }
  }

  normalized.sort(
    (a, b) => a.blockIndex - b.blockIndex || a.startOffset - b.startOffset
  );

  const groups: Array<{
    blockIds: string[];
    entries: NormalizedBlockSpanEntry[];
    groupEndOffset: number;
    groupStartOffset: number;
  }> = [];

  for (const entry of normalized) {
    const prev = groups.at(-1);

    if (
      prev &&
      prev.groupStartOffset === entry.groupStartOffset &&
      prev.groupEndOffset === entry.groupEndOffset
    ) {
      prev.blockIds.push(entry.blockId);
      prev.entries.push(entry);
    } else {
      groups.push({
        blockIds: [entry.blockId],
        entries: [entry],
        groupEndOffset: entry.groupEndOffset,
        groupStartOffset: entry.groupStartOffset,
      });
    }
  }

  return groups;
};

export const canonicalListStructure = (
  doc: EditorDocumentValue
): ReadonlyArray<string | null> => {
  const map = new Map<string, string>();

  return doc.children.map((node) => {
    if (!ElementApi.isElement(node)) return null;
    const rawListId = (node as Readonly<Record<string, unknown>>).listId;

    if (typeof rawListId !== 'string' || rawListId.length === 0) return null;
    let canonical = map.get(rawListId);

    if (!canonical) {
      canonical = `list#${map.size}`;
      map.set(rawListId, canonical);
    }

    return canonical;
  });
};

export const documentsSemanticallyEqual = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean => {
  if (!dequal(getMarkdownFrontmatter(left), getMarkdownFrontmatter(right))) {
    return false;
  }
  if (left.children.length !== right.children.length) return false;
  const leftListMap = new Map<string, string>();
  const rightListMap = new Map<string, string>();

  for (let i = 0; i < left.children.length; i += 1) {
    if (
      !dequal(
        stripTransientIdentity(left.children[i], leftListMap),
        stripTransientIdentity(right.children[i], rightListMap)
      )
    ) {
      return false;
    }
  }

  return true;
};
