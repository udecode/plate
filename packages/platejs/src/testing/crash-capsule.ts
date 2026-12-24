import type { DocumentValue, Point, Range } from '../core';
import { chunkedToArray, getDocMainChunks } from '../core/chunk-list';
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
  | 'keydown'
  | 'paste'
  | 'physics-violation';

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
 * scripts, and surrogate-pair width across BMP and supplementary planes.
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
    const isAstral = cp > 0xff_ff;
    if (ASCII_UPPER_RE.test(ch)) {
      out += 'A';
    } else if (ASCII_LOWER_RE.test(ch)) {
      out += 'a';
    } else if (ASCII_DIGIT_RE.test(ch)) {
      out += '0';
    } else if (MARK_RE.test(ch)) {
      out += isAstral ? '\u{E0100}' : '\u0301';
    } else if (EMOJI_RE.test(ch)) {
      out += isAstral ? '😀' : '☺';
    } else if (HAN_RE.test(ch)) {
      out += isAstral ? '𠀀' : '漢';
    } else if (HIRAGANA_RE.test(ch)) {
      out += isAstral ? '\u{1B001}' : 'あ';
    } else if (KATAKANA_RE.test(ch)) {
      out += isAstral ? '\u{1B000}' : 'ア';
    } else if (HANGUL_RE.test(ch)) {
      out += isAstral ? '𠀀' : '가';
    } else if (ARABIC_RE.test(ch)) {
      out += isAstral ? '\u{1EE00}' : 'ب';
    } else if (HEBREW_RE.test(ch)) {
      out += isAstral ? '𠀀' : 'א';
    } else if (CYRILLIC_RE.test(ch)) {
      out += isAstral ? '𠀀' : UPPERCASE_RE.test(ch) ? 'Б' : 'б';
    } else if (LATIN_RE.test(ch)) {
      out += isAstral ? '𠀀' : UPPERCASE_RE.test(ch) ? 'É' : 'é';
    } else if (NUMBER_RE.test(ch)) {
      out += isAstral ? '𝟎' : '0';
    } else if (PUNCT_RE.test(ch)) {
      out += isAstral ? '𠀀' : '.';
    } else {
      out += isAstral ? '𠀀' : '_';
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

const URL_PROP_KEYS = new Set(['href', 'hrefs', 'links', 'src', 'url', 'urls']);

function redactStringForKey(
  val: string,
  key: string | undefined,
  idMap: Map<string, string>
): string {
  if (key && SAFE_ENUM_KEYS.has(key)) return val;
  if (key && URL_PROP_KEYS.has(key)) return 'https://redacted.example';
  if (key && (key === 'id' || key.endsWith('Id') || key.endsWith('Ids'))) {
    let token = idMap.get(val);
    if (!token) {
      token = `id-${idMap.size + 1}`;
      idMap.set(val, token);
    }
    return token;
  }
  return redactUnicodeClasses(val);
}

function cloneAndRedactNode(
  value: unknown,
  redactText: boolean,
  idMap: Map<string, string>,
  parentKey?: string
): unknown {
  if (typeof value === 'string') {
    return redactText ? redactStringForKey(value, parentKey, idMap) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      cloneAndRedactNode(item, redactText, idMap, parentKey)
    );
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
      out[key] = cloneAndRedactNode(val, false, idMap, key);
    } else if (typeof val === 'string') {
      out[key] = redactStringForKey(val, key, idMap);
    } else if (val && typeof val === 'object') {
      out[key] = cloneAndRedactNode(val, redactText, idMap, key);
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

/** Clones a Point without copying external selection-root resolution rules. */
export function clonePointSafe(pt: Point): Point {
  const { offset, path, root } = pt;
  return {
    offset,
    path: [...path],
    ...(root !== undefined ? { root } : {}),
  };
}

/** Clones a Range or returns null when absent. */
export function cloneRangeSafe(range: Range | null | undefined): Range | null {
  if (!range) return null;
  return {
    anchor: clonePointSafe(range.anchor),
    focus: clonePointSafe(range.focus),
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

function hasCommandModifier(
  modifiers: readonly CrashCapsuleModifier[] | undefined
): boolean {
  if (!modifiers || modifiers.length === 0) return false;
  return (
    modifiers.includes('ctrl') ||
    modifiers.includes('meta') ||
    modifiers.includes('alt')
  );
}

function redactViolation(violation: PhysicsViolation): PhysicsViolation {
  const safeReason = violation.reason ?? violation.check;
  const safeSignature = `${violation.check}:${safeReason}`;
  return {
    check: violation.check,
    detail: safeSignature,
    ...(violation.reason !== undefined ? { reason: violation.reason } : {}),
    signature: safeSignature,
  };
}

function redactEvent(
  event: CrashCapsuleEvent,
  redactText: boolean
): CrashCapsuleEvent {
  if (!redactText) return event;
  const keepChord =
    event.kind === 'keydown' && hasCommandModifier(event.modifiers);
  return {
    ...event,
    ...(event.code !== undefined
      ? { code: keepChord ? event.code : redactCodeValue(event.code) }
      : {}),
    ...(event.key !== undefined
      ? { key: keepChord ? event.key : redactKeyValue(event.key) }
      : {}),
    ...(event.text !== undefined
      ? { text: redactUnicodeClasses(event.text) }
      : {}),
    ...(event.violation ? { violation: redactViolation(event.violation) } : {}),
  };
}

function materializeRootBlocks(
  doc: DocumentValue,
  root: string
): ReadonlyArray<Record<string, unknown>> {
  if (root && root !== 'main') {
    const named =
      doc.roots && Object.hasOwn(doc.roots, root) ? doc.roots[root] : undefined;
    return named ?? [];
  }
  return chunkedToArray(getDocMainChunks(doc));
}

export interface CrashCapsuleRecorder {
  readonly clear: (nextInitialDoc: DocumentValue) => void;
  readonly exportCapsule: (
    finalDoc: DocumentValue,
    finalSelection: Range | null,
    options?: CrashCapsuleOptions
  ) => CrashCapsuleV1;
  readonly push: (
    event: Omit<CrashCapsuleEvent, 'dtMs' | 'seq'>,
    docAfter?: DocumentValue
  ) => void;
}

function nowMs(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Creates an O(1)-per-event 64-event ring-buffer recorder for zero-PII browser crash capsules. */
export function createCrashCapsuleRecorder(params: {
  readonly getViewport: () => {
    readonly height: number;
    readonly width: number;
  };
  readonly initialDoc: DocumentValue;
  readonly isVirtualized: boolean;
  readonly root: string;
}): CrashCapsuleRecorder {
  let startedAt = nowMs();
  let seq = 0;
  let droppedEvents = 0;
  let initialDoc: DocumentValue = params.initialDoc;
  let lastDoc: DocumentValue = params.initialDoc;
  const events: CrashCapsuleEvent[] = [];
  const slotDocs: DocumentValue[] = [];
  const violations: PhysicsViolation[] = [];

  const push: CrashCapsuleRecorder['push'] = (rawEvent, docAfter) => {
    seq += 1;
    if (docAfter !== undefined) {
      lastDoc = docAfter;
    }
    const entry: CrashCapsuleEvent = {
      ...rawEvent,
      dtMs: Math.max(0, Math.round(nowMs() - startedAt)),
      ...(rawEvent.selectionBefore !== undefined
        ? { selectionBefore: cloneRangeSafe(rawEvent.selectionBefore) }
        : {}),
      ...(rawEvent.selectionAfter !== undefined
        ? { selectionAfter: cloneRangeSafe(rawEvent.selectionAfter) }
        : {}),
      seq,
    };

    if (events.length >= CRASH_CAPSULE_CAPACITY) {
      events.shift();
      const evictedDoc = slotDocs.shift();
      if (evictedDoc !== undefined) {
        initialDoc = evictedDoc;
      }
      droppedEvents += 1;
    }

    events.push(entry);
    slotDocs.push(lastDoc);
    if (entry.violation) {
      if (violations.length >= CRASH_CAPSULE_CAPACITY) {
        violations.shift();
      }
      violations.push(entry.violation);
    }
  };

  return {
    clear: (nextInitialDoc) => {
      startedAt = nowMs();
      seq = 0;
      droppedEvents = 0;
      initialDoc = nextInitialDoc;
      lastDoc = nextInitialDoc;
      events.length = 0;
      slotDocs.length = 0;
      violations.length = 0;
    },
    exportCapsule: (finalDoc, finalSelection, options = {}) => {
      const redactText = options.redactText !== false;
      // If eviction stranded leading commit events whose causing input was already dropped,
      // advance exportInitialDoc past those commits so replay starts from the exact pre-event state.
      let startIdx = 0;
      let exportInitialDoc = initialDoc;
      if (droppedEvents > 0) {
        while (
          startIdx < events.length &&
          events[startIdx]?.kind === 'commit'
        ) {
          const snap = slotDocs[startIdx];
          if (snap !== undefined) exportInitialDoc = snap;
          startIdx += 1;
        }
      }
      const survivingEvents = startIdx > 0 ? events.slice(startIdx) : events;
      const outEvents = survivingEvents.map((ev) =>
        redactEvent(ev, redactText)
      );
      const outViolations = violations.map((v) =>
        redactText ? redactViolation(v) : v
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
        finalDocument: redactDocumentValue(
          materializeRootBlocks(finalDoc, params.root),
          redactText
        ),
        finalSelection: cloneRangeSafe(finalSelection),
        formatVersion: 1,
        initialDocument: redactDocumentValue(
          materializeRootBlocks(exportInitialDoc, params.root),
          redactText
        ),
        kind: 'editor-crash-capsule',
        redacted: redactText,
        violations: outViolations,
      };
    },
    push,
  };
}
