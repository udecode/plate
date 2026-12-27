import { type Descendant, isElementNode } from '../../../core';
import type {
  DocxDecodeContext,
  DocxImportNodeKind,
} from '../../internal/docxMappingTypes.internal';
import { decideUrl } from '../../internal/listAndTableHelpers.internal';
import {
  type createPluginFormatOperationContext,
  dequal,
} from '../../internal/plateAdapter.internal';
import {
  extractRecordNode,
  isPlainRecord,
  walkOverEntries,
} from './verifyReviewMatcher.internal';

export type ElementDecoderEntry = Readonly<{
  decode: (
    context: DocxDecodeContext
  ) => Descendant | readonly Descendant[] | null | undefined;
  node: DocxImportNodeKind;
  owner: string;
  targetType: string;
}>;

type FormatOperationContext = ReturnType<
  ReturnType<typeof createPluginFormatOperationContext>
>;

const URL_PROPS = ['url', 'href', 'src'] as const;

const isUrlProp = (key: string): boolean =>
  key === 'url' || key === 'href' || key === 'src';

const collectNativeTypesAndUrls = (
  nodes: readonly Descendant[],
  types = new Set<string>(),
  urls = new Set<string>()
): Readonly<{ types: Set<string>; urls: Set<string> }> => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    types.add(node.type);
    const record = node as Record<string, unknown>;

    for (const prop of URL_PROPS) {
      if (typeof record[prop] === 'string') {
        urls.add(`${node.type}\0${prop}\0${record[prop]}`);
      }
    }
    collectNativeTypesAndUrls(node.children, types, urls);
  }

  return { types, urls };
};

export const createReviewNodeAdmitter = ({
  defaultBlockType,
  droppedDocxPropertyKeys,
  elementDecoders,
  nativeReviewChildren,
  readFormatContext,
}: Readonly<{
  defaultBlockType: string;
  droppedDocxPropertyKeys: ReadonlySet<string>;
  elementDecoders: ReadonlyMap<DocxImportNodeKind, ElementDecoderEntry[]>;
  nativeReviewChildren: readonly Descendant[];
  readFormatContext: (ownerName: string) => FormatOperationContext;
}>) => {
  const linkDecoders = elementDecoders.get('link') ?? [];
  const imageDecoders = elementDecoders.get('blockImage') ?? [];
  const { types: admittedElementTypes, urls: nativeUrls } =
    collectNativeTypesAndUrls(nativeReviewChildren);

  admittedElementTypes.add(defaultBlockType);
  for (const entries of elementDecoders.values()) {
    for (const entry of entries) admittedElementTypes.add(entry.targetType);
  }

  const admitsUrlValue = (
    nodeType: string,
    prop: string,
    value: string
  ): boolean => {
    if (!nativeUrls.has(`${nodeType}\0${prop}\0${value}`)) return false;
    const linkDecoder = linkDecoders.findLast(
      (entry) => entry.targetType === nodeType
    );

    if (linkDecoder && prop === 'url') {
      const decoded = linkDecoder.decode({
        ...readFormatContext(linkDecoder.owner),
        decodeBlocks: () => [],
        decodeInlines: () => [{ text: '' }],
        node: { children: [], kind: 'link', url: value },
        report: () => {},
      });

      return Boolean(
        decoded &&
        !Array.isArray(decoded) &&
        isElementNode(decoded) &&
        decoded.type === linkDecoder.targetType &&
        typeof decoded.url === 'string'
      );
    }
    if (
      imageDecoders.some((entry) => entry.targetType === nodeType) &&
      prop === 'url'
    ) {
      return decideUrl('image', value).ok;
    }

    return decideUrl('navigation', value).ok || decideUrl('image', value).ok;
  };

  const admitsPropertyValue = (
    nodeType: string,
    key: string,
    value: unknown
  ): boolean => {
    if (droppedDocxPropertyKeys.has(key)) return false;
    if (key === 'type') {
      return typeof value === 'string' && admittedElementTypes.has(value);
    }
    if (isUrlProp(key) && typeof value === 'string') {
      return admitsUrlValue(nodeType, key, value);
    }

    return true;
  };

  const admitsWrite = (
    nodeType: string,
    key: string,
    write: unknown
  ): boolean =>
    !isPlainRecord(write) ||
    write.kind !== 'set' ||
    admitsPropertyValue(nodeType, key, write.value);

  const admitsRecordValues = (nodeType: string, map: unknown): boolean =>
    !isPlainRecord(map) ||
    Object.entries(map).every(([key, value]) =>
      admitsPropertyValue(nodeType, key, value)
    );

  const admitsAuthoredMembers = (
    nodeType: string,
    authoredMembers: unknown
  ): boolean => {
    if (!Array.isArray(authoredMembers)) return true;

    for (const member of authoredMembers) {
      if (!isPlainRecord(member)) continue;

      if (member.kind === 'format' && typeof member.key === 'string') {
        const formatKey = member.key;

        if (droppedDocxPropertyKeys.has(formatKey)) return false;
        if (
          member.over === undefined &&
          isPlainRecord(member.write) &&
          ((member.write.kind === 'remove' &&
            (member.before === undefined || member.before === false)) ||
            (member.write.kind === 'set' &&
              'before' in member &&
              dequal(member.before, member.write.value)))
        ) {
          return false;
        }
        if (
          'before' in member &&
          member.before !== undefined &&
          !admitsPropertyValue(nodeType, formatKey, member.before)
        ) {
          return false;
        }
        if (
          !admitsWrite(nodeType, formatKey, member.write) ||
          !admitsWrite(nodeType, formatKey, member.base) ||
          !walkOverEntries(member.over, (rec) =>
            admitsWrite(nodeType, formatKey, rec.write)
          )
        ) {
          return false;
        }
      }
      if (
        member.kind === 'as' &&
        !admitsRecordValues(nodeType, member.values)
      ) {
        return false;
      }
      if (member.kind === 'split') {
        if (!admitsRecordValues(nodeType, member.kept)) return false;
        if (
          isPlainRecord(member.gave) &&
          !Object.entries(member.gave).every(
            ([key, value]) =>
              !droppedDocxPropertyKeys.has(key) &&
              admitsWrite(nodeType, key, value)
          )
        ) {
          return false;
        }
      }
      if (member.kind === 'reserve') {
        const reserveNode = extractRecordNode(member);

        if (reserveNode && !admitsReviewNodes([reserveNode])) return false;
      }
    }

    return true;
  };

  const admitsReviewNodes = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;
      const nodeType = isElementNode(node) ? node.type : '';

      for (const key of droppedDocxPropertyKeys) {
        if (record[key] !== undefined) return false;
      }
      if (!admitsAuthoredMembers(nodeType, record.authored)) return false;
      if (!isElementNode(node)) continue;
      if (!admittedElementTypes.has(node.type)) return false;
      for (const prop of URL_PROPS) {
        const value = record[prop];

        if (
          typeof value === 'string' &&
          !admitsUrlValue(node.type, prop, value)
        ) {
          return false;
        }
      }
      if (!admitsReviewNodes(node.children)) return false;
    }

    return true;
  };

  return admitsReviewNodes;
};
