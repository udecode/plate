export type Plist =
  | boolean
  | Buffer
  | number
  | string
  | Plist[]
  | { [key: string]: Plist };

const header = Buffer.from('bplist00');
const offsetSize = 4;
const refSize = 2;

const sized = (kind: number, count: number) => {
  if (count < 15) return Buffer.from([(kind << 4) | count]);

  const length = Buffer.alloc(9);

  length[0] = 0x13;
  length.writeBigInt64BE(BigInt(count), 1);

  return Buffer.concat([Buffer.from([(kind << 4) | 15]), length]);
};

const ref = (index: number) => {
  const bytes = Buffer.alloc(refSize);

  bytes.writeUIntBE(index, 0, refSize);

  return bytes;
};

const encodeObject = (value: Plist, add: (value: Plist) => number) => {
  if (typeof value === 'boolean') return Buffer.from([value ? 0x09 : 0x08]);
  if (typeof value === 'number') {
    const bytes = Buffer.alloc(9);

    bytes[0] = 0x13;
    bytes.writeBigInt64BE(BigInt(value), 1);

    return bytes;
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([sized(4, value.length), value]);
  }
  if (typeof value === 'string') {
    if (Buffer.byteLength(value) === value.length) {
      return Buffer.concat([
        sized(5, value.length),
        Buffer.from(value, 'ascii'),
      ]);
    }

    const utf16 = Buffer.from(value, 'utf16le').swap16();

    return Buffer.concat([sized(6, utf16.length / 2), utf16]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([
      sized(10, value.length),
      ...value.map((item) => ref(add(item))),
    ]);
  }

  const keys = Object.keys(value);
  const keyRefs = keys.map((key) => ref(add(key)));
  const valueRefs = keys.map((key) => ref(add(value[key])));

  return Buffer.concat([sized(13, keys.length), ...keyRefs, ...valueRefs]);
};

export const encodePlist = (root: Plist) => {
  const objects: Buffer[] = [];
  const add = (value: Plist): number => {
    const index = objects.length;

    objects.push(Buffer.alloc(0));
    objects[index] = encodeObject(value, add);

    return index;
  };

  add(root);

  const offsets: number[] = [];
  let offset = header.length;

  for (const object of objects) {
    offsets.push(offset);
    offset += object.length;
  }

  const table = Buffer.alloc(offsets.length * offsetSize);

  offsets.forEach((at, index) =>
    table.writeUIntBE(at, index * offsetSize, offsetSize)
  );

  const trailer = Buffer.alloc(32);

  trailer[6] = offsetSize;
  trailer[7] = refSize;
  trailer.writeBigUInt64BE(BigInt(objects.length), 8);
  trailer.writeBigUInt64BE(BigInt(offset), 24);

  return Buffer.concat([header, ...objects, table, trailer]);
};

export const decodePlist = (buffer: Buffer): Plist => {
  const trailer = buffer.subarray(buffer.length - 32);
  const offsetBytes = trailer[6];
  const refBytes = trailer[7];
  const count = Number(trailer.readBigUInt64BE(8));
  const tableOffset = Number(trailer.readBigUInt64BE(24));
  const uint = (at: number, size: number) => buffer.readUIntBE(at, size);
  const offsets = Array.from({ length: count }, (_, index) =>
    uint(tableOffset + index * offsetBytes, offsetBytes)
  );
  const parse = (index: number): Plist => {
    let at = offsets[index];
    const marker = buffer[at];
    const kind = marker >> 4;
    let length = marker & 15;

    at += 1;
    if (kind === 0) return marker === 0x09;
    if (kind === 1) {
      const size = 1 << length;

      return size === 8 ? Number(buffer.readBigInt64BE(at)) : uint(at, size);
    }
    if (kind === 2) {
      return length === 3 ? buffer.readDoubleBE(at) : buffer.readFloatBE(at);
    }
    if (length === 15) {
      const size = 1 << (buffer[at] & 15);

      length = uint(at + 1, size);
      at += 1 + size;
    }
    if (kind === 4) return buffer.subarray(at, at + length);
    if (kind === 5) return buffer.toString('ascii', at, at + length);
    if (kind === 6) {
      return Buffer.from(buffer.subarray(at, at + length * 2))
        .swap16()
        .toString('utf16le');
    }
    if (kind === 10) {
      return Array.from({ length }, (_, item) =>
        parse(uint(at + item * refBytes, refBytes))
      );
    }
    if (kind === 13) {
      const entries: Record<string, Plist> = {};

      for (let item = 0; item < length; item += 1) {
        entries[parse(uint(at + item * refBytes, refBytes)) as string] = parse(
          uint(at + (length + item) * refBytes, refBytes)
        );
      }

      return entries;
    }
    throw new Error(`Unsupported binary plist marker 0x${marker.toString(16)}`);
  };

  return parse(Number(trailer.readBigUInt64BE(16)));
};
