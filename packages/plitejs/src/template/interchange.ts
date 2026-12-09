import type { Descendant, Element } from '../index';
import type {
  InterchangeConverter,
  InterchangeDowncastContext,
  InterchangeElementNode,
  InterchangeUpcastContext,
} from '../interchange';
import {
  isPlainTemplateObject,
  isSafeTemplatePath,
  isTemplateClauseRule,
} from './scope';
import type { OoxmlSdtDescriptor } from './types';

const HTML_TEMPLATE_RULE_ATTR = 'data-template-rule';
const HTML_TEMPLATE_VAR_ATTR = 'data-template-var';
const HTML_TEMPLATE_SLOT_ID_ATTR = 'data-template-slot-id';
const HTML_TEMPLATE_FALLBACK_ATTR = 'data-template-fallback';
const HTML_TEMPLATE_FORMAT_ATTR = 'data-template-format';
const HTML_TEMPLATE_CLAUSE_ID_ATTR = 'data-template-clause-id';
const HTML_TEMPLATE_CLAUSE_VERSION_ATTR = 'data-template-clause-version';

/**
 * Create HTML `InterchangeConverter`s for reactive template slots:
 * - `variableRef` (`<span data-template-var="..." data-template-slot-id="...">`)
 * - `templateRule` attribute patch (`data-template-rule="<json>"`) on any block element
 * - `clauseRef` (`<div data-template-clause-id="..." data-template-slot-id="...">`)
 *
 * Pure TypeScript with zero `DOMParser`; preserves unknown attributes through `#34`'s
 * `InterchangePreservedBag` (`sidecars.preservedByNodeId`).
 */
export const createTemplateInterchangeConverters =
  (): readonly InterchangeConverter[] => {
    const variableConverter: InterchangeConverter = Object.freeze({
      downcast: Object.freeze({
        convert: (node: Element, ctx: InterchangeDowncastContext) => {
          const rec = node as Readonly<Record<string, unknown>>;
          const path = rec.path ?? rec.variable ?? rec.name;

          if (typeof path !== 'string' || !isSafeTemplatePath(path)) {
            return undefined;
          }
          ctx.consumeProperty('path');
          ctx.consumeProperty('slotId');
          ctx.consumeProperty('fallback');
          ctx.consumeProperty('format');

          const attrs: Record<string, string> = {
            [HTML_TEMPLATE_VAR_ATTR]: path,
          };

          if (typeof rec.slotId === 'string' && rec.slotId.length > 0) {
            attrs[HTML_TEMPLATE_SLOT_ID_ATTR] = rec.slotId;
          }
          if (typeof rec.fallback === 'string') {
            attrs[HTML_TEMPLATE_FALLBACK_ATTR] = rec.fallback;
          }
          if (typeof rec.format === 'string') {
            attrs[HTML_TEMPLATE_FORMAT_ATTR] = rec.format;
          }

          const outEl: InterchangeElementNode = Object.freeze({
            attributes: Object.freeze(attrs),
            children: ctx.convertChildren(node.children),
            kind: 'element' as const,
            namespace: 'html' as const,
            tag: 'span',
          });

          return { action: 'replace' as const, nodes: [outEl] };
        },
        match: 'variableRef',
        role: 'element' as const,
      }),
      id: 'template-variable-ref',
      priority: 'high',
      upcast: Object.freeze({
        convert: (
          node: InterchangeElementNode,
          ctx: InterchangeUpcastContext
        ) => {
          const varPath = node.attributes?.[HTML_TEMPLATE_VAR_ATTR];

          if (!varPath || !isSafeTemplatePath(varPath)) return undefined;
          if (!ctx.consume.element()) return undefined;
          ctx.consume.attributes(
            HTML_TEMPLATE_VAR_ATTR,
            HTML_TEMPLATE_SLOT_ID_ATTR,
            HTML_TEMPLATE_FALLBACK_ATTR,
            HTML_TEMPLATE_FORMAT_ATTR
          );

          const slotId = node.attributes?.[HTML_TEMPLATE_SLOT_ID_ATTR];
          const fallback = node.attributes?.[HTML_TEMPLATE_FALLBACK_ATTR];
          const format = node.attributes?.[HTML_TEMPLATE_FORMAT_ATTR];
          const children = ctx.convertChildren(node.children);

          const el: Record<string, unknown> = {
            children: children.length > 0 ? children : [{ text: '' }],
            path: varPath,
            ...(slotId ? { slotId } : {}),
            ...(fallback !== undefined ? { fallback } : {}),
            ...(format !== undefined ? { format } : {}),
            type: 'variableRef',
          };

          return {
            action: 'replace' as const,
            nodes: [el as unknown as Descendant],
          };
        },
        match: Object.freeze({
          attributes: [HTML_TEMPLATE_VAR_ATTR],
          tag: 'span',
        }),
        role: 'element' as const,
      }),
    });

    const ruleConverter: InterchangeConverter = Object.freeze({
      downcast: Object.freeze({
        convert: (node: Element, ctx: InterchangeDowncastContext) => {
          const rule = (node as Readonly<Record<string, unknown>>).templateRule;

          if (!isTemplateClauseRule(rule)) return undefined;
          ctx.consumeProperty('templateRule');

          return {
            action: 'patch' as const,
            attributes: Object.freeze({
              [HTML_TEMPLATE_RULE_ATTR]: JSON.stringify(rule),
            }),
          };
        },
        match: Object.freeze({ key: 'templateRule' }),
        role: 'attribute' as const,
      }),
      id: 'template-clause-rule',
      priority: 'normal',
      upcast: Object.freeze({
        convert: (
          node: InterchangeElementNode,
          ctx: InterchangeUpcastContext
        ) => {
          const raw = node.attributes?.[HTML_TEMPLATE_RULE_ATTR];

          if (!raw) return undefined;
          try {
            const parsed: unknown = JSON.parse(raw);

            if (!isTemplateClauseRule(parsed)) return undefined;
            ctx.consume.attribute(HTML_TEMPLATE_RULE_ATTR);

            return {
              action: 'patch' as const,
              properties: Object.freeze({
                templateRule: parsed,
              }),
            };
          } catch {
            return undefined;
          }
        },
        match: Object.freeze({ attributes: [HTML_TEMPLATE_RULE_ATTR] }),
        role: 'attribute' as const,
      }),
    });

    const clauseConverter: InterchangeConverter = Object.freeze({
      downcast: Object.freeze({
        convert: (node: Element, ctx: InterchangeDowncastContext) => {
          const rec = node as Readonly<Record<string, unknown>>;

          if (typeof rec.clauseId !== 'string' || rec.clauseId.length === 0) {
            return undefined;
          }
          ctx.consumeProperty('clauseId');
          ctx.consumeProperty('slotId');
          ctx.consumeProperty('version');

          const attrs: Record<string, string> = {
            [HTML_TEMPLATE_CLAUSE_ID_ATTR]: rec.clauseId,
          };

          if (typeof rec.slotId === 'string' && rec.slotId.length > 0) {
            attrs[HTML_TEMPLATE_SLOT_ID_ATTR] = rec.slotId;
          }
          if (typeof rec.version === 'string' && rec.version.length > 0) {
            attrs[HTML_TEMPLATE_CLAUSE_VERSION_ATTR] = rec.version;
          }

          const outEl: InterchangeElementNode = Object.freeze({
            attributes: Object.freeze(attrs),
            children: ctx.convertChildren(node.children),
            kind: 'element' as const,
            namespace: 'html' as const,
            tag: 'div',
          });

          return { action: 'replace' as const, nodes: [outEl] };
        },
        match: 'clauseRef',
        role: 'element' as const,
      }),
      id: 'template-clause-ref',
      priority: 'high',
      upcast: Object.freeze({
        convert: (
          node: InterchangeElementNode,
          ctx: InterchangeUpcastContext
        ) => {
          const clauseId = node.attributes?.[HTML_TEMPLATE_CLAUSE_ID_ATTR];

          if (!clauseId) return undefined;
          if (!ctx.consume.element()) return undefined;
          ctx.consume.attributes(
            HTML_TEMPLATE_CLAUSE_ID_ATTR,
            HTML_TEMPLATE_SLOT_ID_ATTR,
            HTML_TEMPLATE_CLAUSE_VERSION_ATTR
          );

          const slotId =
            node.attributes?.[HTML_TEMPLATE_SLOT_ID_ATTR] ?? clauseId;
          const version = node.attributes?.[HTML_TEMPLATE_CLAUSE_VERSION_ATTR];
          const children = ctx.convertChildren(node.children);

          const el: Record<string, unknown> = {
            children: children.length > 0 ? children : [{ text: '' }],
            clauseId,
            slotId,
            ...(version ? { version } : {}),
            type: 'clauseRef',
          };

          return {
            action: 'replace' as const,
            nodes: [el as unknown as Descendant],
          };
        },
        match: Object.freeze({
          attributes: [HTML_TEMPLATE_CLAUSE_ID_ATTR],
          tag: 'div',
        }),
        role: 'element' as const,
      }),
    });

    return Object.freeze([variableConverter, ruleConverter, clauseConverter]);
  };

const XML_ATTR_RE = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
const SDT_CHILD_RE = /<([A-Za-z0-9_:-]+)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;

const unescapeXmlAttr = (value: string): string =>
  value
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

const escapeXmlAttr = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const parseXmlAttrs = (raw: string): Record<string, string> => {
  const out: Record<string, string> = Object.create(null);

  XML_ATTR_RE.lastIndex = 0;
  let match = XML_ATTR_RE.exec(raw);

  while (match !== null) {
    out[match[1]] = unescapeXmlAttr(match[2]);
    match = XML_ATTR_RE.exec(raw);
  }

  return out;
};

const VALID_LOCKS = new Set([
  'contentLocked',
  'sdtContentLocked',
  'sdtLocked',
  'unlocked',
]);

/**
 * Pure-TS OOXML `<w:sdtPr>` parser for DOCX boundary codecs.
 * Extracts `w:tag`, `w:alias`, `w:dataBinding`, `w:lock`, `w15:repeatingSection`,
 * and preserves unmapped child elements verbatim in `preservedXml` for lossless round-tripping.
 */
export const parseOoxmlSdtDescriptor = (
  sdtPrXml: string
): OoxmlSdtDescriptor | null => {
  if (typeof sdtPrXml !== 'string' || sdtPrXml.trim().length === 0) return null;

  const innerMatch = /<w:sdtPr\b[^>]*>([\s\S]*?)<\/w:sdtPr>/i.exec(sdtPrXml);
  const body = innerMatch ? innerMatch[1] : sdtPrXml;

  let tag: string | undefined;
  let alias: string | undefined;
  let slotId: string | undefined;
  let lock: OoxmlSdtDescriptor['lock'];
  let dataBinding: OoxmlSdtDescriptor['dataBinding'];
  let kind: OoxmlSdtDescriptor['kind'] = 'variable';
  const preservedXml: Record<string, string> = {};

  SDT_CHILD_RE.lastIndex = 0;
  let match = SDT_CHILD_RE.exec(body);

  while (match !== null) {
    const elName = match[1];
    const lowerName = elName.toLowerCase();
    const attrs = parseXmlAttrs(match[2] ?? '');

    if (lowerName === 'w:tag') {
      tag = attrs['w:val'] ?? attrs.val;
      if (tag?.startsWith('editor:template:conditional:')) {
        kind = 'conditional';
        slotId = tag.slice('editor:template:conditional:'.length);
      } else if (tag?.startsWith('editor:template:repeat:')) {
        kind = 'repeat';
        slotId = tag.slice('editor:template:repeat:'.length);
      } else if (tag?.startsWith('editor:template:clause:')) {
        kind = 'clause';
        slotId = tag.slice('editor:template:clause:'.length);
      } else if (tag?.startsWith('editor:template:var:')) {
        kind = 'variable';
        slotId = tag.slice('editor:template:var:'.length);
      }
    } else if (lowerName === 'w:alias') {
      alias = attrs['w:val'] ?? attrs.val;
    } else if (lowerName === 'w:id') {
      slotId ??= attrs['w:val'] ?? attrs.val;
    } else if (lowerName === 'w:lock') {
      const val = attrs['w:val'] ?? attrs.val;

      if (val && VALID_LOCKS.has(val)) {
        lock = val as OoxmlSdtDescriptor['lock'];
      }
    } else if (lowerName === 'w:databinding') {
      const xpath = attrs['w:xpath'] ?? attrs.xpath;

      if (xpath) {
        dataBinding = Object.freeze({
          ...(attrs['w:prefixMappings']
            ? { prefixMappings: attrs['w:prefixMappings'] }
            : {}),
          ...(attrs['w:storeItemID']
            ? { storeItemId: attrs['w:storeItemID'] }
            : {}),
          xpath,
        });
      }
    } else if (lowerName === 'w15:repeatingsection') {
      kind = 'repeat';
    } else {
      preservedXml[elName] = match[0];
    }

    match = SDT_CHILD_RE.exec(body);
  }

  return Object.freeze({
    ...(alias !== undefined ? { alias } : {}),
    ...(dataBinding !== undefined ? { dataBinding } : {}),
    kind,
    ...(lock !== undefined ? { lock } : {}),
    ...(Object.keys(preservedXml).length > 0
      ? { preservedXml: Object.freeze(preservedXml) }
      : {}),
    ...(slotId !== undefined ? { slotId } : {}),
    ...(tag !== undefined ? { tag } : {}),
  });
};

/**
 * Pure-TS OOXML `<w:sdtPr>` serializer for DOCX boundary codecs.
 * Emits standard `w:alias`, `w:tag`, `w:lock`, `w:dataBinding`, `w15:repeatingSection`,
 * and re-emits any preserved unknown child XML elements verbatim.
 */
export const serializeOoxmlSdtDescriptor = (
  descriptor: OoxmlSdtDescriptor
): string => {
  const parts: string[] = [];

  if (descriptor.alias !== undefined) {
    parts.push(`<w:alias w:val="${escapeXmlAttr(descriptor.alias)}"/>`);
  }

  const effectiveTag =
    descriptor.tag ??
    (descriptor.slotId
      ? `editor:template:${descriptor.kind === 'variable' ? 'var' : descriptor.kind}:${descriptor.slotId}`
      : undefined);

  if (effectiveTag !== undefined) {
    parts.push(`<w:tag w:val="${escapeXmlAttr(effectiveTag)}"/>`);
  }

  if (descriptor.lock !== undefined) {
    parts.push(`<w:lock w:val="${escapeXmlAttr(descriptor.lock)}"/>`);
  }

  if (descriptor.dataBinding) {
    const attrs = [`w:xpath="${escapeXmlAttr(descriptor.dataBinding.xpath)}"`];

    if (descriptor.dataBinding.prefixMappings) {
      attrs.push(
        `w:prefixMappings="${escapeXmlAttr(descriptor.dataBinding.prefixMappings)}"`
      );
    }
    if (descriptor.dataBinding.storeItemId) {
      attrs.push(
        `w:storeItemID="${escapeXmlAttr(descriptor.dataBinding.storeItemId)}"`
      );
    }
    parts.push(`<w:dataBinding ${attrs.join(' ')}/>`);
  }

  if (descriptor.kind === 'repeat') {
    parts.push('<w15:repeatingSection/>');
  }

  if (
    descriptor.preservedXml &&
    isPlainTemplateObject(descriptor.preservedXml)
  ) {
    for (const xml of Object.values(descriptor.preservedXml)) {
      if (typeof xml === 'string') parts.push(xml);
    }
  }

  return `<w:sdtPr>${parts.join('')}</w:sdtPr>`;
};
