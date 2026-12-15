import {
  assertSafeValueGraph,
  cloneValue,
  type Descendant,
  isSafeObjectKey,
  type Path,
  type Step,
} from '../core';

export interface WireEnvelopeV4 {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly clientBaseRevision?: number;
  readonly clientSeq: number;
  readonly encryptedPayload?: string;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly originalSteps?: readonly Step[];
  readonly revision?: number;
  readonly steps: readonly Step[];
  readonly timestamp: number;
  readonly version: 4;
}

export interface E2EECipher {
  readonly decrypt: (ciphertext: string, aad: string) => string;
  readonly encrypt: (plaintext: string, aad: string) => string;
}

export interface AsyncE2EECipher {
  readonly decrypt: (ciphertext: string, aad: string) => Promise<string>;
  readonly encrypt: (plaintext: string, aad: string) => Promise<string>;
}

const MAX_WIRE_PATH_DEPTH = 64;
const MAX_WIRE_NODE_DEPTH = 64;
const MAX_WIRE_PROP_DEPTH = 16;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function assertValidWirePath(
  path: unknown,
  label: string,
  allowEmpty: boolean
): void {
  if (!Array.isArray(path)) {
    throw new Error(`Invalid wire ${label}: expected path array`);
  }
  if (!allowEmpty && path.length === 0) {
    throw new Error(`Invalid wire ${label}: path cannot be empty`);
  }
  if (path.length > MAX_WIRE_PATH_DEPTH) {
    throw new Error(
      `Invalid wire ${label}: path depth exceeds ${MAX_WIRE_PATH_DEPTH}`
    );
  }
  for (let i = 0; i < path.length; i += 1) {
    const seg = path[i];
    if (typeof seg !== 'number' || !Number.isSafeInteger(seg) || seg < 0) {
      throw new Error(
        `Invalid wire ${label}: path segment at ${i} must be a non-negative integer`
      );
    }
  }
}

function assertValidWireRoot(root: unknown, label: string): void {
  if (root === undefined) return;
  if (
    typeof root !== 'string' ||
    root.length === 0 ||
    root === 'main' ||
    !isSafeObjectKey(root)
  ) {
    throw new Error(`Invalid wire ${label}: unsafe, empty, or reserved root`);
  }
}

function assertValidWireProps(
  props: unknown,
  label: string,
  options: { readonly allowType: boolean }
): void {
  if (!isPlainRecord(props)) {
    throw new Error(`Invalid wire ${label}: expected plain object`);
  }
  for (const [k, v] of Object.entries(props)) {
    if (!isSafeObjectKey(k)) {
      throw new Error(`Forbidden unsafe key "${k}" in wire ${label}`);
    }
    if (k === 'children' || k === 'text') {
      throw new Error(`Forbidden structural key "${k}" in wire ${label}`);
    }
    if (k === 'type') {
      if (!options.allowType) {
        throw new Error(`Forbidden structural key "type" in wire ${label}`);
      }
      if (v !== undefined && (typeof v !== 'string' || v.length === 0)) {
        throw new Error(
          `Invalid wire ${label}: "type" must be a non-empty string`
        );
      }
    }
    assertSafeValueGraph(v, MAX_WIRE_PROP_DEPTH - 1, `wire ${label}.${k}`);
  }
}

function assertValidWireNode(
  node: unknown,
  depth: number,
  label: string
): void {
  if (depth > MAX_WIRE_NODE_DEPTH) {
    throw new Error(
      `Invalid wire ${label}: node tree depth exceeds ${MAX_WIRE_NODE_DEPTH}`
    );
  }
  if (!isPlainRecord(node)) {
    throw new Error(`Invalid wire ${label}: expected plain node object`);
  }
  const hasText = Object.hasOwn(node, 'text');
  const hasChildren = Object.hasOwn(node, 'children');
  if (hasText && hasChildren) {
    throw new Error(
      `Invalid wire ${label}: hybrid text+element node is forbidden`
    );
  }
  if (!hasText && !hasChildren) {
    throw new Error(
      `Invalid wire ${label}: node must have either "text" or "children"`
    );
  }
  for (const [k, v] of Object.entries(node)) {
    if (!isSafeObjectKey(k)) {
      throw new Error(`Forbidden unsafe key "${k}" in wire ${label}`);
    }
    if (k === 'text') {
      if (typeof v !== 'string') {
        throw new Error(
          `Invalid wire ${label}: text leaf "text" must be a string`
        );
      }
    } else if (k === 'children') {
      if (!Array.isArray(v)) {
        throw new Error(
          `Invalid wire ${label}: element "children" must be an array`
        );
      }
      for (let i = 0; i < v.length; i += 1) {
        assertValidWireNode(v[i], depth + 1, `${label}.children[${i}]`);
      }
    } else if (k === 'type') {
      if (hasText) {
        throw new Error(
          `Invalid wire ${label}: text leaf cannot declare "type"`
        );
      }
      if (typeof v !== 'string' || v.length === 0) {
        throw new Error(
          `Invalid wire ${label}: element "type" must be a non-empty string`
        );
      }
    } else {
      assertSafeValueGraph(v, MAX_WIRE_PROP_DEPTH - 1, `wire ${label}.${k}`);
    }
  }
  if (
    hasChildren &&
    (typeof node.type !== 'string' || node.type.length === 0)
  ) {
    throw new Error(
      `Invalid wire ${label}: element node missing non-empty "type"`
    );
  }
}

/** Strictly validates an array of wire steps before server admission or remote apply. */
export function validateWireSteps(steps: unknown): readonly Step[] {
  if (!Array.isArray(steps)) {
    throw new Error('Invalid wire steps: expected array');
  }
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i] as Record<string, unknown> | null;
    if (!step || typeof step !== 'object' || typeof step.kind !== 'string') {
      throw new Error(`Invalid wire step at index ${i}`);
    }
    const { kind } = step;
    switch (kind) {
      case 'setSelection': {
        throw new Error('Forbidden step kind "setSelection" on wire');
      }
      case 'spliceText': {
        assertValidWirePath(step.path, 'spliceText.path', false);
        assertValidWireRoot(step.root, 'spliceText.root');
        if (
          typeof step.offset !== 'number' ||
          !Number.isSafeInteger(step.offset) ||
          step.offset < 0
        ) {
          throw new Error('Invalid wire spliceText.offset');
        }
        if (
          typeof step.insert !== 'string' ||
          typeof step.removed !== 'string'
        ) {
          throw new Error('Invalid wire spliceText insert/removed');
        }
        break;
      }
      case 'setLeafMarks': {
        assertValidWirePath(step.path, 'setLeafMarks.path', false);
        assertValidWireRoot(step.root, 'setLeafMarks.root');
        assertValidWireProps(step.prev, 'setLeafMarks.prev', {
          allowType: false,
        });
        assertValidWireProps(step.next, 'setLeafMarks.next', {
          allowType: false,
        });
        break;
      }
      case 'setProps': {
        assertValidWirePath(step.path, 'setProps.path', false);
        assertValidWireRoot(step.root, 'setProps.root');
        assertValidWireProps(step.prev, 'setProps.prev', { allowType: true });
        assertValidWireProps(step.next, 'setProps.next', { allowType: true });
        const prevRec = step.prev as Record<string, unknown>;
        const nextRec = step.next as Record<string, unknown>;
        if (
          Object.hasOwn(prevRec, 'type') &&
          (typeof nextRec.type !== 'string' || nextRec.type.length === 0)
        ) {
          throw new Error(
            'Invalid wire setProps: cannot delete element "type" without a valid replacement'
          );
        }
        break;
      }
      case 'spliceChildren': {
        assertValidWirePath(step.path, 'spliceChildren.path', true);
        assertValidWireRoot(step.root, 'spliceChildren.root');
        if (
          typeof step.index !== 'number' ||
          !Number.isSafeInteger(step.index) ||
          step.index < 0
        ) {
          throw new Error('Invalid wire spliceChildren.index');
        }
        if (!Array.isArray(step.insert) || !Array.isArray(step.removed)) {
          throw new Error('Invalid wire spliceChildren insert/removed arrays');
        }
        for (let j = 0; j < step.insert.length; j += 1) {
          assertValidWireNode(step.insert[j], 0, `spliceChildren.insert[${j}]`);
        }
        for (let j = 0; j < step.removed.length; j += 1) {
          assertValidWireNode(
            step.removed[j],
            0,
            `spliceChildren.removed[${j}]`
          );
        }
        break;
      }
      case 'moveNode': {
        assertValidWirePath(step.from, 'moveNode.from', false);
        assertValidWirePath(step.to, 'moveNode.to', false);
        assertValidWireRoot(step.fromRoot, 'moveNode.fromRoot');
        assertValidWireRoot(step.toRoot, 'moveNode.toRoot');
        break;
      }
      case 'splitNode': {
        assertValidWirePath(step.path, 'splitNode.path', false);
        assertValidWireRoot(step.root, 'splitNode.root');
        if (
          typeof step.position !== 'number' ||
          !Number.isSafeInteger(step.position) ||
          step.position < 0
        ) {
          throw new Error('Invalid wire splitNode.position');
        }
        assertValidWireProps(step.props, 'splitNode.props', {
          allowType: true,
        });
        break;
      }
      case 'joinNodes': {
        assertValidWirePath(step.path, 'joinNodes.path', false);
        assertValidWireRoot(step.root, 'joinNodes.root');
        if (
          typeof step.position !== 'number' ||
          !Number.isSafeInteger(step.position) ||
          step.position < 0
        ) {
          throw new Error('Invalid wire joinNodes.position');
        }
        assertValidWireProps(step.prevProps, 'joinNodes.prevProps', {
          allowType: true,
        });
        break;
      }
      case 'rootOp': {
        if (
          typeof step.root !== 'string' ||
          step.root.length === 0 ||
          step.root === 'main' ||
          !isSafeObjectKey(step.root)
        ) {
          throw new Error('Invalid wire rootOp.root');
        }
        if (step.op !== 'create' && step.op !== 'delete') {
          throw new Error('Invalid wire rootOp.op');
        }
        if (step.next !== undefined) {
          if (!Array.isArray(step.next)) {
            throw new Error('Invalid wire rootOp.next');
          }
          for (let j = 0; j < step.next.length; j += 1) {
            assertValidWireNode(step.next[j], 0, `rootOp.next[${j}]`);
          }
        }
        if (step.prev !== undefined) {
          if (!Array.isArray(step.prev)) {
            throw new Error('Invalid wire rootOp.prev');
          }
          for (let j = 0; j < step.prev.length; j += 1) {
            assertValidWireNode(step.prev[j], 0, `rootOp.prev[${j}]`);
          }
        }
        break;
      }
      case 'recordOp': {
        if (
          typeof step.collection !== 'string' ||
          step.collection.length === 0 ||
          !isSafeObjectKey(step.collection)
        ) {
          throw new Error('Invalid wire recordOp.collection');
        }
        if (
          typeof step.id !== 'string' ||
          step.id.length === 0 ||
          !isSafeObjectKey(step.id)
        ) {
          throw new Error('Invalid wire recordOp.id');
        }
        assertSafeValueGraph(
          step.prev,
          MAX_WIRE_PROP_DEPTH,
          'wire recordOp.prev'
        );
        assertSafeValueGraph(
          step.next,
          MAX_WIRE_PROP_DEPTH,
          'wire recordOp.next'
        );
        break;
      }
      case 'setMeta': {
        if (!isPlainRecord(step.prev) || !isPlainRecord(step.next)) {
          throw new Error(
            'Invalid wire setMeta: prev/next must be plain objects'
          );
        }
        assertSafeValueGraph(
          step.prev,
          MAX_WIRE_PROP_DEPTH,
          'wire setMeta.prev'
        );
        assertSafeValueGraph(
          step.next,
          MAX_WIRE_PROP_DEPTH,
          'wire setMeta.next'
        );
        break;
      }
      default: {
        throw new Error(`Unsupported wire step kind "${kind}"`);
      }
    }
  }
  return steps as readonly Step[];
}

export function isEncryptedEnvelope(envelope: WireEnvelopeV4): boolean {
  return (
    typeof envelope.encryptedPayload === 'string' &&
    envelope.encryptedPayload.length > 0
  );
}

export function wireAad(
  actorId: string,
  clientSeq: number,
  baseRevision: number
): string {
  return `v4:${actorId}:${clientSeq}:${baseRevision}`;
}

export function packWireV4(params: {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly cipher?: E2EECipher;
  readonly clientSeq: number;
  readonly steps: readonly Step[];
  readonly timestamp?: number;
}): WireEnvelopeV4 {
  const {
    actorId,
    baseRevision,
    cipher,
    clientSeq,
    steps,
    timestamp = Date.now(),
  } = params;
  const filtered = steps.filter((s) => s.kind !== 'setSelection');
  validateWireSteps(filtered);
  if (cipher) {
    const aad = wireAad(actorId, clientSeq, baseRevision);
    const encryptedPayload = cipher.encrypt(JSON.stringify(filtered), aad);
    if (typeof encryptedPayload !== 'string' || encryptedPayload.length === 0) {
      throw new Error('E2EE cipher returned empty encryptedPayload');
    }
    return {
      actorId,
      baseRevision,
      clientSeq,
      encryptedPayload,
      steps: [],
      timestamp,
      version: 4,
    };
  }
  return {
    actorId,
    baseRevision,
    clientSeq,
    steps: cloneValue(filtered),
    timestamp,
    version: 4,
  };
}

export function unpackWireV4(
  envelope: WireEnvelopeV4,
  cipher?: E2EECipher
): readonly Step[] {
  if (
    Object.hasOwn(envelope, 'encryptedPayload') &&
    envelope.encryptedPayload !== undefined
  ) {
    if (
      typeof envelope.encryptedPayload !== 'string' ||
      envelope.encryptedPayload.length === 0
    ) {
      throw new Error(
        'Invalid wire encryptedPayload: expected non-empty string'
      );
    }
    if (!cipher) {
      throw new Error(
        'Encrypted wire envelope requires an E2EECipher to unpack'
      );
    }
    const aad = wireAad(
      envelope.actorId,
      envelope.clientSeq,
      envelope.clientBaseRevision ?? envelope.baseRevision
    );
    const decrypted = cipher.decrypt(envelope.encryptedPayload, aad);
    const parsed: unknown = JSON.parse(decrypted);
    return cloneValue(validateWireSteps(parsed));
  }
  return cloneValue(validateWireSteps(envelope.steps));
}

export async function packWireV4Async(params: {
  readonly actorId: string;
  readonly baseRevision: number;
  readonly cipher: AsyncE2EECipher;
  readonly clientSeq: number;
  readonly steps: readonly Step[];
  readonly timestamp?: number;
}): Promise<WireEnvelopeV4> {
  const {
    actorId,
    baseRevision,
    cipher,
    clientSeq,
    steps,
    timestamp = Date.now(),
  } = params;
  const filtered = steps.filter((s) => s.kind !== 'setSelection');
  validateWireSteps(filtered);
  const aad = wireAad(actorId, clientSeq, baseRevision);
  const encryptedPayload = await cipher.encrypt(JSON.stringify(filtered), aad);
  if (typeof encryptedPayload !== 'string' || encryptedPayload.length === 0) {
    throw new Error('Async E2EE cipher returned empty encryptedPayload');
  }
  return {
    actorId,
    baseRevision,
    clientSeq,
    encryptedPayload,
    steps: [],
    timestamp,
    version: 4,
  };
}

export async function unpackWireV4Async(
  envelope: WireEnvelopeV4,
  cipher: AsyncE2EECipher
): Promise<readonly Step[]> {
  if (
    Object.hasOwn(envelope, 'encryptedPayload') &&
    envelope.encryptedPayload !== undefined
  ) {
    if (
      typeof envelope.encryptedPayload !== 'string' ||
      envelope.encryptedPayload.length === 0
    ) {
      throw new Error(
        'Invalid wire encryptedPayload: expected non-empty string'
      );
    }
    const aad = wireAad(
      envelope.actorId,
      envelope.clientSeq,
      envelope.clientBaseRevision ?? envelope.baseRevision
    );
    const decrypted = await cipher.decrypt(envelope.encryptedPayload, aad);
    const parsed: unknown = JSON.parse(decrypted);
    return cloneValue(validateWireSteps(parsed));
  }
  return cloneValue(validateWireSteps(envelope.steps));
}

export function serializeWireEnvelope(envelope: WireEnvelopeV4): string {
  return JSON.stringify(envelope);
}

export function deserializeWireEnvelope(raw: string): WireEnvelopeV4 {
  const parsed = JSON.parse(raw) as WireEnvelopeV4;
  if (!parsed || typeof parsed !== 'object' || parsed.version !== 4) {
    throw new Error('Invalid WireEnvelopeV4 payload');
  }
  return parsed;
}

export type { Descendant, Path };
