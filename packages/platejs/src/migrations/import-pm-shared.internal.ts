import type { Descendant } from '../core/types';
import {
  IMPORT_META,
  createFallbackBlocks,
  createImportedElement,
  dropProp,
  isRecord,
  isTextNode,
  mapIndexedNodes,
  readOptionalStringField,
  readPositiveWidth,
  readStringField,
  recordDiagnostic,
  warnNonEmptyChildren,
  warnUnknownKeys,
  warnUnsafeRel,
  withDepth,
} from './import-core.internal';
import {
  applyCustomMarkMapper,
  dispatchTypedNode,
} from './import-custom-mappers.internal';
import { applyStandardMark } from './import-marks.internal';
import { runImportPipeline } from './import-pipeline.internal';
import {
  convertPmCodeBlock,
  convertPmList,
  convertPmTable,
  readPmAttrs,
  resolvePmAlias,
  warnDroppedNodeMarks,
  type PmConvertNodes,
} from './import-pm-blocks.internal';
import type {
  ExternalDocumentFormat,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  UnknownRecord,
} from './import-types.internal';

export { readPmAttrs } from './import-pm-blocks.internal';

const TEXT_STYLE_KEYS = [
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
] as const;
const BUILTIN_PM_BLOCK_RE =
  /^(?:blockquote|bulletList|codeBlock|heading|horizontalRule|image|orderedList|paragraph|table|taskList)$/u;

export type PmExtraNodeConverter = (
  state: ImportState,
  sourceType: string,
  rawNode: UnknownRecord,
  nodePath: string,
  rawChildren: readonly unknown[],
  convertNodes: PmConvertNodes,
  convertNode: (
    rawNode: unknown,
    nodePath: string,
    listIndent: number,
    inlineContext?: boolean
  ) => Descendant[]
) => Descendant[] | undefined;

const readPmMarks = (state: ImportState, rawMarks: unknown, path: string) => {
  const marks: UnknownRecord = { [IMPORT_META]: [path, 'text'] };
  let linkMark: { href: unknown; path: string; target?: string } | undefined;

  if (rawMarks != null && !Array.isArray(rawMarks)) {
    recordDiagnostic(state, 'dropped-mark', `${path}.marks`, 'text');
  } else if (Array.isArray(rawMarks)) {
    for (let index = 0; index < rawMarks.length; index += 1) {
      const rawMark = rawMarks[index];
      const markPath = `${path}.marks[${index}]`;
      if (!isRecord(rawMark) || typeof rawMark.type !== 'string') {
        recordDiagnostic(state, 'dropped-mark', markPath, 'mark');
        continue;
      }
      const markType = rawMark.type;
      warnUnknownKeys(state, rawMark, markPath, markType, 'attrs type');
      const customMark = applyCustomMarkMapper(
        state,
        markType,
        rawMark,
        markPath
      );
      if (customMark) {
        Object.assign(marks, customMark);
      } else if (markType === 'link') {
        const attrs = readPmAttrs(
          state,
          rawMark,
          markPath,
          markType,
          'class href rel target'
        );
        warnUnsafeRel(state, attrs.rel, `${markPath}.attrs.rel`, markType);
        if (
          readOptionalStringField(
            state,
            attrs.class,
            `${markPath}.attrs.class`,
            markType
          )
        ) {
          dropProp(state, `${markPath}.attrs.class`, markType);
        }
        linkMark = {
          href: attrs.href,
          path: `${markPath}.attrs`,
          target: readOptionalStringField(
            state,
            attrs.target,
            `${markPath}.attrs.target`,
            markType
          ),
        };
      } else if (markType === 'highlight') {
        const attrs = readPmAttrs(state, rawMark, markPath, markType, 'color');
        marks.highlight = true;
        if (attrs.color != null) marks.backgroundColor = attrs.color;
      } else if (markType === 'textStyle') {
        const attrs = readPmAttrs(
          state,
          rawMark,
          markPath,
          markType,
          'backgroundColor color fontFamily fontSize'
        );
        for (const key of TEXT_STYLE_KEYS) {
          if (attrs[key] != null) marks[key] = attrs[key];
        }
      } else if (applyStandardMark(marks, markType, state, markPath)) {
        readPmAttrs(state, rawMark, markPath, markType, '');
      } else {
        recordDiagnostic(state, 'dropped-mark', markPath, markType);
      }
    }
  }
  return { linkMark, marks };
};

const convertPmBuiltInBlock = (
  state: ImportState,
  canonicalType: string,
  rawNode: UnknownRecord,
  nodePath: string,
  sourceType: string,
  rawChildren: readonly unknown[],
  listIndent: number,
  convertNodes: PmConvertNodes
): Descendant[] => {
  const childrenPath = `${nodePath}.content`;
  if (rawNode.text != null) dropProp(state, `${nodePath}.text`, sourceType);

  if (canonicalType === 'paragraph' || canonicalType === 'heading') {
    const isHeading = canonicalType === 'heading';
    const attrs = readPmAttrs(
      state,
      rawNode,
      nodePath,
      sourceType,
      isHeading ? 'level textAlign' : 'textAlign'
    );
    return [
      createImportedElement(
        canonicalType,
        nodePath,
        sourceType,
        {
          level: isHeading ? (attrs.level ?? 1) : undefined,
          textAlign: attrs.textAlign,
        },
        convertNodes(rawChildren, childrenPath, listIndent, true),
        isHeading
          ? { level: 'attrs.level', textAlign: 'attrs.textAlign' }
          : { textAlign: 'attrs.textAlign' }
      ),
    ];
  }
  if (canonicalType === 'blockquote') {
    readPmAttrs(state, rawNode, nodePath, sourceType, '');
    return [
      createImportedElement(
        canonicalType,
        nodePath,
        sourceType,
        undefined,
        withDepth(state, nodePath, sourceType, () =>
          convertNodes(rawChildren, childrenPath, 0)
        )
      ),
    ];
  }
  if (canonicalType === 'codeBlock') {
    return convertPmCodeBlock(
      state,
      rawNode,
      nodePath,
      sourceType,
      rawChildren
    );
  }
  if (canonicalType === 'horizontalRule') {
    readPmAttrs(state, rawNode, nodePath, sourceType, '');
    warnNonEmptyChildren(state, rawChildren, childrenPath, sourceType);
    return [createImportedElement(canonicalType, nodePath, sourceType)];
  }
  if (canonicalType === 'image') {
    warnNonEmptyChildren(state, rawChildren, childrenPath, sourceType);
    const attrs = readPmAttrs(
      state,
      rawNode,
      nodePath,
      sourceType,
      'alt src title width'
    );
    return [
      createImportedElement(
        canonicalType,
        nodePath,
        sourceType,
        {
          alt: readOptionalStringField(
            state,
            attrs.alt,
            `${nodePath}.attrs.alt`,
            sourceType
          ),
          url: attrs.src,
          width: readPositiveWidth(
            state,
            attrs.width,
            `${nodePath}.attrs.width`,
            sourceType,
            true
          ),
        },
        [
          {
            text: readStringField(
              state,
              attrs.title,
              `${nodePath}.attrs.title`,
              sourceType
            ),
          },
        ],
        { url: 'attrs.src' }
      ),
    ];
  }
  if (canonicalType === 'table') {
    return convertPmTable(
      state,
      rawNode,
      nodePath,
      sourceType,
      rawChildren,
      convertNodes
    );
  }
  return convertPmList(
    state,
    canonicalType,
    rawNode,
    nodePath,
    sourceType,
    rawChildren,
    listIndent,
    convertNodes
  );
};

export const importPmDocument = (
  format: ExternalDocumentFormat,
  input: unknown,
  options: ImportExternalDocumentOptions | undefined,
  extraNode?: PmExtraNodeConverter
): ImportExternalDocumentResult =>
  runImportPipeline(
    format,
    input,
    options,
    isRecord(input) &&
      input.type === 'doc' &&
      (input.content === undefined || Array.isArray(input.content)),
    (state) => {
      warnUnknownKeys(
        state,
        input as UnknownRecord,
        '$',
        format,
        'content type'
      );

      const convertNode = (
        rawNodeInput: unknown,
        nodePath: string,
        listIndent: number,
        inlineContext?: boolean
      ): Descendant[] =>
        dispatchTypedNode(
          state,
          rawNodeInput,
          nodePath,
          (nodes, _rec, sourceType) =>
            withDepth(state, nodePath, sourceType, () =>
              convertNodes(
                nodes,
                `${nodePath}.content`,
                listIndent,
                inlineContext
              )
            ),
          (rawNode, sourceType) => {
            const canonicalType = resolvePmAlias(sourceType);
            const childrenPath = `${nodePath}.content`;
            const rawChildren = Array.isArray(rawNode.content)
              ? rawNode.content
              : [];

            if (canonicalType === 'text' || canonicalType === 'hardBreak') {
              const keys =
                canonicalType === 'text'
                  ? 'attrs marks text type'
                  : 'attrs marks type';
              warnUnknownKeys(state, rawNode, nodePath, sourceType, keys);
              readPmAttrs(state, rawNode, nodePath, sourceType, '');
              const { linkMark, marks } = readPmMarks(
                state,
                rawNode.marks,
                nodePath
              );
              const text =
                canonicalType === 'text'
                  ? readStringField(
                      state,
                      rawNode.text,
                      `${nodePath}.text`,
                      sourceType
                    )
                  : '\n';
              const leaf = { ...marks, text } as Descendant;
              return [
                linkMark
                  ? createImportedElement(
                      'link',
                      linkMark.path,
                      'link',
                      { target: linkMark.target, url: linkMark.href },
                      [leaf],
                      { url: 'href' }
                    )
                  : leaf,
              ];
            }

            warnUnknownKeys(
              state,
              rawNode,
              nodePath,
              sourceType,
              'attrs content marks text type'
            );
            if (rawNode.marks != null && !Array.isArray(rawNode.marks)) {
              recordDiagnostic(
                state,
                'dropped-mark',
                `${nodePath}.marks`,
                sourceType
              );
            } else {
              warnDroppedNodeMarks(state, rawNode, nodePath, sourceType);
            }
            if (rawNode.content != null && !Array.isArray(rawNode.content)) {
              dropProp(state, childrenPath, sourceType);
            }

            if (BUILTIN_PM_BLOCK_RE.test(canonicalType)) {
              return convertPmBuiltInBlock(
                state,
                canonicalType,
                rawNode,
                nodePath,
                sourceType,
                rawChildren,
                listIndent,
                convertNodes
              );
            }

            const extraConverted = extraNode?.(
              state,
              sourceType,
              rawNode,
              nodePath,
              rawChildren,
              convertNodes,
              convertNode
            );
            if (extraConverted) return extraConverted;

            if (rawChildren.length > 0) {
              const inner = withDepth(state, nodePath, sourceType, () =>
                convertNodes(rawChildren, childrenPath, 0, inlineContext)
              );
              if (inlineContext) {
                recordDiagnostic(state, 'fallback-block', nodePath, sourceType);
                return inner;
              }
              return createFallbackBlocks(state, sourceType, nodePath, inner);
            }
            if (typeof rawNode.text === 'string' && rawNode.text) {
              return createFallbackBlocks(state, sourceType, nodePath, [
                { text: rawNode.text },
              ]);
            }
            recordDiagnostic(state, 'unsupported-node', nodePath, sourceType);
            return [];
          },
          { inlineContext }
        );

      const convertNodes: PmConvertNodes = (
        rawNodes,
        path,
        listIndent,
        inlineContext
      ) =>
        mapIndexedNodes(rawNodes, path, (node, nodePath) =>
          convertNode(node, nodePath, listIndent, inlineContext)
        );

      const result = convertNodes(
        (input as UnknownRecord).content,
        '$.content',
        0
      );
      return result.length === 1 &&
        isTextNode(result[0]) &&
        result[0].text === ''
        ? []
        : result;
    }
  );
