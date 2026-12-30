import {
  type Doc,
  type DocumentJSON,
  formatFacet,
  htmlRule,
  isElementNode,
  markdownRule,
  type NodeJSON,
  plainTextRule,
  type Plugin,
  provide,
  renderStaticFacet,
  span,
} from '../../core';
import {
  isFieldCondition,
  isFieldKind,
  isFieldName,
  isFieldOptions,
  isFieldValue,
  isMaxCount,
  isMinCount,
} from './fieldRules.internal';
import type {
  FieldCondition,
  FieldConditionTest,
  FieldElement,
  FieldOption,
  FieldPluginOptions,
  FieldValue,
} from './fieldTypes';

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

export function nextFieldId(): string {
  return typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `field-${Math.random().toString(36).slice(2, 12)}`;
}

function allocateUniqueFieldId(used: Set<string>): string {
  let candidate = nextFieldId();
  while (used.has(candidate)) {
    candidate = nextFieldId();
  }
  used.add(candidate);
  return candidate;
}

export function collectDocFieldIds(doc: Doc, fieldType = 'field'): Set<string> {
  const ids = new Set<string>();
  const scanRoot = (root?: string) => {
    const size = doc.size(root);
    if (size <= 0) return;
    for (const entry of doc.nodes(span(0, size, root))) {
      const node = entry[2];
      if (
        isElementNode(node) &&
        node.type === fieldType &&
        typeof node.fieldId === 'string' &&
        node.fieldId.length > 0
      ) {
        ids.add(node.fieldId);
      }
    }
  };
  scanRoot(undefined);
  for (const name of doc.roots()) {
    if (name !== 'main') scanRoot(name);
  }
  return ids;
}

const rewriteFieldConditionRefs = (
  condition: FieldCondition,
  idMap: ReadonlyMap<string, string>
): FieldCondition => {
  const rewriteTest = (test: FieldConditionTest): FieldConditionTest => {
    const mapped = idMap.get(test.ref);
    return mapped ? { ...test, ref: mapped } : test;
  };
  if ('all' in condition) {
    let changed = false;
    const nextAll = condition.all.map((entry) => {
      const next = rewriteTest(entry);
      if (next !== entry) changed = true;
      return next;
    });
    return changed ? { ...condition, all: nextAll } : condition;
  }
  if ('any' in condition) {
    let changed = false;
    const nextAny = condition.any.map((entry) => {
      const next = rewriteTest(entry);
      if (next !== entry) changed = true;
      return next;
    });
    return changed ? { ...condition, any: nextAny } : condition;
  }
  return rewriteTest(condition);
};

function remapCollidingFieldNodes(
  nodes: readonly NodeJSON[],
  existingIds: ReadonlySet<string>,
  fieldType = 'field'
): Readonly<{ changed: boolean; nodes: readonly NodeJSON[] }> {
  const perNodeId = new WeakMap<NodeJSON, string>();
  const oldToNew = new Map<string, string>();
  const seenInBatch = new Set<string>();
  const used = new Set<string>(existingIds);
  let hasCollisions = false;

  const inspect = (list: readonly NodeJSON[]): void => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      if (node.type === fieldType) {
        const rawId = typeof node.fieldId === 'string' ? node.fieldId : '';
        if (!rawId || existingIds.has(rawId) || seenInBatch.has(rawId)) {
          const fresh = allocateUniqueFieldId(used);
          perNodeId.set(node, fresh);
          if (rawId && !oldToNew.has(rawId)) {
            oldToNew.set(rawId, fresh);
          }
          if (rawId) seenInBatch.add(rawId);
          hasCollisions = true;
        } else {
          seenInBatch.add(rawId);
          used.add(rawId);
        }
      }
      if (node.children.length > 0) inspect(node.children);
    }
  };

  inspect(nodes);
  if (!hasCollisions) return { changed: false, nodes };

  const rewrite = (list: readonly NodeJSON[]): NodeJSON[] =>
    list.map((node) => {
      if (!isElementNode(node)) return node;
      const nextChildren =
        node.children.length > 0 ? rewrite(node.children) : node.children;
      const remappedId = perNodeId.get(node);
      let nextCondition = node.condition;
      if (
        node.type === fieldType &&
        oldToNew.size > 0 &&
        isFieldCondition(node.condition)
      ) {
        nextCondition = rewriteFieldConditionRefs(node.condition, oldToNew);
      }
      let nextDependsOn = node.dependsOn;
      if (node.type === fieldType && oldToNew.size > 0) {
        if (typeof node.dependsOn === 'string') {
          nextDependsOn = oldToNew.get(node.dependsOn) ?? node.dependsOn;
        } else if (Array.isArray(node.dependsOn)) {
          nextDependsOn = node.dependsOn.map((entry) =>
            typeof entry === 'string' ? (oldToNew.get(entry) ?? entry) : entry
          );
        }
      }
      const mutated =
        remappedId !== undefined ||
        nextCondition !== node.condition ||
        nextDependsOn !== node.dependsOn ||
        nextChildren !== node.children;
      if (!mutated) return node;
      return {
        ...node,
        ...(remappedId !== undefined ? { fieldId: remappedId } : {}),
        ...(nextCondition !== node.condition
          ? { condition: nextCondition }
          : {}),
        ...(nextDependsOn !== node.dependsOn
          ? { dependsOn: nextDependsOn }
          : {}),
        children: nextChildren,
      };
    });

  return { changed: true, nodes: rewrite(nodes) };
}

export function remapCollidingFieldDocument(
  value: DocumentJSON,
  existingIds: ReadonlySet<string>,
  fieldType = 'field'
): DocumentJSON {
  const rootEntries = value.roots ? Object.entries(value.roots) : [];
  if (rootEntries.length === 0) {
    const res = remapCollidingFieldNodes(
      value.children,
      existingIds,
      fieldType
    );
    return res.changed ? { ...value, children: res.nodes } : value;
  }
  const combined: NodeJSON[] = [...value.children];
  const counts: number[] = [value.children.length];
  for (const [, list] of rootEntries) {
    combined.push(...list);
    counts.push(list.length);
  }
  const res = remapCollidingFieldNodes(combined, existingIds, fieldType);
  if (!res.changed) return value;
  let offset = counts[0];
  const nextChildren = res.nodes.slice(0, offset);
  const nextRoots: Record<string, readonly NodeJSON[]> = {};
  for (let i = 0; i < rootEntries.length; i += 1) {
    const len = counts[i + 1];
    nextRoots[rootEntries[i][0]] = res.nodes.slice(offset, offset + len);
    offset += len;
  }
  return { ...value, children: nextChildren, roots: nextRoots };
}

const optionText = (
  options: readonly FieldOption[] | undefined,
  entry: unknown
) => {
  const label = options?.find((option) => option.value === entry)?.label;
  return label?.trim() ? label : undefined;
};

const fieldText = ({
  node: { label, options, value },
}: Readonly<{
  node: Readonly<{
    label?: string;
    options?: readonly FieldOption[];
    value?: FieldValue;
  }>;
}>): string => {
  const answer = Array.isArray(value)
    ? value.map((entry) => optionText(options, entry) ?? entry).join(', ')
    : (optionText(options, value) ?? String(value ?? ''));
  return answer || `[${label ?? ''}]`;
};

const serializeFieldHtmlAttributes = (
  node: FieldElement
): Readonly<Record<string, string | undefined>> => {
  const json = (value: unknown) =>
    value === undefined ? undefined : JSON.stringify(value);
  return {
    'data-editor-html-field-condition': json(node.condition),
    'data-editor-html-field-id': node.fieldId,
    'data-editor-html-field-kind': node.kind,
    'data-editor-html-field-label': node.label,
    'data-editor-html-field-max': json(node.max),
    'data-editor-html-field-min': json(node.min),
    'data-editor-html-field-name': node.name,
    'data-editor-html-field-options': json(node.options),
    'data-editor-html-field-required': json(node.required),
    'data-editor-html-field-role': node.role,
    'data-editor-html-field-value': json(node.value),
  };
};

const serializeFieldHtml = (node: FieldElement): string => {
  const attrs = serializeFieldHtmlAttributes(node);
  let attrStr = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    attrStr += ` ${k}="${escapeHtmlAttr(v)}"`;
  }
  return `<span${attrStr}>${escapeHtmlText(fieldText({ node }))}</span>`;
};

export function buildFieldCodecFacets(
  fieldType: string,
  options: FieldPluginOptions
): Plugin[] {
  return [
    provide(
      formatFacet,
      {
        format: 'docx',
        isMark: false,
        key: fieldType,
        rule: {
          decode: ({
            node,
          }: Readonly<{
            node: Readonly<{ instruction: string; text?: string }>;
          }>) => {
            const instruction = node.instruction.trim();
            if (!instruction) return undefined;
            const keyword =
              instruction.split(/\s+/, 1)[0]?.toUpperCase() ?? 'FIELD';
            return {
              children: [],
              fieldId: nextFieldId(),
              kind: 'text' as const,
              label: keyword,
              role: 'word',
              type: fieldType,
              ...(node.text ? { value: node.text } : {}),
              wordInstruction: instruction,
            };
          },
          encode: ({
            node,
            report,
          }: Readonly<{
            node: FieldElement;
            report?: (diag: Readonly<Record<string, unknown>>) => void;
          }>) => {
            if (
              typeof node.wordInstruction === 'string' &&
              node.wordInstruction.trim()
            ) {
              return {
                instruction: node.wordInstruction.trim(),
                kind: 'wordField' as const,
                text: typeof node.value === 'string' ? node.value : '',
              };
            }
            report?.({
              code: 'property-dropped',
              feature: 'field',
              impact: 'lossy',
              message:
                'Word keeps each field answer and drops its name and settings.',
            });
            return { kind: 'text' as const, text: fieldText({ node }) };
          },
          node: 'wordField',
        },
      },
      { precedence: 'low' }
    ),
    ...htmlRule(fieldType, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve?: (...attrs: string[]) => void;
      }>) => {
        const kind = element.getAttribute('data-editor-html-field-kind');
        const label = element.getAttribute('data-editor-html-field-label');
        const role = element.getAttribute('data-editor-html-field-role');
        if (!isFieldKind(kind) || label === null || role === null) {
          return undefined;
        }
        const fieldId = element.getAttribute('data-editor-html-field-id');
        const name = element.getAttribute('data-editor-html-field-name');
        const claimIfValid = <T>(
          attribute: string,
          is: (value: unknown) => value is T
        ) => {
          let value: unknown;
          try {
            value = JSON.parse(element.getAttribute(attribute) ?? '');
          } catch {
            return undefined;
          }
          if (!is(value)) return undefined;
          preserve?.(attribute);
          return value;
        };
        const isJsonOne = (raw: string | null) => {
          if (raw === null) return false;
          try {
            return JSON.parse(raw) === 1;
          } catch {
            return false;
          }
        };
        const condition = claimIfValid(
          'data-editor-html-field-condition',
          isFieldCondition
        );
        const max = claimIfValid('data-editor-html-field-max', isMaxCount);
        const minOne =
          kind === 'multiple' &&
          isJsonOne(element.getAttribute('data-editor-html-field-min'));
        if (minOne) preserve?.('data-editor-html-field-min');
        const min = minOne
          ? undefined
          : claimIfValid('data-editor-html-field-min', isMinCount);
        const fieldOptions = claimIfValid(
          'data-editor-html-field-options',
          isFieldOptions
        );
        const required = claimIfValid(
          'data-editor-html-field-required',
          (value): value is boolean => typeof value === 'boolean'
        );
        const value = claimIfValid(
          'data-editor-html-field-value',
          isFieldValue
        );
        const named = isFieldName(name);
        if (named) preserve?.('data-editor-html-field-name');
        preserve?.(
          'data-editor-html-field-id',
          'data-editor-html-field-kind',
          'data-editor-html-field-label',
          'data-editor-html-field-role'
        );
        return {
          children: [],
          ...(condition === undefined ? {} : { condition }),
          fieldId: fieldId ?? nextFieldId(),
          kind,
          label,
          ...(max === undefined ? {} : { max }),
          ...(min === undefined ? {} : { min }),
          ...(named ? { name } : {}),
          ...(fieldOptions === undefined ? {} : { options: fieldOptions }),
          ...(minOne
            ? { required: true }
            : required === undefined
              ? {}
              : { required }),
          role,
          type: fieldType,
          ...(value === undefined ? {} : { value }),
        };
      },
      encode: ({
        node,
        preserve,
      }: Readonly<{
        node: FieldElement;
        preserve?: (...keys: string[]) => void;
      }>) => {
        preserve?.(
          'condition',
          'fieldId',
          'kind',
          'label',
          'max',
          'min',
          'name',
          'options',
          'required',
          'role',
          'value'
        );
        return {
          attributes: serializeFieldHtmlAttributes(node),
          children: [{ text: fieldText({ node }) }],
          tag: 'span',
        };
      },
      match: [
        { attributes: { 'data-editor-html-field-kind': true }, tag: 'span' },
      ],
    }),
    ...markdownRule(fieldType, {
      decode: ({
        node: _node,
        readTagAttributes,
        refuse,
      }: Readonly<{
        node: Record<string, unknown>;
        readTagAttributes: (override?: Record<string, unknown>) => {
          readonly attributes: Record<string, unknown>;
          readonly properties: Record<string, unknown>;
        };
        refuse: (reason: string) => unknown;
      }>) => {
        const { attributes, properties } = readTagAttributes();
        if (
          !(
            'kind' in properties &&
            'label' in properties &&
            'role' in properties
          )
        ) {
          return refuse('A field tag needs a kind, a label and a role.');
        }
        const normalized: Record<string, unknown> = { ...properties };
        if (normalized.kind === 'multiple' && normalized.min === 1) {
          delete normalized.min;
          normalized.required = true;
        }
        return {
          ...normalized,
          ...(typeof attributes.fieldId === 'string'
            ? { fieldId: attributes.fieldId }
            : {}),
          children: [],
          type: fieldType,
        };
      },
      encode: ({
        encodeAttributes,
        encodeNodeAttributes,
        node,
      }: Readonly<{
        encodeAttributes: (
          attrs: Record<string, unknown>
        ) => readonly unknown[];
        encodeNodeAttributes: () => ReadonlyArray<{ name: string }>;
        node: FieldElement;
      }>) => ({
        attributes: [
          ...encodeNodeAttributes().filter((attr) => attr.name !== 'fieldId'),
          ...encodeAttributes({ fieldId: node.fieldId }),
        ],
        children: [],
        name: fieldType,
        type: 'mdxJsxTextElement',
      }),
      tag: fieldType,
    }),
    plainTextRule(fieldType, {
      encode: ({ node }) => fieldText({ node: node as FieldElement }),
    }),
    provide(renderStaticFacet, {
      options,
      render: (node) => serializeFieldHtml(node as FieldElement),
      type: fieldType,
    }),
  ];
}
