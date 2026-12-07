import {
  type CompiledGuardrailRule,
  type CompiledGuardrailRulepack,
  type EvaluateGuardrailTextOptions,
  type GuardrailFix,
  type GuardrailMatch,
  LATIN_OR_DIGIT_RE,
  MAX_DOCUMENT_DEPTH,
  type NormalizedTextMap,
  normalizePhraseSimple,
  normalizeTextWithOffsetMap,
  SEVERITY_RANK,
} from './guardrails-01';
import {
  crossesVoidNormalized,
  detectDlpSpans,
  findPhraseSpans,
  isClusterBoundarySafe,
  isPureNonLatinToken,
  ruleMatchesScope,
} from './guardrails-02';

function matchesAnyException(
  normalizedText: string,
  start: number,
  end: number,
  exceptions: readonly string[]
): boolean {
  if (exceptions.length === 0) return false;
  const matched = normalizedText.slice(start, end);
  for (const exc of exceptions) {
    if (matched === exc) return true;
    const searchStart = Math.max(0, start - exc.length);
    const searchEnd = Math.min(normalizedText.length, end + exc.length);
    const windowSlice = normalizedText.slice(searchStart, searchEnd);
    let pos = windowSlice.indexOf(exc);
    while (pos !== -1) {
      const absStart = searchStart + pos;
      const absEnd = absStart + exc.length;
      if (absStart <= start && absEnd >= end) return true;
      pos = windowSlice.indexOf(exc, pos + 1);
    }
  }
  return false;
}

/**
 * Check whether any of a rule's required disclosure phrases appear in the
 * normalized text.
 */
export function hasDisclosureInText(
  normalizedText: string,
  disclosures: readonly string[]
): boolean {
  for (const disclosure of disclosures) {
    if (findPhraseSpans(normalizedText, disclosure, false).length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluate a single text block against a compiled `GuardrailRulepack`.
 */
export function evaluateGuardrailText(
  compiled: CompiledGuardrailRulepack,
  rawText: string,
  options?: EvaluateGuardrailTextOptions
): readonly GuardrailMatch[] {
  if (!rawText) return [];

  const isCodeBlock = Boolean(options?.isCodeBlock);
  const satisfiedDocs = options?.satisfiedDocumentDisclosures;
  const map = normalizeTextWithOffsetMap(rawText);
  const { bidiReversedSegments, chars, normalized, voidOffsets } = map;

  const results: GuardrailMatch[] = [];
  const seenKey = new Set<string>();

  const pushMatch = (
    rule: CompiledGuardrailRule,
    rawStart: number,
    rawEnd: number,
    normalizedText: string,
    fixSafe: boolean,
    fixes: readonly GuardrailFix[]
  ) => {
    if (rawStart < 0 || rawEnd <= rawStart || rawEnd > rawText.length) return;
    const dedupeKey = `${rule.id}:${rawStart}:${rawEnd}`;
    if (seenKey.has(dedupeKey)) return;
    if (
      !fixSafe &&
      fixes.length === 0 &&
      results.some(
        (existing) =>
          existing.ruleId === rule.id &&
          existing.normalizedText === normalizedText &&
          existing.start < rawEnd &&
          rawStart < existing.end
      )
    ) {
      return;
    }
    seenKey.add(dedupeKey);

    results.push({
      category: rule.category,
      dismissable: rule.dismissable,
      end: rawEnd,
      enforcement: rule.enforcement,
      fixSafe,
      fixes: fixSafe ? fixes : [],
      matchedText: rawText.slice(rawStart, rawEnd),
      message: rule.message,
      normalizedText,
      ruleId: rule.id,
      severity: rule.severity,
      start: rawStart,
    });
  };

  let casePreservingMap: NormalizedTextMap | null = null;
  const getCasePreservingMap = (): NormalizedTextMap => {
    if (!casePreservingMap) {
      casePreservingMap = normalizeTextWithOffsetMap(rawText, {
        preserveCase: true,
      });
    }
    return casePreservingMap;
  };

  for (const rule of compiled.rules) {
    if (!ruleMatchesScope(rule.scope, isCodeBlock)) continue;

    if (rule.kind === 'term') {
      const activeMap = rule.caseSensitive ? getCasePreservingMap() : map;
      const activeNorm = activeMap.normalized;
      const activeChars = activeMap.chars;
      const activeVoids = activeMap.voidOffsets;

      for (const term of rule.terms) {
        const needle = rule.caseSensitive
          ? normalizePhraseSimple(term.raw, true)
          : term.normalized;
        const termUsesLatin = LATIN_OR_DIGIT_RE.test(
          term.raw.normalize('NFKD')
        );

        for (const hit of findPhraseSpans(activeNorm, needle, rule.wholeWord)) {
          if (crossesVoidNormalized(activeVoids, hit.start, hit.end)) continue;
          if (
            matchesAnyException(
              activeNorm.toLowerCase(),
              hit.start,
              hit.end,
              rule.exceptions
            )
          ) {
            continue;
          }
          // Prevent pure non-Latin prose (e.g. Russian "сор") from spamming advisory
          // Latin style rules, while keeping blocking rules strict against full
          // homoglyph substitution and keeping explicit non-Latin rules active.
          if (
            rule.wholeWord &&
            rule.enforcement === 'advisory' &&
            termUsesLatin &&
            isPureNonLatinToken(activeChars, hit.start, hit.end)
          ) {
            continue;
          }
          const { rawStart } = activeChars[hit.start];
          const { rawEnd } = activeChars[hit.end - 1];
          const fixSafe = isClusterBoundarySafe(
            activeChars,
            hit.start,
            hit.end
          );
          pushMatch(
            rule,
            rawStart,
            rawEnd,
            activeNorm.slice(hit.start, hit.end),
            fixSafe,
            rule.fixes
          );
        }

        // Also scan visual-reversed bidi override spans for non-advisory terms.
        if (rule.enforcement !== 'advisory') {
          for (const seg of activeMap.bidiReversedSegments) {
            for (const hit of findPhraseSpans(
              seg.normalized,
              needle,
              rule.wholeWord
            )) {
              if (
                matchesAnyException(
                  seg.normalized.toLowerCase(),
                  hit.start,
                  hit.end,
                  rule.exceptions
                )
              ) {
                continue;
              }
              pushMatch(
                rule,
                seg.rawStart,
                seg.rawEnd,
                seg.normalized.slice(hit.start, hit.end),
                false,
                []
              );
            }
          }
        }
      }
      continue;
    }

    if (rule.kind === 'banned-claim') {
      if (rule.disclosures.length > 0) {
        if (
          rule.disclosureScope === 'document' &&
          satisfiedDocs?.has(rule.id)
        ) {
          continue;
        }
        if (hasDisclosureInText(normalized, rule.disclosures)) {
          continue;
        }
      }

      for (const phrase of rule.phrases) {
        for (const hit of findPhraseSpans(
          normalized,
          phrase.normalized,
          true
        )) {
          if (crossesVoidNormalized(voidOffsets, hit.start, hit.end)) continue;
          if (
            matchesAnyException(normalized, hit.start, hit.end, rule.exceptions)
          ) {
            continue;
          }
          const { rawStart } = chars[hit.start];
          const { rawEnd } = chars[hit.end - 1];
          const fixSafe = isClusterBoundarySafe(chars, hit.start, hit.end);
          pushMatch(
            rule,
            rawStart,
            rawEnd,
            normalized.slice(hit.start, hit.end),
            fixSafe,
            rule.fixes
          );
        }

        for (const seg of bidiReversedSegments) {
          for (const hit of findPhraseSpans(
            seg.normalized,
            phrase.normalized,
            true
          )) {
            if (
              matchesAnyException(
                seg.normalized,
                hit.start,
                hit.end,
                rule.exceptions
              )
            ) {
              continue;
            }
            pushMatch(
              rule,
              seg.rawStart,
              seg.rawEnd,
              seg.normalized.slice(hit.start, hit.end),
              false,
              []
            );
          }
        }
      }
      continue;
    }

    if (rule.kind === 'dlp') {
      const fix: readonly GuardrailFix[] = [
        { label: 'Redact', text: rule.redactionText },
      ];
      for (const hit of detectDlpSpans(
        rule.detector,
        normalized,
        rule.requireContext,
        rule.contextWindowChars
      )) {
        if (crossesVoidNormalized(voidOffsets, hit.start, hit.end)) continue;
        const { rawStart } = chars[hit.start];
        const { rawEnd } = chars[hit.end - 1];
        const fixSafe = isClusterBoundarySafe(chars, hit.start, hit.end);
        pushMatch(
          rule,
          rawStart,
          rawEnd,
          normalized.slice(hit.start, hit.end),
          fixSafe,
          fix
        );
      }

      for (const seg of bidiReversedSegments) {
        for (const hit of detectDlpSpans(
          rule.detector,
          seg.normalized,
          rule.requireContext,
          rule.contextWindowChars
        )) {
          pushMatch(
            rule,
            seg.rawStart,
            seg.rawEnd,
            seg.normalized.slice(hit.start, hit.end),
            false,
            []
          );
        }
      }
    }
  }

  results.sort(
    (a, b) =>
      a.start - b.start ||
      a.end - b.end ||
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      a.ruleId.localeCompare(b.ruleId)
  );

  return results;
}

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return isPlainRecord(node) && typeof node.text === 'string';
}

export function isElementNode(
  node: unknown
): node is Record<string, unknown> & { children: readonly unknown[] } {
  return isPlainRecord(node) && Array.isArray(node.children);
}

const KNOWN_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'audio',
  'blockquote',
  'callout',
  'code_block',
  'code_line',
  'codeBlock',
  'codeLine',
  'column',
  'column_group',
  'equation',
  'excalidraw',
  'file',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'image',
  'img',
  'li',
  'lic',
  'media_embed',
  'ol',
  'p',
  'paragraph',
  'slide',
  'table',
  'td',
  'th',
  'toc',
  'toggle',
  'tr',
  'ul',
  'video',
]);

const KNOWN_LEAF_BLOCK_TYPES: ReadonlySet<string> = new Set([
  'code_line',
  'codeLine',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'lic',
  'p',
  'paragraph',
]);

const KNOWN_INLINE_TYPES: ReadonlySet<string> = new Set([
  'a',
  'comment',
  'date',
  'emoji',
  'footnote',
  'footnote_reference',
  'inline',
  'inline_equation',
  'kbd',
  'link',
  'mark',
  'mention',
  'reference',
  'span',
  'suggestion',
]);

function hasDirectInlineContent(
  children: readonly unknown[],
  inlineVoidTypes: ReadonlySet<string>,
  parentType?: string
): boolean {
  let hasNonEmptyElement = false;
  let hasKnownBlockChild = false;
  let hasKnownInlineChild = false;

  for (const child of children) {
    if (isTextLeaf(child)) return true;
    if (isElementNode(child)) {
      hasNonEmptyElement = true;
      const type = typeof child.type === 'string' ? child.type : '';
      if (inlineVoidTypes.has(type)) return true;
      if (KNOWN_BLOCK_TYPES.has(type)) {
        hasKnownBlockChild = true;
      } else if (KNOWN_INLINE_TYPES.has(type)) {
        hasKnownInlineChild = true;
      }
    }
  }

  if (hasKnownInlineChild && !hasKnownBlockChild) {
    return true;
  }

  if (
    parentType !== undefined &&
    KNOWN_LEAF_BLOCK_TYPES.has(parentType) &&
    hasNonEmptyElement &&
    !hasKnownBlockChild
  ) {
    return true;
  }

  return false;
}

function projectElementText(
  children: readonly unknown[],
  inlineVoidTypes: ReadonlySet<string>,
  depth = 0
): string {
  if (depth > MAX_DOCUMENT_DEPTH) return '';
  const chunks: string[] = [];
  for (const child of children) {
    if (typeof child === 'string') {
      chunks.push(child);
      continue;
    }
    if (isTextLeaf(child)) {
      chunks.push(child.text);
      continue;
    }
    if (!isElementNode(child)) continue;
    const type = typeof child.type === 'string' ? child.type : '';
    if (inlineVoidTypes.has(type)) {
      chunks.push('\uFFFC');
      continue;
    }
    const inner = projectElementText(
      child.children,
      inlineVoidTypes,
      depth + 1
    );
    if (KNOWN_BLOCK_TYPES.has(type)) {
      chunks.push('\uFFFC', inner, '\uFFFC');
    } else {
      chunks.push(inner);
    }
  }
  return chunks.join('');
}

export type ExtractedFragment = Readonly<{
  blockId?: string;
  blockIndex?: number;
  blockPath?: string;
  isCodeBlock: boolean;
  location: 'block' | 'caption' | 'metadata' | 'record';
  propName?: string;
  recordSet?: string;
  root: string;
  text: string;
}>;

function walkInlineMetadataProps(
  children: readonly unknown[],
  root: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth: number,
  blockId?: string,
  blockIndex?: number,
  locationOverride?: 'caption' | 'record',
  recordSet?: string,
  blockPath?: string
): void {
  if (depth > MAX_DOCUMENT_DEPTH) return;
  for (const child of children) {
    if (!isPlainRecord(child) || isTextLeaf(child)) continue;
    for (const [key, value] of Object.entries(child)) {
      if (key === 'children' || key === 'id' || key === 'type') continue;
      if (key === 'caption' && Array.isArray(value)) {
        collectNodeFragments(
          value,
          root,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          out,
          depth + 1,
          'caption',
          recordSet,
          blockPath ? `${blockPath}:caption` : 'caption'
        );
        continue;
      }
      if (
        metadataProps.has(key) &&
        typeof value === 'string' &&
        value.length > 0
      ) {
        out.push({
          ...(blockId ? { blockId } : {}),
          ...(blockIndex !== undefined ? { blockIndex } : {}),
          ...(blockPath ? { blockPath } : {}),
          isCodeBlock: false,
          location: locationOverride ?? 'metadata',
          propName: key,
          ...(recordSet ? { recordSet } : {}),
          root,
          text: value,
        });
      }
    }
    if (Array.isArray(child.children)) {
      walkInlineMetadataProps(
        child.children,
        root,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        blockId,
        blockIndex,
        locationOverride,
        recordSet,
        blockPath
      );
    }
  }
}

export function collectNodeFragments(
  nodes: readonly unknown[],
  root: string,
  codeBlockTypes: ReadonlySet<string>,
  inlineVoidTypes: ReadonlySet<string>,
  metadataProps: ReadonlySet<string>,
  out: ExtractedFragment[],
  depth = 0,
  locationOverride?: 'caption' | 'record',
  recordSet?: string,
  pathPrefix = '',
  insideCodeBlock = false
): void {
  if (depth > MAX_DOCUMENT_DEPTH) return;

  // If the node array itself holds inline content (e.g., top-level inline leaves
  // in an AI draft fragment or rich-text comment slice), project it contiguously
  // so inline formatting or custom inline wrappers never fragment matches.
  if (hasDirectInlineContent(nodes, inlineVoidTypes)) {
    const text = projectElementText(nodes, inlineVoidTypes, depth);
    const resolvedPath = pathPrefix || '0';
    if (text.length > 0) {
      out.push({
        blockIndex: 0,
        blockPath: resolvedPath,
        isCodeBlock: insideCodeBlock,
        location: locationOverride ?? 'block',
        ...(recordSet ? { recordSet } : {}),
        root,
        text,
      });
    }
    walkInlineMetadataProps(
      nodes,
      root,
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      out,
      depth + 1,
      undefined,
      0,
      locationOverride,
      recordSet,
      resolvedPath
    );
    return;
  }

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const currentPath = pathPrefix ? `${pathPrefix}.${index}` : String(index);
    if (typeof node === 'string') {
      if (node.length > 0) {
        out.push({
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock: insideCodeBlock,
          location: locationOverride ?? 'block',
          ...(recordSet ? { recordSet } : {}),
          root,
          text: node,
        });
      }
      continue;
    }
    if (!isElementNode(node)) continue;

    const blockId = typeof node.id === 'string' ? node.id : undefined;
    const type = typeof node.type === 'string' ? node.type : '';
    const isCodeBlock = insideCodeBlock || codeBlockTypes.has(type);

    // Scan element string metadata props and rich-text caption node arrays.
    for (const [key, value] of Object.entries(node)) {
      if (key === 'children' || key === 'id' || key === 'type') continue;
      if (key === 'caption' && Array.isArray(value)) {
        collectNodeFragments(
          value,
          root,
          codeBlockTypes,
          inlineVoidTypes,
          metadataProps,
          out,
          depth + 1,
          'caption',
          recordSet,
          `${currentPath}:caption`
        );
        continue;
      }
      if (
        metadataProps.has(key) &&
        typeof value === 'string' &&
        value.length > 0
      ) {
        out.push({
          ...(blockId ? { blockId } : {}),
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock: false,
          location: locationOverride ?? 'metadata',
          propName: key,
          ...(recordSet ? { recordSet } : {}),
          root,
          text: value,
        });
      }
    }

    // In Slate/Plate, any element whose children contain inline leaves/elements
    // (or a known text block holding non-block inline wrappers) is a text block.
    if (hasDirectInlineContent(node.children, inlineVoidTypes, type)) {
      const text = projectElementText(
        node.children,
        inlineVoidTypes,
        depth + 1
      );
      if (text.length > 0) {
        out.push({
          ...(blockId ? { blockId } : {}),
          blockIndex: index,
          blockPath: currentPath,
          isCodeBlock,
          location: locationOverride ?? 'block',
          ...(recordSet ? { recordSet } : {}),
          root,
          text,
        });
      }
      walkInlineMetadataProps(
        node.children,
        root,
        codeBlockTypes,
        inlineVoidTypes,
        metadataProps,
        out,
        depth + 1,
        blockId,
        index,
        locationOverride,
        recordSet,
        currentPath
      );
      continue;
    }

    collectNodeFragments(
      node.children,
      root,
      codeBlockTypes,
      inlineVoidTypes,
      metadataProps,
      out,
      depth + 1,
      locationOverride,
      recordSet,
      currentPath,
      isCodeBlock
    );
  }
}
