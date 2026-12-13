import { TEXT_ENCODER } from './e2ee-vault-01';

/** Thrown when a UTF-8 QR payload exceeds the maximum Version 20 byte capacity for the chosen EC level. */
export class QrCapacityError extends Error {
  override readonly name = 'QrCapacityError';
  readonly byteLength: number;
  readonly maxBytes: number;
  constructor(byteLength: number, maxBytes: number) {
    super(
      `QR payload (${byteLength} bytes) exceeds maximum capacity (${maxBytes} bytes)`
    );
    this.byteLength = byteLength;
    this.maxBytes = maxBytes;
  }
}

/** Encoded ISO/IEC 18004 QR code module grid along with its selected version and error-correction level. */
export interface QrMatrix {
  readonly ecLevel: 'L' | 'M';
  readonly modules: ReadonlyArray<readonly boolean[]>;
  readonly size: number;
  readonly version: number;
}

// ISO/IEC 18004 Table 9 EC block specs for Versions 1..20: [ecPerBlock, g1Count, g1Data, g2Count, g2Data]
type QrEcSpec = readonly [number, number, number, number, number];

const QR_EC_TABLE_L: readonly QrEcSpec[] = [
  [7, 1, 19, 0, 0],
  [10, 1, 34, 0, 0],
  [15, 1, 55, 0, 0],
  [20, 1, 80, 0, 0],
  [26, 1, 108, 0, 0],
  [18, 2, 68, 0, 0],
  [20, 2, 78, 0, 0],
  [24, 2, 97, 0, 0],
  [30, 2, 116, 0, 0],
  [18, 2, 68, 2, 69],
  [20, 4, 81, 0, 0],
  [24, 2, 92, 2, 93],
  [26, 4, 107, 0, 0],
  [30, 3, 115, 1, 116],
  [22, 5, 87, 1, 88],
  [24, 5, 98, 1, 99],
  [28, 1, 107, 5, 108],
  [30, 5, 120, 1, 121],
  [28, 3, 113, 4, 114],
  [28, 3, 107, 5, 108],
];

const QR_EC_TABLE_M: readonly QrEcSpec[] = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
  [30, 1, 50, 4, 51],
  [22, 6, 36, 2, 37],
  [22, 8, 37, 1, 38],
  [24, 4, 40, 5, 41],
  [24, 5, 41, 5, 42],
  [28, 7, 45, 3, 46],
  [28, 10, 46, 1, 47],
  [26, 9, 43, 4, 44],
  [26, 3, 44, 11, 45],
  [26, 3, 41, 13, 42],
];

const QR_ALIGN_POSITIONS: ReadonlyArray<readonly number[]> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

// Separate GF(256) with QR polynomial 0x11d (never shared with Shamir's 0x11b)
function qrGfMul(a: number, b: number): number {
  let x = a & 0xff;
  let y = b & 0xff;
  let result = 0;
  for (let i = 0; i < 8; i++) {
    if ((y & 1) !== 0) result ^= x;
    const carry = x & 0x80;
    x = (x << 1) & 0xff;
    if (carry !== 0) x ^= 0x1d;
    y >>>= 1;
  }
  return result;
}

function qrRsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= qrGfMul(poly[j], root);
    }
    poly = next;
    root = qrGfMul(root, 2);
  }
  return poly;
}

function qrRsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = qrRsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1] ^ qrGfMul(gen[j + 1], factor);
    }
    rem[ecCount - 1] = qrGfMul(gen[ecCount], factor);
  }
  return rem;
}

function qrSelectVersion(byteLen: number, ecLevel: 'L' | 'M'): number {
  const table = ecLevel === 'M' ? QR_EC_TABLE_M : QR_EC_TABLE_L;
  let maxCap = 0;
  for (let v = 1; v <= table.length; v++) {
    const [, g1c, g1d, g2c, g2d] = table[v - 1];
    const totalDataBytes = g1c * g1d + g2c * g2d;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxDataBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    maxCap = maxDataBytes;
    if (byteLen <= maxDataBytes) return v;
  }
  throw new QrCapacityError(byteLen, maxCap);
}

function qrFormatBits(ecLevel: 'L' | 'M', mask: number): number {
  // Format indicator: L = 01, M = 00
  const data = ((ecLevel === 'M' ? 0 : 1) << 3) | (mask & 7);
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x5_37);
  }
  return ((data << 10) | rem) ^ 0x54_12;
}

function qrVersionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1f_25);
  }
  return (version << 12) | rem;
}

function qrMaskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: {
      return (row + col) % 2 === 0;
    }
    case 1: {
      return row % 2 === 0;
    }
    case 2: {
      return col % 3 === 0;
    }
    case 3: {
      return (row + col) % 3 === 0;
    }
    case 4: {
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    }
    case 5: {
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    }
    case 6: {
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
    default: {
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
  }
}

function qrPenaltyScore(grid: boolean[][]): number {
  const n = grid.length;
  let penalty = 0;
  // Rule 1: runs of >= 5
  for (let r = 0; r < n; r++) {
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (
        v === grid[r][c + 1] &&
        v === grid[r + 1][c] &&
        v === grid[r + 1][c + 1]
      ) {
        penalty += 3;
      }
    }
  }
  // Rule 4: dark module balance
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) dark += 1;
    }
  }
  const k = Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5);
  penalty += k * 10;
  return penalty;
}

/** Encodes UTF-8 text into a byte-mode ISO/IEC 18004 QR matrix (Versions 1–20, EC-L or EC-M). */
export function encodeQrMatrix(
  text: string,
  ecLevel: 'L' | 'M' = 'M'
): QrMatrix {
  const bytes = TEXT_ENCODER.encode(text);
  const version = qrSelectVersion(bytes.length, ecLevel);
  const size = 17 + version * 4;
  const spec = (ecLevel === 'M' ? QR_EC_TABLE_M : QR_EC_TABLE_L)[version - 1];
  const [ecPerBlock, g1Count, g1Data, g2Count, g2Data] = spec;
  const totalDataBytes = g1Count * g1Data + g2Count * g2Data;

  // Build bit stream: mode 0100 (byte), 8- or 16-bit char count, payload, terminator, pad bytes
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) {
    pushBits(byte, 8);
  }
  const totalDataBits = totalDataBytes * 8;
  const terminatorLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataCodewords = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataCodewords[i] = b;
  }
  let padToggle = true;
  for (let i = bits.length / 8; i < totalDataBytes; i++) {
    dataCodewords[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into RS blocks & interleave
  const blocks: Array<{ data: Uint8Array; ec: Uint8Array }> = [];
  let offset = 0;
  for (let i = 0; i < g1Count; i++) {
    const slice = dataCodewords.subarray(offset, offset + g1Data);
    offset += g1Data;
    blocks.push({ data: slice, ec: qrRsComputeRemainder(slice, ecPerBlock) });
  }
  for (let i = 0; i < g2Count; i++) {
    const slice = dataCodewords.subarray(offset, offset + g2Data);
    offset += g2Data;
    blocks.push({ data: slice, ec: qrRsComputeRemainder(slice, ecPerBlock) });
  }
  const maxDataLen = Math.max(g1Data, g2Data);
  const interleaved: number[] = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of blocks) {
      if (i < block.data.length) interleaved.push(block.data[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of blocks) {
      interleaved.push(block.ec[i]);
    }
  }

  // Place function patterns
  const base: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const isFn: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    base[r][c] = dark;
    isFn[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFn(r, c, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const alignCoords = QR_ALIGN_POSITIONS[version - 1];
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if (isFn[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFn[8][i]) setFn(8, i, false);
    if (!isFn[i][8]) setFn(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false);
    setFn(size - 1 - i, 8, false);
  }
  setFn(size - 8, 8, true);

  // Version info (Versions 7..20)
  if (version >= 7) {
    const vBits = qrVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // Zig-zag codeword placement
  let bitIdx = 0;
  const totalBits = interleaved.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFn[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx += 1;
        }
        base[r][c] = dark;
      }
    }
  }

  // ISO/IEC 18004 Fig. 25 format placement in grid[row][col] (MSB = bit 14, LSB = bit 0)
  const writeFormat = (grid: boolean[][], fmt: number) => {
    for (let i = 0; i <= 5; i++) grid[8][i] = ((fmt >>> (14 - i)) & 1) !== 0;
    grid[8][7] = ((fmt >>> 8) & 1) !== 0;
    grid[8][8] = ((fmt >>> 7) & 1) !== 0;
    grid[7][8] = ((fmt >>> 6) & 1) !== 0;
    for (let i = 0; i <= 5; i++) grid[i][8] = ((fmt >>> i) & 1) !== 0;
    for (let i = 0; i < 7; i++) {
      grid[size - 1 - i][8] = ((fmt >>> (14 - i)) & 1) !== 0;
    }
    grid[size - 8][8] = true;
    for (let i = 0; i < 8; i++) {
      grid[8][size - 8 + i] = ((fmt >>> (7 - i)) & 1) !== 0;
    }
  };

  // Pick lowest-penalty mask
  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid: boolean[][] = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) =>
        isFn[r][c] ? val : val !== qrMaskCondition(mask, r, c)
      )
    );
    writeFormat(candidate, qrFormatBits(ecLevel, mask));
    const score = qrPenaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestGrid = candidate;
    }
  }
  void bestMask;
  return { ecLevel, modules: bestGrid, size, version };
}

/** Compact SVG `<path>` string and quiet-zone-padded square viewBox size returned by `buildQrSvgPath`. */
export interface QrSvgPath {
  readonly path: string;
  readonly viewBoxSize: number;
}

/** Converts a `QrMatrix` into a single SVG `<path>` string and quiet-zone-padded `viewBoxSize`. */
export function buildQrSvgPath(matrix: QrMatrix, quietZone = 4): QrSvgPath {
  if (!Number.isInteger(quietZone) || quietZone < 0 || quietZone > 16) {
    throw new Error('QR SVG margin must be an integer between 0 and 16');
  }
  const parts: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r][c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return {
    path: parts.join(''),
    viewBoxSize: matrix.size + quietZone * 2,
  };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{5})?$/;

/** Renders UTF-8 text as a self-contained crisp-edged SVG QR code with strict color validation. */
export function renderQrSvg(
  text: string,
  options?: Readonly<{
    bg?: string;
    ecLevel?: 'L' | 'M';
    fg?: string;
    margin?: number;
    size?: number;
  }>
): string {
  const fg = options?.fg ?? '#09090b';
  const bg = options?.bg ?? '#ffffff';
  if (!HEX_COLOR_RE.test(fg) || !HEX_COLOR_RE.test(bg)) {
    throw new Error('QR SVG fg and bg must be strict hex colors');
  }
  const margin = options?.margin ?? 4;
  if (!Number.isInteger(margin) || margin < 0 || margin > 16) {
    throw new Error('QR SVG margin must be an integer between 0 and 16');
  }
  const sizePx = options?.size ?? 192;
  if (!Number.isInteger(sizePx) || sizePx < 32 || sizePx > 2048) {
    throw new Error('QR SVG size must be an integer between 32 and 2048');
  }
  const matrix = encodeQrMatrix(text, options?.ecLevel ?? 'M');
  const { path, viewBoxSize } = buildQrSvgPath(matrix, margin);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" width="${sizePx}" height="${sizePx}" role="img" aria-label="QR code" shape-rendering="crispEdges"><rect width="${viewBoxSize}" height="${viewBoxSize}" fill="${bg}"/><path d="${path}" fill="${fg}"/></svg>`;
}
