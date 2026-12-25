export type KernelLawId =
  | 'LAW-CODEC-ROUNDTRIP'
  | 'LAW-FOLLOWUP-TYPING'
  | 'LAW-HISTORY-UNDO'
  | 'LAW-LOCALITY'
  | 'LAW-MULTI-PEER-SEC'
  | 'LAW-REFUSAL-INTEGRITY'
  | 'LAW-REOPEN'
  | 'LAW-SAME-INTENT'
  | 'LAW-STATIC-PARITY'
  | 'LAW-SUGGESTING-EQUIV'
  | 'LAW-TERMINATION'
  | 'LAW-VIEW-ACL-ISOLATION';

export const ALL_KERNEL_LAWS: readonly KernelLawId[] = Object.freeze([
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
]);

export type LawException = Readonly<{
  /** Optional expiration or review note. */
  expiresNote?: string;
  /** Law ID this exception applies to. */
  law: KernelLawId;
  /** Owner responsible for reviewing/retiring this exception. */
  owner: string;
  /** Human rationale explaining why this divergence is intentional product design. */
  reason: string;
  /** Exact or prefix match on the violation signature. */
  signaturePrefix: string;
}>;

export type KernelLawActionKind =
  | 'deleteBackward'
  | 'deleteForward'
  | 'deleteSlice'
  | 'insertBreak'
  | 'insertText'
  | 'toggleBold'
  | 'txBreakInsert';

export type KernelLawViolation = Readonly<{
  action: string;
  detail: string;
  initialDocument: ReadonlyArray<Record<string, unknown>>;
  law: KernelLawId;
  seed?: number;
  selection: unknown;
  signature: string;
}>;

export type KernelLawStats = Readonly<{
  checked: number;
  exceptionsMatched: number;
  violations: number;
}>;

export type KernelLawReport = Readonly<{
  byLaw: Readonly<Record<KernelLawId, KernelLawStats>>;
  durationMs: number;
  effectiveOperations: number;
  exceptionsApplied: ReadonlyArray<
    Readonly<{
      exception: LawException;
      violation: KernelLawViolation;
    }>
  >;
  ok: boolean;
  totalViolations: number;
  violations: readonly KernelLawViolation[];
}>;

export type KernelLawRunOptions = Readonly<{
  /** Optional factory that creates an editor with Suggesting mode enabled for a given author. */
  createSuggestingPlugins?: (
    intent: 'edit' | 'propose',
    authorId?: string
  ) => readonly unknown[];
  /** Optional suggestion resolver used with `createSuggestingPlugins` (e.g. `authoredAcceptAll` / `authoredRejectAll`). */
  decideSuggestions?: (editor: unknown, action: 'accept' | 'reject') => void;
  /** Explicit documented exceptions (counted and audited, never silently dropped). */
  exceptions?: readonly LawException[];
  /** Subset of laws to run (defaults to all applicable laws). */
  laws?: readonly KernelLawId[];
  /** Maximum elapsed ms for any single operation before LAW-TERMINATION fires (default 500ms). */
  maxOpDurationMs?: number;
  /** Max violations to collect per law before moving on (default 25). */
  maxViolationsPerLaw?: number;
  /** Number of randomized Swarm DST cases from createEditorArbitrary (default 16). */
  randomCases?: number;
  /** Steps per randomized Swarm DST case (default 10). */
  randomSteps?: number;
  /** Optional custom application schema passed to createEditor. */
  schema?: Record<string, unknown>;
  /** Deterministic PRNG seed (default 1337). */
  seed?: number;
  /** Whether to run the bounded 2-block exhaustive pair matrix (default true). */
  twoBlockMatrix?: boolean;
}>;
