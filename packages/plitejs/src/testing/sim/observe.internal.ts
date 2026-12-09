/**
 * Total, non-throwing canonical observation encoder, structural diff locator,
 * and decoded/key/UTF-8/concatenated-text-leaf canary scanner for
 * `existenceNonInterferenceOracle` and `checkExistenceNonInterference`.
 */

export type ObserveNode =
  | Readonly<{
      entries: ReadonlyArray<readonly [ObserveNode, ObserveNode]>;
      t: 'map';
    }>
  | Readonly<{
      entries: ReadonlyArray<readonly [string, ObserveNode]>;
      t: 'obj';
    }>
  | Readonly<{ flags: string; source: string; t: 'regexp' }>
  | Readonly<{ hex: string; t: 'bytes'; utf8: string }>
  | Readonly<{ items: readonly ObserveNode[]; t: 'arr' }>
  | Readonly<{ items: readonly ObserveNode[]; t: 'set' }>
  | Readonly<{ message: string; name: string; t: 'getter-error' }>
  | Readonly<{ code?: string; message: string; name: string; t: 'err' }>
  | Readonly<{ name: string; t: 'fn' }>
  | Readonly<{ ref: number; t: 'cycle' }>
  | Readonly<{ t: 'bigint'; v: string }>
  | Readonly<{ t: 'bool'; v: boolean }>
  | Readonly<{ t: 'date'; v: string }>
  | Readonly<{ t: 'hole' }>
  | Readonly<{ t: 'null' }>
  | Readonly<{ t: 'num'; v: string }>
  | Readonly<{ t: 'str'; v: string }>
  | Readonly<{ t: 'sym'; v: string }>
  | Readonly<{ t: 'undef' }>;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

const bytesToHex = (bytes: Uint8Array): string => {
  let out = '';

  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }

  return out;
};

const serializeObserveNode = (node: ObserveNode): string => {
  switch (node.t) {
    case 'null': {
      return 'null';
    }
    case 'undef': {
      return 'undef';
    }
    case 'hole': {
      return 'hole';
    }
    case 'bool': {
      return node.v ? 'true' : 'false';
    }
    case 'num': {
      return `num:${node.v}`;
    }
    case 'bigint': {
      return `bigint:${node.v}`;
    }
    case 'str': {
      return `str:${JSON.stringify(node.v)}`;
    }
    case 'sym': {
      return `sym:${JSON.stringify(node.v)}`;
    }
    case 'date': {
      return `date:${node.v}`;
    }
    case 'regexp': {
      return `re:${JSON.stringify(node.source)}/${node.flags}`;
    }
    case 'bytes': {
      return `bytes:${node.hex}`;
    }
    case 'err': {
      return `err:${JSON.stringify(node.name)}:${JSON.stringify(node.code ?? '')}:${JSON.stringify(node.message)}`;
    }
    case 'getter-error': {
      return `geterr:${JSON.stringify(node.name)}:${JSON.stringify(node.message)}`;
    }
    case 'fn': {
      return `fn:${JSON.stringify(node.name)}`;
    }
    case 'cycle': {
      return `cycle:${node.ref}`;
    }
    case 'arr': {
      return `[${node.items.map(serializeObserveNode).join(',')}]`;
    }
    case 'set': {
      return `set:[${node.items.map(serializeObserveNode).join(',')}]`;
    }
    case 'map': {
      return `map:[${node.entries
        .map(
          ([k, v]) => `${serializeObserveNode(k)}=>${serializeObserveNode(v)}`
        )
        .join(',')}]`;
    }
    case 'obj': {
      return `{${node.entries
        .map(([k, v]) => `${JSON.stringify(k)}:${serializeObserveNode(v)}`)
        .join(',')}}`;
    }
    default: {
      return '';
    }
  }
};

export const canonicalObserveEncode = (value: unknown): ObserveNode => {
  const seen = new Map<object, number>();
  let nextRefId = 1;

  const encode = (current: unknown): ObserveNode => {
    if (current === null) return { t: 'null' };
    if (current === undefined) return { t: 'undef' };

    const kind = typeof current;

    if (kind === 'boolean') return { t: 'bool', v: current as boolean };
    if (kind === 'number') {
      const n = current as number;

      return { t: 'num', v: Object.is(n, -0) ? '-0' : String(n) };
    }
    if (kind === 'bigint') {
      return { t: 'bigint', v: (current as bigint).toString() };
    }
    if (kind === 'string') return { t: 'str', v: current as string };
    if (kind === 'symbol') {
      return { t: 'sym', v: (current as symbol).toString() };
    }
    if (kind === 'function') {
      return { name: (current as { name?: string }).name ?? '', t: 'fn' };
    }

    const obj = current;
    const existingRef = seen.get(obj);

    if (existingRef !== undefined) {
      return { ref: existingRef, t: 'cycle' };
    }

    const refId = nextRefId;

    nextRefId += 1;
    seen.set(obj, refId);

    try {
      if (obj instanceof Date) {
        const ms = obj.getTime();

        return {
          t: 'date',
          v: Number.isNaN(ms) ? 'Invalid Date' : obj.toISOString(),
        };
      }
      if (obj instanceof RegExp) {
        return { flags: obj.flags, source: obj.source, t: 'regexp' };
      }
      if (obj instanceof Error) {
        const errWithCode = obj as Error & { code?: unknown };
        const code =
          typeof errWithCode.code === 'string' ||
          typeof errWithCode.code === 'number'
            ? String(errWithCode.code)
            : undefined;

        return {
          ...(code === undefined ? {} : { code }),
          message: String(obj.message ?? ''),
          name: String(obj.name ?? 'Error'),
          t: 'err',
        };
      }
      if (obj instanceof ArrayBuffer) {
        const view = new Uint8Array(obj);

        return {
          hex: bytesToHex(view),
          t: 'bytes',
          utf8: utf8Decoder.decode(view),
        };
      }
      if (ArrayBuffer.isView(obj)) {
        const view = new Uint8Array(obj.buffer, obj.byteOffset, obj.byteLength);

        return {
          hex: bytesToHex(view),
          t: 'bytes',
          utf8: utf8Decoder.decode(view),
        };
      }
      if (Array.isArray(obj)) {
        const items: ObserveNode[] = [];

        for (let i = 0; i < obj.length; i += 1) {
          if (i in obj) {
            items.push(encode(obj[i]));
          } else {
            items.push({ t: 'hole' });
          }
        }

        return { items, t: 'arr' };
      }
      if (obj instanceof Set) {
        const encoded = [...obj].map((item) => {
          const node = encode(item);

          return { key: serializeObserveNode(node), node };
        });

        encoded.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

        return { items: encoded.map((e) => e.node), t: 'set' };
      }
      if (obj instanceof Map) {
        const encoded = [...obj.entries()].map(([k, v]) => {
          const kNode = encode(k);
          const vNode = encode(v);

          return {
            key: `${serializeObserveNode(kNode)}=>${serializeObserveNode(vNode)}`,
            pair: [kNode, vNode] as readonly [ObserveNode, ObserveNode],
          };
        });

        encoded.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

        return { entries: encoded.map((e) => e.pair), t: 'map' };
      }

      const keys = Object.keys(obj).sort();
      const entries: Array<readonly [string, ObserveNode]> = [];

      for (const key of keys) {
        try {
          const propVal = (obj as Record<string, unknown>)[key];

          entries.push([key, encode(propVal)]);
        } catch (error) {
          entries.push([
            key,
            {
              message: error instanceof Error ? error.message : String(error),
              name: error instanceof Error ? error.name : 'Error',
              t: 'getter-error',
            },
          ]);
        }
      }

      return { entries, t: 'obj' };
    } catch (error) {
      return {
        message: error instanceof Error ? error.message : String(error),
        name: error instanceof Error ? error.name : 'Error',
        t: 'getter-error',
      };
    } finally {
      seen.delete(obj);
    }
  };

  return encode(value);
};

/**
 * Find the exact first diverging structural path between two encoded observations,
 * or `null` when both observations are canonically identical.
 */
export const findFirstObserveDiff = (
  left: ObserveNode,
  right: ObserveNode,
  path = '$'
): string | null => {
  if (left.t !== right.t) return path;

  switch (left.t) {
    case 'null':
    case 'undef':
    case 'hole': {
      return null;
    }
    case 'bool': {
      return left.v === (right as typeof left).v ? null : path;
    }
    case 'num':
    case 'bigint':
    case 'str':
    case 'sym':
    case 'date': {
      return left.v === (right as typeof left).v ? null : path;
    }
    case 'fn': {
      return left.name === (right as typeof left).name ? null : path;
    }
    case 'cycle': {
      return left.ref === (right as typeof left).ref ? null : path;
    }
    case 'regexp': {
      const r = right as typeof left;

      return left.source === r.source && left.flags === r.flags ? null : path;
    }
    case 'bytes': {
      return left.hex === (right as typeof left).hex ? null : path;
    }
    case 'err': {
      const r = right as typeof left;

      if (left.name !== r.name) return `${path}.name`;
      if (left.code !== r.code) return `${path}.code`;
      if (left.message !== r.message) return `${path}.message`;

      return null;
    }
    case 'getter-error': {
      const r = right as typeof left;

      return left.name === r.name && left.message === r.message ? null : path;
    }
    case 'arr': {
      const r = right as typeof left;
      const minLen = Math.min(left.items.length, r.items.length);

      for (let i = 0; i < minLen; i += 1) {
        const sub = findFirstObserveDiff(
          left.items[i],
          r.items[i],
          `${path}[${i}]`
        );

        if (sub !== null) return sub;
      }
      if (left.items.length !== r.items.length) return `${path}.length`;

      return null;
    }
    case 'set': {
      const r = right as typeof left;
      const minLen = Math.min(left.items.length, r.items.length);

      for (let i = 0; i < minLen; i += 1) {
        const sub = findFirstObserveDiff(
          left.items[i],
          r.items[i],
          `${path}[${i}]`
        );

        if (sub !== null) return sub;
      }
      if (left.items.length !== r.items.length) return `${path}.size`;

      return null;
    }
    case 'map': {
      const r = right as typeof left;
      const minLen = Math.min(left.entries.length, r.entries.length);

      for (let i = 0; i < minLen; i += 1) {
        const kDiff = findFirstObserveDiff(
          left.entries[i][0],
          r.entries[i][0],
          `${path}.entries[${i}].key`
        );

        if (kDiff !== null) return kDiff;
        const vDiff = findFirstObserveDiff(
          left.entries[i][1],
          r.entries[i][1],
          `${path}.entries[${i}].value`
        );

        if (vDiff !== null) return vDiff;
      }
      if (left.entries.length !== r.entries.length) return `${path}.size`;

      return null;
    }
    case 'obj': {
      const r = right as typeof left;
      const rightMap = new Map(r.entries);
      const leftMap = new Map(left.entries);
      const allKeys = new Set([...leftMap.keys(), ...rightMap.keys()]);

      for (const key of [...allKeys].sort()) {
        const nextPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
          ? `${path}.${key}`
          : `${path}[${JSON.stringify(key)}]`;
        const lv = leftMap.get(key);
        const rv = rightMap.get(key);

        if (lv === undefined || rv === undefined) {
          return nextPath;
        }
        const sub = findFirstObserveDiff(lv, rv, nextPath);

        if (sub !== null) return sub;
      }

      return null;
    }
    default: {
      return null;
    }
  }
};

export type CanaryLeakHit = Readonly<{
  canaryIndex: number;
  canaryLength: number;
  path: string;
}>;

const readTextLeafString = (node: ObserveNode): string | null => {
  if (node.t !== 'obj') return null;
  for (const [k, v] of node.entries) {
    if (k === 'text' && v.t === 'str') {
      return v.v;
    }
  }

  return null;
};

/**
 * Scan decoded strings, object keys, error messages, UTF-8 byte payloads, and
 * concatenated sibling text leaves for any non-empty canary substring.
 * Returns only `(canaryIndex, canaryLength, path)` — never echoes secret canary text.
 */
export const findObserveCanaryLeak = (
  root: ObserveNode,
  canaries: readonly string[]
): CanaryLeakHit | null => {
  const nonEmpty: Array<Readonly<{ index: number; token: string }>> = [];

  for (let i = 0; i < canaries.length; i += 1) {
    const token = canaries[i];

    if (typeof token === 'string' && token.length > 0) {
      nonEmpty.push({ index: i, token });
    }
  }
  if (nonEmpty.length === 0) return null;

  const checkText = (text: string, path: string): CanaryLeakHit | null => {
    for (const item of nonEmpty) {
      if (text.includes(item.token)) {
        return Object.freeze({
          canaryIndex: item.index,
          canaryLength: item.token.length,
          path,
        });
      }
    }

    return null;
  };

  const visit = (node: ObserveNode, path: string): CanaryLeakHit | null => {
    switch (node.t) {
      case 'str': {
        return checkText(node.v, path);
      }
      case 'sym': {
        return checkText(node.v, path);
      }
      case 'regexp': {
        return checkText(node.source, path);
      }
      case 'bytes': {
        return checkText(node.utf8, path) ?? checkText(node.hex, path);
      }
      case 'err': {
        return (
          checkText(node.name, `${path}.name`) ??
          (node.code ? checkText(node.code, `${path}.code`) : null) ??
          checkText(node.message, `${path}.message`)
        );
      }
      case 'getter-error': {
        return checkText(node.message, path);
      }
      case 'arr': {
        let joinedText = '';

        for (let i = 0; i < node.items.length; i += 1) {
          const item = node.items[i];
          const hit = visit(item, `${path}[${i}]`);

          if (hit !== null) return hit;
          const leafText = readTextLeafString(item);

          if (leafText !== null) {
            joinedText += leafText;
          } else if (joinedText.length > 0) {
            const joinedHit = checkText(joinedText, `${path}[text-run]`);

            if (joinedHit !== null) return joinedHit;
            joinedText = '';
          }
        }
        if (joinedText.length > 0) {
          const joinedHit = checkText(joinedText, `${path}[text-run]`);

          if (joinedHit !== null) return joinedHit;
        }

        return null;
      }
      case 'set': {
        for (let i = 0; i < node.items.length; i += 1) {
          const hit = visit(node.items[i], `${path}[${i}]`);

          if (hit !== null) return hit;
        }

        return null;
      }
      case 'map': {
        for (let i = 0; i < node.entries.length; i += 1) {
          const kHit = visit(node.entries[i][0], `${path}.entries[${i}].key`);

          if (kHit !== null) return kHit;
          const vHit = visit(node.entries[i][1], `${path}.entries[${i}].value`);

          if (vHit !== null) return vHit;
        }

        return null;
      }
      case 'obj': {
        for (const [key, val] of node.entries) {
          const nextPath = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
            ? `${path}.${key}`
            : `${path}[${JSON.stringify(key)}]`;
          const keyHit = checkText(key, `${nextPath}#key`);

          if (keyHit !== null) return keyHit;
          const valHit = visit(val, nextPath);

          if (valHit !== null) return valHit;
        }

        return null;
      }
      default: {
        return null;
      }
    }
  };

  return visit(root, '$');
};
