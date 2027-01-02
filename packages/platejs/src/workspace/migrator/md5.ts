import { bytesToHex } from '../../internal/engine-kit';
import { UTF8_ENCODER } from './policy';

/** How far each step turns its sum, for each of the four rounds. */
const SHIFTS = [
  [7, 12, 17, 22],
  [5, 9, 14, 20],
  [4, 11, 16, 23],
  [6, 10, 15, 21],
];
type Mix = (b: number, c: number, d: number) => number;
/** How each round mixes the state, and which word of the block its steps take. */
const ROUNDS: ReadonlyArray<readonly [Mix, by: number, from: number]> = [
  [(b, c, d) => (b & c) | (~b & d), 1, 0],
  [(b, c, d) => (d & b) | (~d & c), 5, 1],
  [(b, c, d) => b ^ c ^ d, 3, 5],
  [(b, c, d) => c ^ (b | ~d), 7, 0],
];
const SINES =
  /*#__PURE__*/
  Uint32Array.from({ length: 64 }, (_, i) =>
    Math.floor(Math.abs(Math.sin(i + 1)) * 0x1_00_00_00_00)
  );

/** Computes the hexadecimal MD5 identifier used to match ENEX resources. */
export function md5HexSync(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  const size = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(size);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(size - 8, BigInt(bytes.length) * 8n, true);

  const state = Uint32Array.of(
    0x67_45_23_01,
    0xef_cd_ab_89,
    0x98_ba_dc_fe,
    0x10_32_54_76
  );
  for (let offset = 0; offset < size; offset += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i += 1) {
      const round = Math.floor(i / 16);
      const [mix, by, from] = ROUNDS[round];
      const at = offset + ((by * i + from) % 16) * 4;
      const sum = a + mix(b, c, d) + SINES[i] + view.getUint32(at, true);
      const shift = SHIFTS[round][i % 4];
      const turned = (sum << shift) | ((sum >>> 0) >>> (32 - shift));
      a = d;
      d = c;
      c = b;
      b = (b + turned) | 0;
    }
    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
  }
  const out = new DataView(new ArrayBuffer(16));
  state.forEach((word, i) => out.setUint32(i * 4, word, true));
  return bytesToHex(new Uint8Array(out.buffer));
}
