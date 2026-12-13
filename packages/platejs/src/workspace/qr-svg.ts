// Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L,
// Versions 1-5, up to 106 UTF-8 bytes) outputting a single crisp SVG path.

type QrVersionSpec = Readonly<{
  alignment: readonly number[];
  dataCodewords: number;
  ecCodewords: number;
  size: number;
  version: number;
}>;

// Single-block ECC Level L tables from ISO/IEC 18004 Table 9.
const QR_VERSIONS_L: readonly QrVersionSpec[] = [
  { alignment: [], dataCodewords: 19, ecCodewords: 7, size: 21, version: 1 },
  {
    alignment: [6, 18],
    dataCodewords: 34,
    ecCodewords: 10,
    size: 25,
    version: 2,
  },
  {
    alignment: [6, 22],
    dataCodewords: 55,
    ecCodewords: 15,
    size: 29,
    version: 3,
  },
  {
    alignment: [6, 26],
    dataCodewords: 80,
    ecCodewords: 20,
    size: 33,
    version: 4,
  },
  {
    alignment: [6, 30],
    dataCodewords: 108,
    ecCodewords: 26,
    size: 37,
    version: 5,
  },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x1_00) x ^= 0x1_1d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j += 1) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

/** Computes the 15-bit ISO/IEC 18004 BCH(15,5) format string for ECC Level L and a mask pattern (0-7). */
export function computeWorkspaceQrFormatBits(maskPattern: number): number {
  const data = (0b01 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= 0x5_37 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x54_12;
}

function buildDataCodewords(
  bytes: Uint8Array,
  spec: QrVersionSpec
): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = spec.dataCodewords * 8;
  const terminatorLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let value = 0;
    for (let b = 0; b < 8; b += 1) {
      value = (value << 1) | bits[i * 8 + b];
    }
    codewords[i] = value;
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  for (let i = bits.length / 8; i < spec.dataCodewords; i += 1) {
    codewords[i] = pads[padIdx % 2];
    padIdx += 1;
  }
  return codewords;
}

function maskBit(pattern: number, row: number, col: number): boolean {
  switch (pattern) {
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
    case 7: {
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
    default: {
      return false;
    }
  }
}

function evaluatePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0;
  const at = (r: number, c: number) => modules[r * size + c];

  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (at(r, c) === at(r, c - 1)) {
        run += 1;
        if (run === 5) penalty += 3;
        else if (run > 5) penalty += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (at(r, c) === at(r - 1, c)) {
        run += 1;
        if (run === 5) penalty += 3;
        else if (run > 5) penalty += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) {
        penalty += 3;
      }
    }
  }
  let dark = 0;
  for (const m of modules) {
    if (m) dark += 1;
  }
  const ratio = Math.abs((dark * 100) / (size * size) - 50);
  penalty += Math.floor(ratio / 5) * 10;
  return penalty;
}

/** Packed byte-grid QR matrix returned by `encodeWorkspaceQrMatrix`. */
export type WorkspaceQrMatrix = Readonly<{
  modules: Uint8Array;
  size: number;
  version: number;
}>;

/** Compact SVG path data and square viewBox dimension returned by `buildWorkspaceQrSvgPath`. */
export type WorkspaceQrSvgPath = Readonly<{
  path: string;
  viewBoxSize: number;
}>;

const FORMAT_TOP_LEFT_COORDS: ReadonlyArray<readonly [number, number]> = [
  [8, 0],
  [8, 1],
  [8, 2],
  [8, 3],
  [8, 4],
  [8, 5],
  [8, 7],
  [8, 8],
  [7, 8],
  [5, 8],
  [4, 8],
  [3, 8],
  [2, 8],
  [1, 8],
  [0, 8],
];

/** Encodes a UTF-8 string (up to 106 bytes) into an ISO/IEC 18004 Version 1-5 ECC Level L QR matrix. */
export function encodeWorkspaceQrMatrix(text: string): WorkspaceQrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = QR_VERSIONS_L.find((v) => bytes.length <= v.dataCodewords - 2);
  if (!spec) {
    throw new Error(
      `QR payload too long (${bytes.length} bytes; max 106 bytes for Version 5-L).`
    );
  }

  const data = buildDataCodewords(bytes, spec);
  const ecc = rsComputeEcc(data, spec.ecCodewords);
  const stream = new Uint8Array(data.length + ecc.length);
  stream.set(data, 0);
  stream.set(ecc, data.length);

  const { size } = spec;
  const base = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);
  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    base[r * size + c] = dark ? 1 : 0;
    reserved[r * size + c] = 1;
  };

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder =
          inOuter && (dr === 0 || dr === 6 || dc === 0 || dc === 6);
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(top + dr, left + dc, onBorder || inCore);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  for (const r of spec.alignment) {
    for (const c of spec.alignment) {
      if (reserved[r * size + c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(r + dr, c + dc, dist !== 1);
        }
      }
    }
  }

  setFn(size - 8, 8, true);
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8 * size + i] = 1;
      reserved[i * size + 8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8 * size + (size - 1 - i)] = 1;
    reserved[(size - 1 - i) * size + 8] = 1;
  }

  let bitIndex = 0;
  const totalBits = stream.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const col = right - dx;
        if (reserved[row * size + col]) continue;
        let bit = 0;
        if (bitIndex < totalBits) {
          bit = (stream[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
          bitIndex += 1;
        }
        base[row * size + col] = bit;
      }
    }
    upward = !upward;
  }

  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestModules = new Uint8Array(size * size);

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Uint8Array(base);
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!reserved[r * size + c] && maskBit(mask, r, c)) {
          candidate[r * size + c] ^= 1;
        }
      }
    }
    const format = computeWorkspaceQrFormatBits(mask);
    const fmtBit = (i: number) => (format >> i) & 1;

    for (let i = 0; i < 15; i += 1) {
      const bit = fmtBit(14 - i);
      const [r1, c1] = FORMAT_TOP_LEFT_COORDS[i];
      candidate[r1 * size + c1] = bit;
      if (i < 7) {
        candidate[(size - 1 - i) * size + 8] = bit;
      } else {
        candidate[8 * size + (size - 15 + i)] = bit;
      }
    }

    const penalty = evaluatePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestModules = candidate;
    }
  }

  return { modules: bestModules, size, version: spec.version };
}

/** Converts a `WorkspaceQrMatrix` into a single SVG `<path>` string and quiet-zone-padded `viewBoxSize`. */
export function buildWorkspaceQrSvgPath(
  matrix: WorkspaceQrMatrix,
  quietZone = 4
): WorkspaceQrSvgPath {
  if (!Number.isInteger(quietZone) || quietZone < 0) {
    throw new Error('QR quietZone must be a non-negative integer.');
  }

  const parts: string[] = [];
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r * matrix.size + c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }

  return {
    path: parts.join(''),
    viewBoxSize: matrix.size + quietZone * 2,
  };
}

/** Encodes `text` directly into a crisp QR SVG path and `viewBoxSize`. */
export function encodeWorkspaceQrSvgPath(
  text: string,
  quietZone = 4
): WorkspaceQrSvgPath {
  return buildWorkspaceQrSvgPath(encodeWorkspaceQrMatrix(text), quietZone);
}
