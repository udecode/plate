export const FG_PALETTE = 0xff_ff;
export const MAX_U16 = 0xff_ff;

export class BinaryWriter {
  private buf: Uint8Array<ArrayBuffer>;
  private view: DataView;
  len = 0;

  constructor(initial = 4096) {
    this.buf = new Uint8Array(new ArrayBuffer(initial));
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + extra) next *= 2;
    const grown = new Uint8Array(new ArrayBuffer(next));
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number) {
    this.ensure(1);
    this.view.setUint8(this.len, v & 0xff);
    this.len += 1;
  }

  u16(...vals: number[]) {
    this.ensure(vals.length * 2);
    for (const v of vals) {
      this.view.setUint16(this.len, v & MAX_U16, false);
      this.len += 2;
    }
  }

  i16(...vals: number[]) {
    this.ensure(vals.length * 2);
    for (const v of vals) {
      this.view.setInt16(this.len, v, false);
      this.len += 2;
    }
  }

  u32(...vals: number[]) {
    this.ensure(vals.length * 4);
    for (const v of vals) {
      this.view.setUint32(this.len, v >>> 0, false);
      this.len += 4;
    }
  }

  bytes(arr: Uint8Array) {
    this.ensure(arr.length);
    this.buf.set(arr, this.len);
    this.len += arr.length;
  }

  tag(str: string) {
    for (let i = 0; i < 4; i++) this.u8(str.charCodeAt(i));
  }

  pad4() {
    while (this.len % 4 !== 0) this.u8(0);
  }

  toUint8Array(): Uint8Array<ArrayBuffer> {
    return this.buf.slice(0, this.len);
  }
}

export const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function calcTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const view = viewOf(bytes);
  const full = Math.floor(bytes.byteLength / 4) * 4;
  for (let i = 0; i < full; i += 4) {
    sum = (sum + view.getUint32(i, false)) >>> 0;
  }
  if (full < bytes.byteLength) {
    let tail = 0;
    for (let i = full; i < bytes.byteLength; i++) {
      tail |= bytes[i] << ((3 - (i - full)) * 8);
    }
    sum = (sum + (tail >>> 0)) >>> 0;
  }
  return sum >>> 0;
}
