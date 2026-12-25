import type * as Plate from 'platejs';
import type { EditorSchemaContract } from 'platejs/compiler';
import type { htmlDeserialize, htmlSerialize } from 'platejs/html';

import type { createEditorArbitrary } from '../arbitrary';

export const ALL_KERNEL_LAWS = Object.freeze([
  'LAW-REOPEN',
  'LAW-TERMINATION',
  'LAW-SUGGESTING-EQUIV',
  'LAW-SAME-INTENT',
  'LAW-HISTORY-UNDO',
  'LAW-LOCALITY',
  'LAW-REFUSAL-INTEGRITY',
  'LAW-MULTI-PEER-SEC',
  'LAW-VIEW-ACL-ISOLATION',
  'LAW-CODEC-ROUNDTRIP',
  'LAW-STATIC-PARITY',
  'LAW-FOLLOWUP-TYPING',
] as const);

export type KernelLawId = (typeof ALL_KERNEL_LAWS)[number];
export type KernelLawStatus = 'fail' | 'inconclusive' | 'pass' | 'skipped';
export type Doc = readonly Plate.Descendant[];
export type Ed = Plate.Editor | Plate.EditorView;
export type Leaf = { editable: boolean; path: number[]; text: string };
export type HtmlOut = Promise<{ data: string }> | { data: string };
export type OtOut = {
  aPrime: readonly Plate.Step[];
  bPrime: readonly Plate.Step[];
};
export const SOPS = [
  'deleteForward',
  'deleteBackward',
  'insertText',
  'insertBreak',
  'toggleBold',
] as const;
export const POPS = SOPS.slice(0, 4);
export type KernelLawActionKind =
  | (typeof SOPS)[number]
  | 'deleteSlice'
  | 'txBreakInsert';

export interface LawException {
  readonly expiresNote?: string;
  readonly law: KernelLawId;
  readonly owner: string;
  readonly reason: string;
  readonly signaturePrefix: string;
  readonly signatureSuffix?: string;
}
export interface KernelLawViolation {
  readonly action: string;
  readonly detail: string;
  readonly initialDocument: Doc;
  readonly law: KernelLawId;
  readonly seed?: number;
  readonly selection: Plate.Selection | null;
  readonly signature: string;
}
export interface KernelLawStats {
  readonly checked: number;
  readonly exceptionsMatched: number;
  readonly reason?: string;
  readonly status: KernelLawStatus;
  readonly violations: number;
}
export interface KernelLawReport {
  readonly byLaw: Readonly<Record<KernelLawId, KernelLawStats>>;
  readonly durationMs: number;
  readonly effectiveOperations: number;
  readonly exceptionsApplied: ReadonlyArray<{
    exception: LawException;
    violation: KernelLawViolation;
  }>;
  readonly inconclusiveLaws: readonly KernelLawId[];
  readonly ok: boolean;
  readonly skippedLaws: readonly KernelLawId[];
  readonly totalViolations: number;
  readonly violations: readonly KernelLawViolation[];
}
export interface KernelLawRunOptions {
  readonly createSuggestingPlugins?: (
    intent: 'edit' | 'propose',
    authorId?: string
  ) => readonly Plate.Plugin[];
  readonly decideSuggestions?: (
    ed: Plate.Editor,
    a: 'accept' | 'reject'
  ) => void;
  readonly exceptions?: readonly LawException[];
  readonly laws?: readonly KernelLawId[];
  readonly maxOpWorkUnits?: number;
  readonly maxPairs?: number;
  readonly maxViolationsPerLaw?: number;
  readonly randomCases?: number;
  readonly randomSteps?: number;
  readonly renderStaticHtml?: (
    src: Plate.DocumentValue | Plate.Editor,
    opts?: Pick<Plate.CreateEditorOptions, 'plugins' | 'schema'>
  ) => HtmlOut;
  readonly schema?: Plate.SchemaIdentityConfig;
  readonly seed?: number;
  readonly transformSteps?: (
    a: readonly Plate.Step[],
    b: readonly Plate.Step[],
    tie: boolean
  ) => OtOut;
  readonly twoBlockMatrix?: boolean;
}
export type PlateLawRuntime = typeof Plate & {
  createEditorArbitrary: typeof createEditorArbitrary;
  htmlDeserialize: typeof htmlDeserialize;
  htmlSerialize: typeof htmlSerialize;
  readEditorSchemaContract: (
    p: readonly Plate.Plugin[]
  ) => EditorSchemaContract | null;
};

export const ENT_K = ['amp', 'lt', 'gt', 'quot', '#39', '#x27', 'nbsp'];
export const ENT_V = ['&', '<', '>', '"', "'", "'", ' '];

export const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function must(ok: boolean, code: string, detail = code): asserts ok {
  if (!ok) throw Object.assign(new Error(detail), { code });
}
export const eq = (a: unknown, b: unknown, code: string) => must(a === b, code);
export const okRun = (fn: () => void) => {
  try {
    fn();
    return true;
  } catch {
    return false;
  }
};
export const selOf = (p: number[], o: number, fp = p, fo = o): Plate.Range => ({
  anchor: { offset: o, path: p },
  focus: { offset: fo, path: fp },
});

const isPend = (m: unknown) => {
  const k = typeof m === 'object' && m ? (m as { kind?: unknown }).kind : null;
  return k !== null && k !== 'held' && k !== 'reserve';
};
const fmt = (n: Record<string, unknown>) => JSON.stringify({ ...n, text: '' });

function stripKeys(val: unknown, strip = false): unknown {
  if (Array.isArray(val)) {
    const out: unknown[] = [];
    for (const raw of val) {
      const it = stripKeys(raw, strip);
      const a = strip ? (out.at(-1) as Record<string, unknown>) : undefined;
      const b = it as Record<string, unknown> | undefined;
      if (
        a &&
        b &&
        typeof a.text === 'string' &&
        typeof b.text === 'string' &&
        fmt(a) === fmt(b)
      ) {
        a.text += b.text;
      } else out.push(it);
    }
    return out;
  }
  if (!val || typeof val !== 'object') return val;
  const rec = val as Record<string, unknown>;
  if (strip && rec.text === '') {
    const hasA = Array.isArray(rec.authored) && rec.authored.some(isPend);
    if (!hasA) return { text: '' };
  }
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(rec).sort()) {
    const v = rec[k];
    if (k === 'id' || v === undefined) continue;
    if (strip && k === 'authored' && Array.isArray(v)) {
      const kept = v.filter(isPend);
      if (kept.length > 0) out[k] = stripKeys(kept, strip);
    } else out[k] = stripKeys(v, strip);
  }
  return out;
}

export const canon = (v: unknown, strip = false) =>
  JSON.stringify(stripKeys(v, strip));

export function leaves(
  ns: Doc,
  vt: ReadonlySet<string>,
  p: number[] = [],
  v = false
): Leaf[] {
  return ns.flatMap((n, i) => {
    const path = [...p, i];
    if ('text' in n && typeof n.text === 'string') {
      return [{ editable: !v, path, text: n.text }];
    }
    if (!('children' in n) || !Array.isArray(n.children)) return [];
    const iv =
      v ||
      ('type' in n && vt.has(String(n.type))) ||
      ('locked' in n && Boolean(n.locked));
    return leaves(n.children, vt, path, iv);
  });
}

export function marks(
  ns: readonly unknown[]
): Array<{ a?: string; c: string }> {
  return ns.flatMap((n) => {
    if (!n || typeof n !== 'object') return [];
    const r = n as Record<string, unknown>;
    const own = (Array.isArray(r.authored) ? r.authored : []).flatMap((m) => {
      const rec = m as { author?: unknown; change?: unknown };
      const c = typeof rec.change === 'string' ? rec.change : '';
      return c && !c.startsWith('~edit:') && isPend(m)
        ? [typeof rec.author === 'string' ? { a: rec.author, c } : { c }]
        : [];
    });
    return [...own, ...(Array.isArray(r.children) ? marks(r.children) : [])];
  });
}
