import type { Point, Range } from '../core';
import type { PhysicsViolation } from './physics';

/** Fixed ring-buffer capacity for zero-PII crash capsules. */
export const CRASH_CAPSULE_CAPACITY = 64 as const;

/** Browser or editor lifecycle event kind recorded in a crash capsule ring buffer. */
export type CrashCapsuleEventKind =
  | 'beforeinput'
  | 'blur'
  | 'commit'
  | 'compositionend'
  | 'compositionstart'
  | 'cut'
  | 'drop'
  | 'focus'
  | 'input'
  | 'keydown'
  | 'paste'
  | 'physics-violation'
  | 'selectionchange';

/** Active keyboard modifier recorded on a crash capsule keydown event. */
export type CrashCapsuleModifier = 'alt' | 'ctrl' | 'meta' | 'shift';

/** Single relative-timestamped browser or commit event stored inside a crash capsule. */
export interface CrashCapsuleEvent {
  readonly code?: string;
  readonly dtMs: number;
  readonly inputType?: string;
  readonly key?: string;
  readonly kind: CrashCapsuleEventKind;
  readonly modifiers?: readonly CrashCapsuleModifier[];
  readonly selectionAfter?: Range | null;
  readonly selectionBefore?: Range | null;
  readonly seq: number;
  readonly stepKinds?: readonly string[];
  readonly text?: string;
  readonly violation?: PhysicsViolation;
}

/** Options controlling PII redaction when exporting a crash capsule from `browserHandle`. */
export interface CrashCapsuleOptions {
  /** Redact text leaves, typed characters, and string metadata while preserving exact Unicode classes and UTF-16 length. Defaults to `true`. */
  readonly redactText?: boolean;
}

/** Portable 64-event zero-PII browser reproduction bundle accepted directly by `plate-verify --replay`. */
export interface CrashCapsuleV1 {
  readonly capacity: typeof CRASH_CAPSULE_CAPACITY;
  readonly droppedEvents: number;
  readonly env: Readonly<{
    readonly isVirtualized: boolean;
    readonly root: string;
    readonly viewport: Readonly<{
      readonly height: number;
      readonly width: number;
    }>;
  }>;
  readonly events: readonly CrashCapsuleEvent[];
  readonly finalDocument: ReadonlyArray<Record<string, unknown>>;
  readonly finalSelection: Range | null;
  readonly formatVersion: 1;
  readonly initialDocument: ReadonlyArray<Record<string, unknown>>;
  readonly kind: 'editor-crash-capsule';
  readonly redacted: boolean;
  readonly violations: readonly PhysicsViolation[];
}

const ASCII_UPPER_RE = /^[A-Z]$/;
const ASCII_LOWER_RE = /^[a-z]$/;
const ASCII_DIGIT_RE = /^[0-9]$/;
const LATIN_RE = /^\p{Script=Latin}$/u;
const HAN_RE = /^\p{Script=Han}$/u;
const HIRAGANA_RE = /^\p{Script=Hiragana}$/u;
const KATAKANA_RE = /^\p{Script=Katakana}$/u;
const HANGUL_RE = /^\p{Script=Hangul}$/u;
const ARABIC_RE = /^\p{Script=Arabic}$/u;
const HEBREW_RE = /^\p{Script=Hebrew}$/u;
const CYRILLIC_RE = /^\p{Script=Cyrillic}$/u;
const UPPERCASE_RE = /^\p{Lu}$/u;
const MARK_RE = /^\p{Mark}$/u;
const NUMBER_RE = /^\p{Number}$/u;
const EMOJI_RE = /^\p{Extended_Pictographic}$/u;
const PUNCT_RE = /^\p{Punctuation}$/u;
const PRESERVED_CHARS = new Set([
  ' ',
  '\t',
  '\n',
  '\r',
  '\u00A0',
  '\u200B',
  '\u200C',
  '\u200D',
  '\uFEFF',
]);

/**
 * Deterministically redacts text to canonical Unicode-class stand-ins while
 * preserving exact UTF-16 `.length`, whitespace, combining marks, CJK/RTL
 * scripts, and surrogate-pair emoji width so offsets and selections replay identically.
 */
export function redactUnicodeClasses(text: string): string {
  if (!text) return '';
  let out = '';
  for (const ch of text) {
    if (PRESERVED_CHARS.has(ch)) {
      out += ch;
      continue;
    }
    const cp = ch.codePointAt(0) ?? 0;
    if (ASCII_UPPER_RE.test(ch)) {
      out += 'A';
    } else if (ASCII_LOWER_RE.test(ch)) {
      out += 'a';
    } else if (ASCII_DIGIT_RE.test(ch)) {
      out += '0';
    } else if (MARK_RE.test(ch)) {
      out += cp > 0xff_ff ? '\u{E0100}' : '\u0301';
    } else if (EMOJI_RE.test(ch)) {
      out += cp > 0xff_ff ? '😀' : '☺';
    } else if (HAN_RE.test(ch)) {
      out += cp > 0xff_ff ? '𠀀' : '漢';
    } else if (HIRAGANA_RE.test(ch)) {
      out += 'あ';
    } else if (KATAKANA_RE.test(ch)) {
      out += 'ア';
    } else if (HANGUL_RE.test(ch)) {
      out += '가';
    } else if (ARABIC_RE.test(ch)) {
      out += 'ب';
    } else if (HEBREW_RE.test(ch)) {
      out += 'א';
    } else if (CYRILLIC_RE.test(ch)) {
      out += UPPERCASE_RE.test(ch) ? 'Б' : 'б';
    } else if (LATIN_RE.test(ch)) {
      out += cp > 0xff_ff ? '𠀀' : UPPERCASE_RE.test(ch) ? 'É' : 'é';
    } else if (NUMBER_RE.test(ch)) {
      out += cp > 0xff_ff ? '𝟎' : '0';
    } else if (PUNCT_RE.test(ch)) {
      out += cp > 0xff_ff ? '𠀀' : '.';
    } else {
      out += cp > 0xff_ff ? '𠀀' : '_';
    }
  }
  return out;
}

const SAFE_ENUM_KEYS = new Set([
  'align',
  'dir',
  'direction',
  'kind',
  'lang',
  'listStyleType',
  'mode',
  'role',
  'root',
  'status',
  'type',
  'variant',
]);

const URL_PROP_KEYS = new Set(['href', 'src', 'url']);

function cloneAndRedactNode(
  value: unknown,
  redactText: boolean,
  idMap: Map<string, string>
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => cloneAndRedactNode(item, redactText, idMap));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(src)) {
    if (key === 'text' && typeof val === 'string') {
      out[key] = redactText ? redactUnicodeClasses(val) : val;
    } else if (key === 'children' && Array.isArray(val)) {
      out[key] = val.map((child) =>
        cloneAndRedactNode(child, redactText, idMap)
      );
    } else if (!redactText) {
      out[key] = cloneAndRedactNode(val, false, idMap);
    } else if (typeof val === 'string') {
      if (SAFE_ENUM_KEYS.has(key)) {
        out[key] = val;
      } else if (URL_PROP_KEYS.has(key)) {
        out[key] = 'https://redacted.example';
      } else if (key === 'id' || key.endsWith('Id')) {
        let token = idMap.get(val);
        if (!token) {
          token = `id-${idMap.size + 1}`;
          idMap.set(val, token);
        }
        out[key] = token;
      } else {
        out[key] = redactUnicodeClasses(val);
      }
    } else if (val && typeof val === 'object') {
      out[key] = cloneAndRedactNode(val, redactText, idMap);
    } else {
      out[key] = val;
    }
  }
  return out;
}

/** Clones a Plate document block array, optionally redacting all text and non-structural string fields. */
export function redactDocumentValue(
  blocks: ReadonlyArray<Record<string, unknown>>,
  redactText = true
): Array<Record<string, unknown>> {
  const idMap = new Map<string, string>();
  return blocks.map(
    (block) =>
      cloneAndRedactNode(block, redactText, idMap) as Record<string, unknown>
  );
}

function clonePoint(pt: Point): Point {
  const { offset, path, root } = pt;
  return {
    offset,
    path: [...path],
    ...(root !== undefined ? { root } : {}),
  };
}

function cloneRange(range: Range | null | undefined): Range | null {
  if (!range) return null;
  return {
    anchor: clonePoint(range.anchor),
    focus: clonePoint(range.focus),
  };
}

function redactKeyValue(key: string): string {
  return key.length === 1 ? redactUnicodeClasses(key) : key;
}

function redactCodeValue(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return 'KeyA';
  if (/^Digit[0-9]$/.test(code)) return 'Digit0';
  return code;
}

function redactEvent(
  event: CrashCapsuleEvent,
  redactText: boolean
): CrashCapsuleEvent {
  if (!redactText) return event;
  return {
    ...event,
    ...(event.code !== undefined ? { code: redactCodeValue(event.code) } : {}),
    ...(event.key !== undefined ? { key: redactKeyValue(event.key) } : {}),
    ...(event.text !== undefined
      ? { text: redactUnicodeClasses(event.text) }
      : {}),
    ...(event.violation
      ? {
          violation: {
            check: event.violation.check,
            detail: event.violation.detail.replaceAll(
              /"[^"]*"/gu,
              '"<redacted>"'
            ),
            ...(event.violation.reason !== undefined
              ? { reason: event.violation.reason }
              : {}),
            signature: event.violation.signature,
          },
        }
      : {}),
  };
}

export interface CrashCapsuleRecorder {
  readonly clear: (
    nextInitialDocument: ReadonlyArray<Record<string, unknown>>
  ) => void;
  readonly exportCapsule: (
    finalDocument: ReadonlyArray<Record<string, unknown>>,
    finalSelection: Range | null,
    options?: CrashCapsuleOptions
  ) => CrashCapsuleV1;
  readonly push: (
    event: Omit<CrashCapsuleEvent, 'dtMs' | 'seq'>,
    currentDocument?: ReadonlyArray<Record<string, unknown>>
  ) => void;
}

function nowMs(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Creates a 64-event ring-buffer recorder for zero-PII browser crash capsules. */
export function createCrashCapsuleRecorder(params: {
  readonly getViewport: () => {
    readonly height: number;
    readonly width: number;
  };
  readonly initialDocument: ReadonlyArray<Record<string, unknown>>;
  readonly isVirtualized: boolean;
  readonly root: string;
}): CrashCapsuleRecorder {
  let startedAt = nowMs();
  let seq = 0;
  let droppedEvents = 0;
  let initialDoc = redactDocumentValue(params.initialDocument, false);
  const events: CrashCapsuleEvent[] = [];
  const docSnapshots: Array<Array<Record<string, unknown>> | null> = [];
  const violations: PhysicsViolation[] = [];

  const push: CrashCapsuleRecorder['push'] = (rawEvent, currentDocument) => {
    seq += 1;
    const entry: CrashCapsuleEvent = {
      ...rawEvent,
      dtMs: Math.max(0, Math.round(nowMs() - startedAt)),
      ...(rawEvent.selectionBefore !== undefined
        ? { selectionBefore: cloneRange(rawEvent.selectionBefore) }
        : {}),
      ...(rawEvent.selectionAfter !== undefined
        ? { selectionAfter: cloneRange(rawEvent.selectionAfter) }
        : {}),
      seq,
    };

    if (events.length >= CRASH_CAPSULE_CAPACITY) {
      events.shift();
      const evictedSnap = docSnapshots.shift();
      if (evictedSnap) {
        initialDoc = evictedSnap;
      }
      droppedEvents += 1;
    }

    events.push(entry);
    docSnapshots.push(
      currentDocument ? redactDocumentValue(currentDocument, false) : null
    );
    if (entry.violation) {
      if (violations.length >= CRASH_CAPSULE_CAPACITY) {
        violations.shift();
      }
      violations.push(entry.violation);
    }
  };

  return {
    clear: (nextInitialDocument) => {
      startedAt = nowMs();
      seq = 0;
      droppedEvents = 0;
      initialDoc = redactDocumentValue(nextInitialDocument, false);
      events.length = 0;
      docSnapshots.length = 0;
      violations.length = 0;
    },
    exportCapsule: (finalDocument, finalSelection, options = {}) => {
      const redactText = options.redactText !== false;
      const outEvents = events.map((ev) => redactEvent(ev, redactText));
      const outViolations = violations.map((v) =>
        redactText
          ? {
              check: v.check,
              detail: v.detail.replaceAll(/"[^"]*"/gu, '"<redacted>"'),
              ...(v.reason !== undefined ? { reason: v.reason } : {}),
              signature: v.signature,
            }
          : v
      );
      return {
        capacity: CRASH_CAPSULE_CAPACITY,
        droppedEvents,
        env: {
          isVirtualized: params.isVirtualized,
          root: params.root,
          viewport: params.getViewport(),
        },
        events: outEvents,
        finalDocument: redactDocumentValue(finalDocument, redactText),
        finalSelection: cloneRange(finalSelection),
        formatVersion: 1,
        initialDocument: redactDocumentValue(initialDoc, redactText),
        kind: 'editor-crash-capsule',
        redacted: redactText,
        violations: outViolations,
      };
    },
    push,
  };
}
