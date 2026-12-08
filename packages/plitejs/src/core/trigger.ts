import type {
  AnyEditor,
  EditorCommitChanged,
  EditorUpdateAnnotation,
} from '../interfaces/editor';
import type { DocumentChange } from './change/document-change';
import type { JsonEditorValue } from './change/tokens';
import { defineUpdateAnnotation } from './transaction-values';

/** Default maximum cascade hop depth before a pure trigger suppresses itself. */
export const TRIGGER_DEFAULT_MAX_HOP_DEPTH = 8;
/** Hard upper bound on `CommitOrigin.hopDepth` and `TriggerDefinition.maxHopDepth`. */
export const TRIGGER_MAX_HOP_DEPTH = 32;
/** Maximum number of outbox intents a single room commit may emit. */
export const OUTBOX_MAX_INTENTS_PER_COMMIT = 64;
/** Maximum serialized UTF-8 byte size of one outbox intent payload (64 KiB). */
export const OUTBOX_MAX_PAYLOAD_BYTES = 64 * 1024;
/** Default retry attempt budget before an outbox intent is quarantined to dead-letter. */
export const OUTBOX_DEFAULT_MAX_ATTEMPTS = 5;
/** Hard upper bound on `OutboxIntent.maxAttempts`. */
export const OUTBOX_MAX_ATTEMPTS = 100;

const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;
const ORIGIN_PATTERN_RULE = /^[A-Za-z0-9._:/-]{1,127}\*?$|^\*$/;

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
};

const utf8Encoder = new TextEncoder();

/** First-class mutation provenance carried on editor commits and sync turns. */
export type CommitOrigin = Readonly<{
  hopDepth: number;
  origin: string;
}>;

/**
 * Built-in update annotation carrying mutation origin and trigger cascade depth
 * across local editor transactions, `#14` undo filters, and `SyncServer` turns.
 */
export const commitOrigin: EditorUpdateAnnotation<CommitOrigin> =
  defineUpdateAnnotation<CommitOrigin>({
    combine: (previous, next) => ({
      hopDepth: Math.max(previous.hopDepth, next.hopDepth),
      origin: next.origin,
    }),
    key: 'commit.origin',
  });

/** Pure intent emitted by a `defineTrigger` evaluator or `SyncServer` `onAdmit` hook. */
export type OutboxIntentDraft<TPayload = unknown> = Readonly<{
  idempotencyKey?: string;
  maxAttempts?: number;
  payload: TPayload;
  topic: string;
}>;

/** Neutral document-only commit facts available to every pure trigger evaluator. */
export type EditorTriggerContext<TEditor extends AnyEditor = AnyEditor> =
  Readonly<{
    after: JsonEditorValue;
    at: number;
    before: JsonEditorValue;
    change: DocumentChange;
    changed: EditorCommitChanged;
    hopDepth: number;
    origin: string;
    read: TEditor['read'];
    version: number;
  }>;

/** Pure synchronous commit trigger specification. */
export type TriggerDefinition<
  TPayload = unknown,
  TContext extends EditorTriggerContext = EditorTriggerContext,
> = Readonly<{
  evaluate: (ctx: TContext) => ReadonlyArray<OutboxIntentDraft<TPayload>>;
  id: string;
  ignoreOrigins?: readonly string[];
  maxHopDepth?: number;
  origins?: readonly string[];
}>;

/** Validated, loop-fenced intent produced by `evaluateTriggers`. */
export type EvaluatedOutboxIntent = Readonly<{
  hopDepth: number;
  idempotencyKey?: string;
  maxAttempts?: number;
  origin: string;
  payload: unknown;
  topic: string;
  trigger: string;
}>;

const isValidTriggerId = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER_PATTERN.test(value);

export const isValidOutboxTopic = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER_PATTERN.test(value);

export const isValidOrigin = (value: unknown): value is string =>
  typeof value === 'string' && IDENTIFIER_PATTERN.test(value);

export const isValidIdempotencyKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  !hasControlChar(value);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const isThenable = (value: unknown): boolean =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof (value as { then?: unknown }).then === 'function';

const cloneStrictJson = (value: unknown, seen: Set<object>): unknown => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        'Outbox intent payload cannot contain non-finite numbers.'
      );
    }

    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value !== 'object') {
    throw new TypeError(
      `Outbox intent payload must be JSON-serializable (received ${typeof value}).`
    );
  }
  if (seen.has(value)) {
    throw new TypeError(
      'Outbox intent payload cannot contain circular references.'
    );
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError(
          'Outbox intent payload arrays must be plain arrays.'
        );
      }

      const cloned: unknown[] = [];

      for (let i = 0; i < value.length; i += 1) {
        if (!(i in value)) {
          throw new TypeError('Outbox intent payload arrays cannot be sparse.');
        }
        cloned.push(cloneStrictJson(value[i], seen));
      }

      return cloned;
    }

    if (!isPlainObject(value)) {
      throw new TypeError(
        'Outbox intent payload objects must be plain JSON objects.'
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new TypeError('Outbox intent payload cannot contain Symbol keys.');
    }

    const out: Record<string, unknown> = {};

    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) {
        throw new TypeError(
          `Outbox intent payload property "${key}" cannot be undefined.`
        );
      }
      Object.defineProperty(out, key, {
        configurable: true,
        enumerable: true,
        value: cloneStrictJson(entry, seen),
        writable: true,
      });
    }

    return out;
  } finally {
    seen.delete(value);
  }
};

export type NormalizedOutboxPayload = Readonly<{
  bytes: number;
  json: string;
  value: unknown;
}>;

/** Validates, clones, and size-checks an outbox payload against `OUTBOX_MAX_PAYLOAD_BYTES`. */
export const normalizeOutboxPayload = (
  payload: unknown,
  maxBytes: number = OUTBOX_MAX_PAYLOAD_BYTES
): NormalizedOutboxPayload => {
  const value = cloneStrictJson(payload, new Set());
  const json = JSON.stringify(value);
  const bytes = utf8Encoder.encode(json).length;

  if (bytes > maxBytes) {
    throw new RangeError(
      `Outbox intent payload exceeds ${maxBytes} UTF-8 bytes (got ${bytes}).`
    );
  }

  return { bytes, json, value };
};

const validateOriginPatterns = (
  patterns: readonly string[] | undefined,
  field: 'ignoreOrigins' | 'origins'
): readonly string[] | undefined => {
  if (patterns === undefined) return undefined;
  if (!Array.isArray(patterns)) {
    throw new TypeError(
      `Trigger ${field} must be an array of origin patterns.`
    );
  }

  const normalized: string[] = [];

  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || !ORIGIN_PATTERN_RULE.test(pattern)) {
      throw new TypeError(
        `Invalid trigger ${field} pattern "${String(pattern)}".`
      );
    }
    normalized.push(pattern);
  }

  return Object.freeze(normalized);
};

const matchesOriginPattern = (origin: string, pattern: string): boolean => {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) {
    return origin.startsWith(pattern.slice(0, -1));
  }

  return origin === pattern;
};

/**
 * Defines a pure synchronous commit trigger that inspects canonical document
 * deltas and returns deterministic `OutboxIntentDraft` records with automatic
 * self-origin and `hopDepth` loop fencing.
 */
export const defineTrigger = <
  TPayload = unknown,
  TContext extends EditorTriggerContext = EditorTriggerContext,
>(
  spec: TriggerDefinition<TPayload, TContext>
): TriggerDefinition<TPayload, TContext> => {
  if (!isPlainObject(spec)) {
    throw new TypeError('defineTrigger expects a plain specification object.');
  }
  if (!isValidTriggerId(spec.id)) {
    throw new TypeError(
      'Trigger id must be 1 to 128 characters matching [A-Za-z0-9._:/-].'
    );
  }
  if (typeof spec.evaluate !== 'function') {
    throw new TypeError(
      `Trigger "${spec.id}" requires a synchronous evaluate function.`
    );
  }

  const { maxHopDepth } = spec;

  if (
    maxHopDepth !== undefined &&
    (typeof maxHopDepth !== 'number' ||
      !Number.isSafeInteger(maxHopDepth) ||
      maxHopDepth < 1 ||
      maxHopDepth > TRIGGER_MAX_HOP_DEPTH)
  ) {
    throw new RangeError(
      `Trigger "${spec.id}" maxHopDepth must be an integer between 1 and ${TRIGGER_MAX_HOP_DEPTH}.`
    );
  }

  const origins = validateOriginPatterns(spec.origins, 'origins');
  const ignoreOrigins = validateOriginPatterns(
    spec.ignoreOrigins,
    'ignoreOrigins'
  );

  return Object.freeze({
    evaluate: spec.evaluate,
    id: spec.id,
    ...(ignoreOrigins === undefined ? {} : { ignoreOrigins }),
    ...(maxHopDepth === undefined ? {} : { maxHopDepth }),
    ...(origins === undefined ? {} : { origins }),
  });
};

/**
 * Runs an ordered list of pure synchronous triggers against one committed or
 * candidate state transition, enforcing origin filters, `hopDepth` bounds,
 * synchronous execution, strict JSON payload validation, and per-commit caps.
 */
export const evaluateTriggers = <TContext extends EditorTriggerContext>(
  triggers: ReadonlyArray<TriggerDefinition<unknown, TContext>>,
  ctx: TContext
): readonly EvaluatedOutboxIntent[] => {
  const ctxHopDepth = ctx.hopDepth;
  const ctxOrigin = ctx.origin;

  if (
    !Number.isSafeInteger(ctxHopDepth) ||
    ctxHopDepth < 0 ||
    ctxHopDepth > TRIGGER_MAX_HOP_DEPTH
  ) {
    throw new RangeError(
      `Trigger context hopDepth must be an integer between 0 and ${TRIGGER_MAX_HOP_DEPTH}.`
    );
  }
  if (!isValidOrigin(ctxOrigin)) {
    throw new TypeError(
      `Invalid trigger context origin "${String(ctxOrigin)}".`
    );
  }
  if (ctxHopDepth >= TRIGGER_MAX_HOP_DEPTH || triggers.length === 0) {
    return [];
  }

  const frozenCtx = Object.freeze({ ...ctx }) as TContext;
  const out: EvaluatedOutboxIntent[] = [];

  for (const trigger of triggers) {
    const maxHopDepth = trigger.maxHopDepth ?? TRIGGER_DEFAULT_MAX_HOP_DEPTH;

    if (ctxHopDepth >= maxHopDepth) continue;

    const selfOrigin = `trigger:${trigger.id}`;

    if (ctxOrigin === selfOrigin) continue;
    if (
      trigger.ignoreOrigins?.some((pattern) =>
        matchesOriginPattern(ctxOrigin, pattern)
      )
    ) {
      continue;
    }
    if (
      trigger.origins &&
      !trigger.origins.some((pattern) =>
        matchesOriginPattern(ctxOrigin, pattern)
      )
    ) {
      continue;
    }

    const raw = trigger.evaluate(frozenCtx);

    if (isThenable(raw)) {
      void Promise.resolve(raw).catch(() => {});
      throw new TypeError(
        `Trigger "${trigger.id}" evaluate() must be synchronous and cannot return a Promise.`
      );
    }
    if (!Array.isArray(raw)) {
      throw new TypeError(
        `Trigger "${trigger.id}" evaluate() must return an array of OutboxIntentDraft objects.`
      );
    }

    for (const draft of raw) {
      if (!isPlainObject(draft)) {
        throw new TypeError(
          `Trigger "${trigger.id}" emitted a non-object outbox intent draft.`
        );
      }
      if (!isValidOutboxTopic(draft.topic)) {
        throw new TypeError(
          `Trigger "${trigger.id}" emitted an invalid outbox topic "${String(draft.topic)}".`
        );
      }
      if (
        draft.idempotencyKey !== undefined &&
        !isValidIdempotencyKey(draft.idempotencyKey)
      ) {
        throw new TypeError(
          `Trigger "${trigger.id}" emitted an invalid outbox idempotencyKey.`
        );
      }
      if (
        draft.maxAttempts !== undefined &&
        (typeof draft.maxAttempts !== 'number' ||
          !Number.isSafeInteger(draft.maxAttempts) ||
          draft.maxAttempts < 1 ||
          draft.maxAttempts > OUTBOX_MAX_ATTEMPTS)
      ) {
        throw new RangeError(
          `Trigger "${trigger.id}" emitted an invalid outbox maxAttempts (must be an integer between 1 and ${OUTBOX_MAX_ATTEMPTS}).`
        );
      }

      const normalized = normalizeOutboxPayload(draft.payload);

      if (out.length >= OUTBOX_MAX_INTENTS_PER_COMMIT) {
        throw new RangeError(
          `Commit exceeded ${OUTBOX_MAX_INTENTS_PER_COMMIT} outbox intents.`
        );
      }

      out.push(
        Object.freeze({
          hopDepth: ctxHopDepth + 1,
          ...(draft.idempotencyKey === undefined
            ? {}
            : { idempotencyKey: draft.idempotencyKey }),
          ...(draft.maxAttempts === undefined
            ? {}
            : { maxAttempts: draft.maxAttempts }),
          origin: selfOrigin,
          payload: normalized.value,
          topic: draft.topic,
          trigger: trigger.id,
        })
      );
    }
  }

  return out;
};
