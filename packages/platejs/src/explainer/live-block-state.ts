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
  type LiveBlockUIElement,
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

/** Latest canonical structural schema version for normalized live block specs. */
export const LIVE_BLOCK_SPEC_SCHEMA_VERSION = 2 as const;

const PRICING_BILLING_STATE_PATH = '/billing';
const PRICING_CANONICAL_ROOT_ORDER = [
  'controls-row',
  'total-metric',
  'separator',
  'tiers-grid',
] as const;

const extractSetStateAction = (
  el: LiveBlockUIElement
): Readonly<{ statePath: string; value: string }> | null => {
  const press = isPlainRecord(el.on) ? el.on.press : undefined;
  const binding = Array.isArray(press)
    ? press.length === 1
      ? press[0]
      : undefined
    : press;

  if (!isPlainRecord(binding) || binding.action !== 'setState') return null;
  if (!isPlainRecord(binding.params)) return null;

  const { statePath, value } = binding.params;
  if (
    typeof statePath !== 'string' ||
    typeof value !== 'string' ||
    value.length === 0
  ) {
    return null;
  }

  return { statePath, value };
};

/**
 * Upgrade legacy persisted live block specs (`schemaVersion < 2`) onto the
 * canonical v2 card and layout hierarchy so persisted documents match fresh
 * presets across Connecting, Synced, Diff, Floating, and mobile views.
 * Specs already at `schemaVersion >= LIVE_BLOCK_SPEC_SCHEMA_VERSION` and
 * non-legacy specs return unchanged without allocation.
 */
export const normalizeLiveBlockSpec = <TSpec extends LiveBlockSpecShape>(
  spec: TSpec
): TSpec => {
  if (
    typeof spec.schemaVersion === 'number' &&
    Number.isFinite(spec.schemaVersion) &&
    spec.schemaVersion >= LIVE_BLOCK_SPEC_SCHEMA_VERSION
  ) {
    return spec;
  }

  const rootEl = spec.elements[spec.root];
  if (!rootEl) return spec;

  const elements: Record<string, LiveBlockUIElement> = { ...spec.elements };
  const removedButtonKeys = new Set<string>();
  let changed = false;

  // 1. Convert legacy billing button stacks into a segmented `Tabs` control.
  for (const [key, el] of Object.entries(spec.elements)) {
    if (el.type !== 'Stack' || !el.children || el.children.length < 2) continue;

    const options: Array<{ label: string; value: string }> = [];
    const seenValues = new Set<string>();
    let sharedStatePath: string | null = null;
    let allBillingButtons = true;

    for (const childKey of el.children) {
      const child = spec.elements[childKey];
      if (!child || child.type !== 'Button') {
        allBillingButtons = false;
        break;
      }

      const label = child.props?.label;
      const action = extractSetStateAction(child);
      if (
        typeof label !== 'string' ||
        label.trim().length === 0 ||
        !action ||
        action.statePath !== PRICING_BILLING_STATE_PATH ||
        seenValues.has(action.value)
      ) {
        allBillingButtons = false;
        break;
      }
      if (sharedStatePath === null) {
        sharedStatePath = action.statePath;
      } else if (sharedStatePath !== action.statePath) {
        allBillingButtons = false;
        break;
      }

      seenValues.add(action.value);
      options.push({ label: label.trim(), value: action.value });
    }

    if (!allBillingButtons || !sharedStatePath || options.length < 2) continue;

    elements[key] = {
      children: [],
      props: {
        options,
        value: { $bindState: sharedStatePath },
      },
      type: 'Tabs',
    };
    changed = true;
    for (const childKey of el.children) {
      removedButtonKeys.add(childKey);
    }
  }

  // 2. Move `total-metric` above `tiers-grid` on legacy pricing root stacks.
  if (rootEl.type === 'Stack' && Array.isArray(rootEl.children)) {
    const { children } = rootEl;
    const controlsIdx = children.indexOf('controls-row');
    const tiersIdx = children.indexOf('tiers-grid');
    const totalIdx = children.indexOf('total-metric');

    if (controlsIdx !== -1 && tiersIdx !== -1 && totalIdx > tiersIdx) {
      const canonicalOrder = children.includes('separator')
        ? [...PRICING_CANONICAL_ROOT_ORDER]
        : ['controls-row', 'total-metric', 'tiers-grid'];
      const canonicalSet = new Set<string>(canonicalOrder);
      const extras = children.filter((childKey) => !canonicalSet.has(childKey));

      elements[spec.root] = {
        ...rootEl,
        children: [...canonicalOrder, ...extras],
      };
      changed = true;
    }
  }

  // 3. Promote tier names stored on `Metric.props.label` up to `Card.props.title`
  // so tier cards always render `CardTitle` above `CardDescription`.
  const isPricingSpec =
    Boolean(spec.elements['tiers-grid']) ||
    (isPlainRecord(spec.state) &&
      typeof spec.state.billing === 'string' &&
      typeof spec.state.selectedTier === 'string');

  if (isPricingSpec) {
    for (const [gridKey, gridEl] of Object.entries(elements)) {
      if (gridEl.type !== 'Grid' || !gridEl.children?.length) continue;
      if (
        gridKey !== 'tiers-grid' &&
        !gridEl.children.every((k) => elements[k]?.type === 'Card')
      ) {
        continue;
      }

      for (const cardKey of gridEl.children) {
        const card = elements[cardKey];
        if (!card || card.type !== 'Card') continue;

        const rawTitle = card.props?.title;
        if (typeof rawTitle === 'string' && rawTitle.trim().length > 0) {
          continue;
        }

        const firstChildKey = card.children?.[0];
        if (!firstChildKey) continue;

        const firstChild = elements[firstChildKey];
        if (!firstChild || firstChild.type !== 'Metric') continue;

        const metricLabel = firstChild.props?.label;
        if (
          typeof metricLabel !== 'string' ||
          metricLabel.trim().length === 0
        ) {
          continue;
        }

        const { label: _promotedLabel, ...restMetricProps } =
          firstChild.props ?? {};

        elements[cardKey] = {
          ...card,
          props: {
            ...card.props,
            title: metricLabel.trim(),
          },
        };
        elements[firstChildKey] = {
          ...firstChild,
          props: restMetricProps,
        };
        changed = true;
      }
    }
  }

  if (!changed) return spec;

  if (removedButtonKeys.size > 0) {
    const referenced = new Set<string>([spec.root]);
    for (const el of Object.values(elements)) {
      for (const childKey of el.children ?? []) {
        referenced.add(childKey);
      }
    }
    for (const orphanKey of removedButtonKeys) {
      if (!referenced.has(orphanKey)) {
        delete elements[orphanKey];
      }
    }
  }

  return {
    ...spec,
    elements,
    schemaVersion: LIVE_BLOCK_SPEC_SCHEMA_VERSION,
  };
};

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

  const sanitized = sanitizeLiveBlockSpecCore(draft, options);

  return sanitized ? normalizeLiveBlockSpec(sanitized) : null;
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

      const sanitized = sanitizeLiveBlockSpecCore(draft, options);

      return sanitized ? normalizeLiveBlockSpec(sanitized) : null;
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
  const sanitized = sanitizeLiveBlockSpecCore(rawSpec, {
    ...options,
    ...(overrideState ? { effectiveState: overrideState } : {}),
  });
  const spec = sanitized ? normalizeLiveBlockSpec(sanitized) : null;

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
