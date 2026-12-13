import { FORBIDDEN_KEYS, isPlainRecord } from './explainer-01';
import { interpolateExplainerLatex } from './explainer-05';
import {
  CANONICAL_INDEX_RE,
  cloneSanitizedValue,
  decodeJsonPointerSegment,
  getLiveBlockStateByPath,
  hasForbiddenKeyDeep,
  isSafeLiveBlockUrl,
  LIVE_BLOCK_COMPUTED_FUNCTIONS,
  type LiveBlockPatch,
  type LiveBlockSpecShape,
  type LiveBlockStateModel,
  type LiveBlockVisibilityEvaluator,
  MAX_LIVE_BLOCK_ARRAY_INDEX,
  MAX_LIVE_BLOCK_BYTES,
  MAX_LIVE_BLOCK_DEPTH,
  MAX_LIVE_BLOCK_NODES,
  MAX_LIVE_BLOCK_REPEAT_ITEMS,
  type SanitizeLiveBlockCoreOptions,
  sanitizeLiveBlockSpecCore,
  sanitizeStatePath,
  toNumber,
} from './live-block-core';

const ALLOWED_PATCH_OPS = new Set(['add', 'remove', 'replace']);

/** Callback applying a single validated RFC 6902 patch onto a spec draft. */
export type LiveBlockSpecPatchApplier<TSpec = LiveBlockSpecShape> = (
  spec: TSpec,
  patch: LiveBlockPatch
) => TSpec;

/** Options configuring pure Markdown and plain-text live block exporters. */
export type LiveBlockExportCoreOptions = SanitizeLiveBlockCoreOptions &
  Readonly<{
    evaluateVisibility: LiveBlockVisibilityEvaluator;
  }>;

/**
 * Validate a decoded RFC 6902 JSON Patch operation before applying it to a
 * detached spec draft. Blocks prototype pollution, sparse arrays, and unsafe ops.
 */
export const sanitizeSpecPatch = (rawPatch: unknown): LiveBlockPatch | null => {
  if (!isPlainRecord(rawPatch)) return null;
  if (typeof rawPatch.op !== 'string' || !ALLOWED_PATCH_OPS.has(rawPatch.op)) {
    return null;
  }
  if (typeof rawPatch.path !== 'string' || !rawPatch.path.startsWith('/')) {
    return null;
  }

  const segments = rawPatch.path.slice(1).split('/');
  if (segments.length === 0 || segments.length > MAX_LIVE_BLOCK_DEPTH) {
    return null;
  }

  for (const rawSeg of segments) {
    const seg = decodeJsonPointerSegment(rawSeg);

    if (seg.length === 0 || FORBIDDEN_KEYS.has(seg)) return null;
    if (seg === 'watch' || seg === 'slots') return null;
    if (/^-?\d+$/.test(seg)) {
      if (!CANONICAL_INDEX_RE.test(seg)) return null;
      const num = Number(seg);
      if (num < 0 || num > MAX_LIVE_BLOCK_ARRAY_INDEX) return null;
    }
  }

  if (rawPatch.from !== undefined) return null;
  if (
    rawPatch.op !== 'remove' &&
    hasForbiddenKeyDeep(rawPatch.value, new Set(), 0)
  ) {
    return null;
  }

  return {
    op: rawPatch.op as 'add' | 'remove' | 'replace',
    path: rawPatch.path,
    ...(rawPatch.op !== 'remove'
      ? { value: cloneSanitizedValue(rawPatch.value) }
      : {}),
  };
};

/**
 * Apply one or more RFC 6902 SpecStream patches to a detached copy of `spec`
 * and re-sanitize the resulting tree. Returns `null` if any patch is unsafe.
 */
export const applySafeLiveBlockSpecPatchesCore = <
  TSpec extends LiveBlockSpecShape,
>(
  spec: TSpec,
  patches: readonly unknown[],
  applySpecPatch: LiveBlockSpecPatchApplier<TSpec>,
  options: SanitizeLiveBlockCoreOptions
): LiveBlockSpecShape | null => {
  let draft = JSON.parse(JSON.stringify(spec)) as TSpec;

  for (const rawPatch of patches) {
    const safePatch = sanitizeSpecPatch(rawPatch);

    if (!safePatch) return null;
    try {
      draft = applySpecPatch(draft, safePatch);
    } catch {
      return null;
    }
  }

  return sanitizeLiveBlockSpecCore(draft, options);
};

/**
 * Stateful progressive SpecStream accumulator for newline-delimited RFC 6902
 * JSON patches. Keeps a bounded detached draft so elements added on one line
 * remain available when a subsequent line attaches them to a parent's
 * `children`, while only ever emitting a fully sanitized spec.
 */
export const createLiveBlockSpecStreamCore = <TSpec extends LiveBlockSpecShape>(
  initialSpec: TSpec,
  applySpecPatch: LiveBlockSpecPatchApplier<TSpec>,
  options: SanitizeLiveBlockCoreOptions
) => {
  let draft = JSON.parse(JSON.stringify(initialSpec)) as TSpec;

  return {
    pushPatch: (rawPatch: unknown): LiveBlockSpecShape | null => {
      const safePatch = sanitizeSpecPatch(rawPatch);

      if (!safePatch) return null;

      try {
        const candidate = applySpecPatch(
          JSON.parse(JSON.stringify(draft)) as TSpec,
          safePatch
        );
        const elementCount = isPlainRecord(candidate.elements)
          ? Object.keys(candidate.elements).length
          : 0;

        if (
          elementCount > MAX_LIVE_BLOCK_NODES ||
          new TextEncoder().encode(JSON.stringify(candidate)).byteLength >
            MAX_LIVE_BLOCK_BYTES
        ) {
          return null;
        }

        draft = candidate;
      } catch {
        return null;
      }

      return sanitizeLiveBlockSpecCore(draft, options);
    },
  };
};

/** Normalize a value before persisting it into a live block CRDT record. */
export const normalizeLiveBlockRecordValue = (value: unknown): unknown => {
  if (value === undefined) return undefined;
  return cloneSanitizedValue(value);
};

/**
 * Pure, immutable, prototype-safe and sparse-index-safe state writer for
 * validated JSON Pointer paths.
 */
export const setLiveBlockStateByPath = (
  root: LiveBlockStateModel,
  rawPath: string,
  value: unknown
): LiveBlockStateModel => {
  const safePath = sanitizeStatePath(rawPath);

  if (!safePath) return root;

  const segments = safePath.slice(1).split('/').map(decodeJsonPointerSegment);

  const assignAt = (current: unknown, depth: number): unknown => {
    const seg = segments[depth];
    if (seg === undefined) return current;
    const isLast = depth === segments.length - 1;

    if (Array.isArray(current)) {
      if (!CANONICAL_INDEX_RE.test(seg)) return current;
      const idx = Number(seg);

      if (idx < 0 || idx > MAX_LIVE_BLOCK_ARRAY_INDEX || idx > current.length) {
        return current;
      }

      const next = [...current];

      next[idx] = isLast ? value : assignAt(current[idx], depth + 1);

      return next;
    }

    const base: Record<string, unknown> = isPlainRecord(current)
      ? { ...current }
      : {};

    if (FORBIDDEN_KEYS.has(seg)) return base;

    base[seg] = isLast ? value : assignAt(base[seg], depth + 1);

    return base;
  };

  return assignAt(root, 0) as LiveBlockStateModel;
};

/**
 * Overlay flattened JSON Pointer keys (`"/billing"`, `"/items/0/status"`) from
 * a CRDT state record onto a detached copy of `spec.state`, honoring `stateVersion`.
 */
export const mergeLiveBlockState = (
  baseState: LiveBlockStateModel | undefined,
  record: Readonly<Record<string, unknown>> | undefined,
  stateVersion = 1
): LiveBlockStateModel => {
  let merged: LiveBlockStateModel = baseState
    ? (cloneSanitizedValue(baseState) as LiveBlockStateModel)
    : {};

  if (!record || !isPlainRecord(record)) return merged;

  const recordVersion =
    typeof record.$v === 'number' && Number.isFinite(record.$v) ? record.$v : 1;

  if (stateVersion > 1 && recordVersion !== stateVersion) {
    return merged;
  }

  const keys = Object.keys(record).toSorted((left, right) =>
    left.localeCompare(right)
  );

  for (const key of keys) {
    if (key === '$v') continue;
    const safePath = sanitizeStatePath(key);

    if (!safePath) continue;
    const value = cloneSanitizedValue(record[key]);

    if (value === undefined) continue;
    merged = setLiveBlockStateByPath(merged, safePath, value);
  }

  return merged;
};

/** Deterministic Markdown exporter honoring cycle, depth, and expanded-node bounds. */
export const liveBlockSpecToMarkdownCore = (
  rawSpec: unknown,
  options: LiveBlockExportCoreOptions,
  overrideState?: LiveBlockStateModel
): string => {
  const spec = sanitizeLiveBlockSpecCore(rawSpec, {
    ...options,
    ...(overrideState ? { effectiveState: overrideState } : {}),
  });

  if (!spec) return '';

  const readPath = options.getByPath ?? getLiveBlockStateByPath;
  const stateModel = overrideState ?? spec.state ?? {};
  const lines: string[] = [];

  if (spec.title) {
    lines.push(`### ${spec.title}`);
  }
  if (spec.subtitle) {
    lines.push(spec.subtitle);
  }

  const visited = new Set<string>();
  let count = 0;

  const walk = (
    key: string,
    depth: number,
    repeatItem?: unknown,
    repeatIndex?: number
  ) => {
    if (depth > MAX_LIVE_BLOCK_DEPTH || count >= MAX_LIVE_BLOCK_NODES) return;
    if (visited.has(key)) return;

    const el = spec.elements[key];
    if (!el) return;

    const ctx = {
      functions: LIVE_BLOCK_COMPUTED_FUNCTIONS,
      repeatIndex,
      repeatItem,
      stateModel,
    };

    if (
      el.visible !== undefined &&
      !options.evaluateVisibility(el.visible, ctx)
    ) {
      return;
    }

    count += 1;
    const props = options.resolveElementProps(el.props ?? {}, ctx);

    switch (el.type) {
      case 'Heading': {
        if (typeof props.text === 'string' && props.text.trim()) {
          lines.push(`#### ${props.text.trim()}`);
        }
        break;
      }
      case 'Text': {
        if (typeof props.content === 'string' && props.content.trim()) {
          lines.push(props.content.trim());
        }
        break;
      }
      case 'Metric': {
        const scalarVal =
          typeof props.value === 'string' ||
          typeof props.value === 'number' ||
          typeof props.value === 'boolean'
            ? String(props.value)
            : '';
        const caption =
          typeof props.caption === 'string' && props.caption
            ? ` (${props.caption})`
            : '';
        if (typeof props.label === 'string' && props.label) {
          lines.push(`- **${props.label}:** ${scalarVal}${caption}`);
        } else if (scalarVal) {
          lines.push(`- ${scalarVal}${caption}`);
        }
        break;
      }
      case 'Progress': {
        const val = toNumber(props.value, 0);
        const label =
          typeof props.label === 'string' && props.label
            ? props.label
            : 'Progress';

        lines.push(`- ${label}: ${val}%`);
        break;
      }
      case 'Link': {
        if (
          typeof props.label === 'string' &&
          typeof props.href === 'string' &&
          isSafeLiveBlockUrl(props.href, 'navigation')
        ) {
          lines.push(`[${props.label}](${props.href})`);
        }
        break;
      }
      case 'Badge': {
        if (typeof props.label === 'string' && props.label.trim()) {
          lines.push(`\`${props.label.trim()}\``);
        }
        break;
      }
      case 'Card':
      case 'CardHeader': {
        if (typeof props.title === 'string' && props.title.trim()) {
          lines.push(`**${props.title.trim()}**`);
        }
        if (typeof props.description === 'string' && props.description.trim()) {
          lines.push(props.description.trim());
        }
        break;
      }
      case 'Slider': {
        const label =
          typeof props.label === 'string' && props.label
            ? props.label
            : 'Slider';
        const val = toNumber(props.value, toNumber(props.min, 0));
        const unit = typeof props.unit === 'string' ? props.unit : '';
        lines.push(`- ${label}: ${val}${unit}`);
        break;
      }
      case 'Formula': {
        const check = interpolateExplainerLatex(
          props.latex,
          isPlainRecord(props.params) ? props.params : undefined
        );
        if (check.ok && check.latex.trim()) {
          const prefix =
            typeof props.label === 'string' && props.label.trim()
              ? `${props.label.trim()}: `
              : '';
          lines.push(`${prefix}$$${check.latex.trim()}$$`);
        }
        break;
      }
      case 'Chart': {
        if (typeof props.title === 'string' && props.title.trim()) {
          lines.push(`**${props.title.trim()}**`);
        }
        if (Array.isArray(props.data)) {
          for (const item of props.data.slice(0, 20)) {
            if (!isPlainRecord(item)) continue;
            const label = typeof item.label === 'string' ? item.label : '';
            const val =
              typeof item.display === 'string'
                ? item.display
                : typeof item.value === 'number'
                  ? String(item.value)
                  : '';
            if (label) lines.push(`- ${label}: ${val}`);
          }
        }
        break;
      }
      case 'Diagram': {
        if (typeof props.title === 'string' && props.title.trim()) {
          lines.push(`**${props.title.trim()}**`);
        }
        if (typeof props.source === 'string' && props.source.trim()) {
          lines.push(`\`\`\`mermaid\n${props.source.trim()}\n\`\`\``);
        }
        break;
      }
      default: {
        break;
      }
    }

    visited.add(key);

    if (typeof el.repeat?.statePath === 'string') {
      const items = readPath(stateModel, el.repeat.statePath);

      if (Array.isArray(items)) {
        const capped = items.slice(0, MAX_LIVE_BLOCK_REPEAT_ITEMS);

        for (let i = 0; i < capped.length; i += 1) {
          for (const childKey of el.children ?? []) {
            walk(childKey, depth + 1, capped[i], i);
          }
        }
      }
    } else {
      for (const childKey of el.children ?? []) {
        walk(childKey, depth + 1, repeatItem, repeatIndex);
      }
    }

    visited.delete(key);
  };

  walk(spec.root, 0);

  return lines.join('\n\n').trim();
};

/** Deterministic plain-text exporter for search, clipboard, and `/llms.txt`. */
export const liveBlockSpecToPlainTextCore = (
  rawSpec: unknown,
  options: LiveBlockExportCoreOptions,
  overrideState?: LiveBlockStateModel
): string =>
  liveBlockSpecToMarkdownCore(rawSpec, options, overrideState)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
