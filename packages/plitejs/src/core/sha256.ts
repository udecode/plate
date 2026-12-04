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

/** Streaming pure-TS FIPS 180-4 SHA-256 hasher using constant O(1) memory. */
export type Sha256Hasher = Readonly<{
  /** Total bytes fed into this hasher so far. */
  readonly byteLength: number;
  /** Compute the 32-byte SHA-256 digest without mutating internal state. */
  digest: () => Uint8Array;
  /** Compute the lowercase 64-char hex SHA-256 digest without mutating internal state. */
  digestHex: () => string;
  /** Feed bytes or a UTF-8 string into the running hash. */
  update: (input: Uint8Array | string) => Sha256Hasher;
}>;

const compressBlock = (
  state: Uint32Array,
  w: Uint32Array,
  block: Uint8Array,
  offset: number
): void => {
  for (let i = 0; i < 16; i += 1) {
    const p = offset + i * 4;

    w[i] =
      ((block[p] << 24) |
        (block[p + 1] << 16) |
        (block[p + 2] << 8) |
        block[p + 3]) >>>
      0;
  }

  for (let i = 16; i < 64; i += 1) {
    const s0 =
      ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
      ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
      (w[i - 15] >>> 3);
    const s1 =
      ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
      ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
      (w[i - 2] >>> 10);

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
};

/**
 * Encodes a 64-bit bit-length from `(highBytes, lowBytes)` into big-endian
 * `(bitHigh, bitLow)` without 32-bit shift truncation across 512 MiB / 4 GiB.
 */
export const sha256BitLengthWords = (
  highBytes: number,
  lowBytes: number
): readonly [number, number] => {
  const lowBits = (lowBytes << 3) >>> 0;
  const highBits = (((highBytes << 3) >>> 0) | (lowBytes >>> 29)) >>> 0;

  return [highBits, lowBits];
};

const bytesToHex = (bytes: Uint8Array): string => {
  let out = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }

  return out;
};

/** Creates a constant-RAM incremental FIPS 180-4 SHA-256 hasher. */
export const createSha256Hasher = (): Sha256Hasher => {
  const state = new Uint32Array([
    0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
    0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
  ]);
  const w = new Uint32Array(64);
  const buffer = new Uint8Array(64);
  let bufferLen = 0;
  let lowBytes = 0;
  let highBytes = 0;

  const update = (input: Uint8Array | string): Sha256Hasher => {
    const data = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
    const len = data.byteLength;

    if (len === 0) return hasher;

    const nextLow = lowBytes + len;

    if (nextLow >= 0x1_00_00_00_00) {
      const carry = Math.floor(nextLow / 0x1_00_00_00_00);

      highBytes = (highBytes + carry) >>> 0;
      lowBytes = nextLow - carry * 0x1_00_00_00_00;
    } else {
      lowBytes = nextLow;
    }

    let offset = 0;

    if (bufferLen > 0) {
      const take = Math.min(64 - bufferLen, len);

      buffer.set(data.subarray(0, take), bufferLen);
      bufferLen += take;
      offset += take;

      if (bufferLen === 64) {
        compressBlock(state, w, buffer, 0);
        bufferLen = 0;
      }
    }

    while (offset + 64 <= len) {
      compressBlock(state, w, data, offset);
      offset += 64;
    }

    if (offset < len) {
      const rem = len - offset;

      buffer.set(data.subarray(offset), 0);
      bufferLen = rem;
    }

    return hasher;
  };

  const digest = (): Uint8Array => {
    const finalState = new Uint32Array(state);
    const padLen = bufferLen < 56 ? 64 : 128;
    const padded = new Uint8Array(padLen);

    if (bufferLen > 0) {
      padded.set(buffer.subarray(0, bufferLen), 0);
    }
    padded[bufferLen] = 0x80;

    const [bitHigh, bitLow] = sha256BitLengthWords(highBytes, lowBytes);
    const dv = new DataView(padded.buffer);

    dv.setUint32(padLen - 8, bitHigh, false);
    dv.setUint32(padLen - 4, bitLow, false);

    compressBlock(finalState, w, padded, 0);
    if (padLen === 128) {
      compressBlock(finalState, w, padded, 64);
    }

    const out = new Uint8Array(32);
    const outDv = new DataView(out.buffer);

    for (let i = 0; i < 8; i += 1) {
      outDv.setUint32(i * 4, finalState[i], false);
    }

    return out;
  };

  const digestHex = (): string => bytesToHex(digest());

  const hasher: Sha256Hasher = Object.freeze({
    get byteLength() {
      return highBytes * 0x1_00_00_00_00 + lowBytes;
    },
    digest,
    digestHex,
    update,
  });

  return hasher;
};

/** Pure-TS FIPS 180-4 SHA-256 returning a 32-byte digest. */
export const sha256Sync = (input: Uint8Array | string): Uint8Array =>
  createSha256Hasher().update(input).digest();

/** Pure-TS FIPS 180-4 SHA-256 returning a lowercase 64-char hex digest. */
export const sha256HexSync = (input: Uint8Array | string): string =>
  createSha256Hasher().update(input).digestHex();
