import type { EditorSchema, Json, NodeSchema } from 'platejs/core';

import {
  canTargetMatchElement,
  type ElementMeta,
  isRecord,
  type RawPluginElementDraft,
  resolveSourceElementType,
  stringArray,
} from './properties';
import type {
  EditorSchemaContractContentProgram,
  EditorSchemaContractContentRoot,
  EditorSchemaContractElement,
  EditorSchemaContractElementBehavior,
  EditorSchemaContractProperty,
} from './types';

interface ParsedContentExpression {
  readonly allowBlocks: boolean;
  readonly allowInline: boolean;
  readonly allowText: boolean;
  readonly explicitTokens: readonly string[];
  readonly max: number | null;
  readonly min: number | null;
}

function parseContentExpression(raw: string): ParsedContentExpression {
  const trimmed = raw.trim();
  let allowBlocks = false;
  let allowInline = false;
  let allowText = false;
  const explicitTokens: string[] = [];
  for (const token of trimmed.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? []) {
    if (token === 'block') allowBlocks = true;
    else if (token === 'inline') allowInline = true;
    else if (token === 'text') allowText = true;
    else explicitTokens.push(token);
  }
  const rangeMatch = /\{(\d+)(?:,(\d*))?\}$/.exec(trimmed);
  let min: number | null = null;
  let max: number | null = null;
  if (rangeMatch) {
    min = Number(rangeMatch[1]);
    if (rangeMatch[2] === undefined) max = min;
    else if (rangeMatch[2].length > 0) max = Number(rangeMatch[2]);
  } else if (trimmed.endsWith('+')) {
    min = 1;
  } else if (trimmed.endsWith('?')) {
    min = 0;
    max = 1;
  } else if (trimmed.endsWith('*')) {
    min = 0;
  }
  return { allowBlocks, allowInline, allowText, explicitTokens, max, min };
}

export interface ContentCompileEnv {
  readonly allElementTypes: readonly string[];
  readonly blockElementTypes: readonly string[];
  readonly groupsMap: ReadonlyMap<string, readonly string[]>;
  readonly unknownPolicy: 'preserve' | 'reject';
}

interface AllowedResult {
  readonly allowedElementTypes: string[];
  readonly allowsText: boolean;
  readonly allowsUnknownElements: boolean;
}

const allowResult = (
  allowedElementTypes: string[] = [],
  allowsText = false,
  allowsUnknownElements = false
): AllowedResult => ({
  allowedElementTypes,
  allowsText,
  allowsUnknownElements,
});

function evaluateContentAllowed(
  rule: unknown,
  env: ContentCompileEnv
): AllowedResult {
  if (!isRecord(rule) || typeof rule.kind !== 'string') {
    return allowResult([], true);
  }
  switch (rule.kind) {
    case 'text': {
      return allowResult([], true);
    }
    case 'type': {
      return allowResult(typeof rule.type === 'string' ? [rule.type] : []);
    }
    case 'types': {
      return allowResult(stringArray(rule.types));
    }
    case 'element': {
      const t =
        typeof rule.type === 'string'
          ? rule.type
          : Array.isArray(rule.args)
            ? resolveSourceElementType(rule.args[0])
            : '';
      return allowResult(t ? [t] : []);
    }
    case 'elements': {
      const list = Array.isArray(rule.elements)
        ? stringArray(rule.elements)
        : stringArray(rule.types);
      return allowResult(list);
    }
    case 'group': {
      const groupName = typeof rule.group === 'string' ? rule.group : '';
      return allowResult(
        [...(env.groupsMap.get(groupName) ?? [])],
        false,
        Boolean(rule.open === true && env.unknownPolicy === 'preserve')
      );
    }
    case 'openBlocks': {
      return allowResult(
        [...env.blockElementTypes],
        false,
        env.unknownPolicy === 'preserve'
      );
    }
    case 'any': {
      const subRules = Array.isArray(rule.rules)
        ? rule.rules
        : Array.isArray(rule.args)
          ? rule.args
          : [];
      const types = new Set<string>();
      let allowsText = false;
      let allowsUnknownElements = false;
      for (const sub of subRules) {
        const inner = isRecord(sub) && 'allowed' in sub ? sub.allowed : sub;
        const res = evaluateContentAllowed(inner, env);
        for (const t of res.allowedElementTypes) types.add(t);
        if (res.allowsText) allowsText = true;
        if (res.allowsUnknownElements) allowsUnknownElements = true;
      }
      return allowResult([...types].sort(), allowsText, allowsUnknownElements);
    }
    case 'all': {
      const subRules = Array.isArray(rule.rules)
        ? rule.rules
        : Array.isArray(rule.args)
          ? rule.args
          : [];
      let acc: AllowedResult | null = null;
      for (const sub of subRules) {
        const inner = isRecord(sub) && 'allowed' in sub ? sub.allowed : sub;
        const res = evaluateContentAllowed(inner, env);
        if (!acc) {
          acc = res;
        } else {
          const set = new Set(res.allowedElementTypes);
          acc = allowResult(
            acc.allowedElementTypes.filter((t) => set.has(t)),
            acc.allowsText && res.allowsText,
            acc.allowsUnknownElements && res.allowsUnknownElements
          );
        }
      }
      return acc ?? allowResult();
    }
    case 'not': {
      const inner = isRecord(rule.rule)
        ? rule.rule
        : Array.isArray(rule.args)
          ? rule.args[0]
          : null;
      const excluded = evaluateContentAllowed(
        isRecord(inner) && 'allowed' in inner ? inner.allowed : inner,
        env
      );
      const excludedSet = new Set(excluded.allowedElementTypes);
      return allowResult(
        env.allElementTypes.filter((t) => !excludedSet.has(t)),
        !excluded.allowsText
      );
    }
    case 'never': {
      return allowResult();
    }
    default: {
      return allowResult([], true);
    }
  }
}

function compileDefaultPlan(
  rawDefault: unknown,
  allowedElementTypes: readonly string[],
  allowsText: boolean
): EditorSchemaContractContentProgram['defaultPlan'] {
  if (rawDefault === 'text') return { kind: 'text' };
  if (isRecord(rawDefault) && typeof rawDefault.type === 'string') {
    const props = isRecord(rawDefault.properties)
      ? (rawDefault.properties as Readonly<Record<string, Json>>)
      : undefined;
    return {
      kind: 'element',
      ...(props ? { properties: props } : {}),
      type: rawDefault.type,
    };
  }
  if (allowsText) return { kind: 'text' };
  if (allowedElementTypes.length > 0) {
    return { kind: 'element', type: allowedElementTypes[0] };
  }
  return null;
}

export function compileContentProgram(
  rawContent: unknown,
  env: ContentCompileEnv,
  _node?: NodeSchema
): EditorSchemaContractContentProgram {
  const slots = isRecord(rawContent) ? rawContent.prefix : undefined;
  const rawPrefix = Array.isArray(slots)
    ? slots
        .map((slot) => {
          if (!isRecord(slot)) return null;
          const type =
            typeof slot.type === 'string'
              ? slot.type
              : resolveSourceElementType(slot.element);
          if (!type) return null;
          const properties = isRecord(slot.properties)
            ? (slot.properties as Readonly<Record<string, Json>>)
            : {};
          return { properties, type };
        })
        .filter(
          (
            slot
          ): slot is {
            properties: Readonly<Record<string, Json>>;
            type: string;
          } => slot !== null
        )
    : undefined;

  if (typeof rawContent === 'string') {
    const trimmed = rawContent.trim();
    if (
      (!rawPrefix || rawPrefix.length === 0) &&
      !trimmed.includes('|') &&
      !trimmed.includes('(') &&
      !trimmed.includes(')')
    ) {
      const parts = trimmed.split(/\s+/);
      const inferredPrefix: Array<{
        properties: Readonly<Record<string, Json>>;
        type: string;
      }> = [];
      let idx = 0;
      while (
        idx < parts.length - 1 &&
        /^[A-Za-z_][A-Za-z0-9_-]*$/.test(parts[idx]) &&
        parts[idx] !== 'block' &&
        parts[idx] !== 'inline' &&
        parts[idx] !== 'text' &&
        env.allElementTypes.includes(parts[idx])
      ) {
        inferredPrefix.push({ properties: {}, type: parts[idx] });
        idx += 1;
      }
      if (inferredPrefix.length > 0) {
        const remainderExpr = parts.slice(idx).join(' ');
        const remainder = compileContentProgram(remainderExpr, env);
        const allowed = new Set<string>(remainder.allowedElementTypes);
        for (const slot of inferredPrefix) allowed.add(slot.type);
        const allowedElementTypes = [...allowed].sort();
        return {
          allowedElementTypes,
          allowsText: remainder.allowsText,
          allowsUnknownElements: remainder.allowsUnknownElements,
          defaultPlan: remainder.defaultPlan,
          expression: rawContent,
          max:
            remainder.max === null
              ? null
              : inferredPrefix.length + remainder.max,
          min: inferredPrefix.length + remainder.min,
          prefix: inferredPrefix,
          remainder,
        };
      }
    }
    const rule = parseContentExpression(rawContent);
    const allowed = new Set<string>();
    if (rule.allowBlocks) {
      for (const type of env.blockElementTypes) allowed.add(type);
    }
    if (rule.allowInline) {
      for (const type of env.groupsMap.get('inline') ?? []) allowed.add(type);
    }
    for (const token of rule.explicitTokens) {
      if (env.allElementTypes.includes(token)) allowed.add(token);
      for (const type of env.groupsMap.get(token) ?? []) allowed.add(type);
    }
    const allowedElementTypes = [...allowed].sort();
    const defaultType = allowed.has('paragraph') ? 'paragraph' : undefined;
    const program = {
      allowedElementTypes,
      allowsText: rule.allowText,
      allowsUnknownElements: false,
      defaultPlan: compileDefaultPlan(
        defaultType && allowed.has(defaultType) && !rule.allowText
          ? { type: defaultType }
          : undefined,
        allowedElementTypes,
        rule.allowText
      ),
      expression: rawContent,
      max: rule.max ?? null,
      min: rule.min ?? (rawContent.trimEnd().endsWith('+') ? 1 : 0),
    };
    return rawPrefix?.length
      ? { ...program, prefix: rawPrefix, remainder: program }
      : program;
  }
  if (!isRecord(rawContent)) {
    return {
      allowedElementTypes: [],
      allowsText: true,
      allowsUnknownElements: false,
      defaultPlan: { kind: 'text' },
      max: null,
      min: 0,
    };
  }

  const compiledRemainder =
    rawPrefix && rawPrefix.length > 0 && rawContent.remainder !== undefined
      ? compileContentProgram(rawContent.remainder, env)
      : undefined;

  const allowedSource =
    'allowed' in rawContent ? rawContent.allowed : rawContent;
  const evaluated = evaluateContentAllowed(allowedSource, env);
  const allowedElementTypes = [
    ...new Set(evaluated.allowedElementTypes),
  ].sort();
  const min =
    typeof rawContent.min === 'number' && Number.isSafeInteger(rawContent.min)
      ? rawContent.min
      : 0;
  const max =
    typeof rawContent.max === 'number' && Number.isSafeInteger(rawContent.max)
      ? rawContent.max
      : null;

  return {
    allowedElementTypes,
    allowsText: evaluated.allowsText,
    allowsUnknownElements: evaluated.allowsUnknownElements,
    defaultPlan: compileDefaultPlan(
      rawContent.default,
      allowedElementTypes,
      evaluated.allowsText
    ),
    max,
    min,
    ...(rawPrefix && rawPrefix.length > 0 ? { prefix: rawPrefix } : {}),
    ...(compiledRemainder ? { remainder: compiledRemainder } : {}),
  };
}

export function compileElementContracts(opts: {
  readonly compileEnv: ContentCompileEnv;
  readonly compiledSchema: EditorSchema;
  readonly elementDrafts: readonly RawPluginElementDraft[];
  readonly elementMaterializedIds: ReadonlyMap<string, string[]>;
  readonly elementMetaMap: ReadonlyMap<string, ElementMeta>;
  readonly elementPropertyIds: ReadonlyMap<string, string[]>;
  readonly propertiesById: readonly EditorSchemaContractProperty[];
}) {
  const { compileEnv, compiledSchema, elementMetaMap, propertiesById } = opts;
  const byType: EditorSchemaContractElement[] = [];
  const textAllowedByParentType: Array<readonly [string, readonly string[]]> =
    [];

  const sortedDrafts = [...opts.elementDrafts].sort((a, b) =>
    a.type.localeCompare(b.type)
  );
  for (const draft of sortedDrafts) {
    const meta = elementMetaMap.get(draft.type);
    if (!meta) continue;
    const rawEl = draft.rawElement;
    const { rawNode } = draft;
    const contentMarksDisabled =
      rawEl?.contentMarks === false ||
      (Array.isArray(rawNode?.marks) && rawNode.marks.length === 0);

    const content: EditorSchemaContractContentProgram = meta.isVoid
      ? {
          allowedElementTypes: [],
          allowsText: true,
          allowsUnknownElements: false,
          defaultPlan: { kind: 'text' },
          max: 1,
          min: 1,
        }
      : compileContentProgram(
          rawEl?.content ?? rawNode?.content,
          compileEnv,
          compiledSchema.nodes.get(draft.type)
        );

    const contentRoots: Array<
      readonly [string, EditorSchemaContractContentRoot]
    > = [];
    if (isRecord(rawEl?.contentRoots)) {
      for (const slotName of Object.keys(rawEl.contentRoots).sort()) {
        const rawSlot = rawEl.contentRoots[slotName];
        if (!isRecord(rawSlot)) continue;
        contentRoots.push([
          slotName,
          {
            content: compileContentProgram(rawSlot.content, compileEnv),
            ownership:
              typeof rawSlot.ownership === 'string'
                ? rawSlot.ownership
                : 'exclusive',
            ...(typeof rawSlot.structure === 'string'
              ? { structure: rawSlot.structure }
              : {}),
          },
        ]);
      }
    }

    const propIds = (opts.elementPropertyIds.get(draft.type) ?? [])
      .slice()
      .sort();
    const materializedIds = (opts.elementMaterializedIds.get(draft.type) ?? [])
      .slice()
      .sort();

    const behavior: EditorSchemaContractElementBehavior = {
      atom: Boolean(rawEl?.atom ?? meta.isVoid),
      ...(contentMarksDisabled ? { contentMarks: false as const } : {}),
      inline: meta.inline,
      isolating: Boolean(rawEl?.isolating ?? rawNode?.isolating ?? false),
      markableVoid: Boolean(rawEl?.markableVoid ?? false),
      object: Boolean(rawEl?.object ?? meta.isVoid),
      ...(rawEl?.ownsExit === true ? { ownsExit: true as const } : {}),
      readOnly: Boolean(rawEl?.readOnly ?? false),
      selectable: (rawEl?.selectable ?? rawNode?.selectable) !== false,
      void: meta.isVoid,
      voidKind: meta.voidKind,
    };

    const rawSlice = isRecord(rawEl?.slice) ? rawEl.slice : null;
    byType.push({
      behavior,
      content,
      contentRoots,
      construction: {
        materializedPropertyIds: materializedIds,
        propertyIds: propIds,
      },
      groups: meta.groups,
      ...(meta.inline ? { inline: true } : {}),
      propertyIds: propIds,
      slice: {
        ...(rawSlice?.endMatter === true ? { endMatter: true } : {}),
        ...(rawSlice?.plainText === true ? { plainText: true } : {}),
        preserveContext: Boolean(rawSlice?.preserveContext ?? false),
        replaceWhenCovered: Boolean(rawSlice?.replaceWhenCovered ?? false),
      },
      type: draft.type,
      ...(meta.isVoid ? { void: true } : {}),
    });

    if (content.allowsText) {
      const groupSet = new Set(meta.groups);
      const allowedTextIds: string[] = [];
      for (const prop of propertiesById) {
        if (prop.placement !== 'text') continue;
        if (contentMarksDisabled && prop.role !== 'metadata') continue;
        if (!canTargetMatchElement(prop.target, draft.type, groupSet)) continue;
        allowedTextIds.push(prop.id);
      }
      textAllowedByParentType.push([draft.type, allowedTextIds]);
    }
  }

  return { byType, textAllowedByParentType };
}
