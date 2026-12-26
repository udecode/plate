import { convertCollapsibleChildren } from './import-collapsible.internal';
import {
  createImportedElement,
  createMentionOrFallback,
  readOptionalStringField,
  readPositiveWidth,
  readStringField,
  recordDiagnostic,
  warnNonEmptyChildren,
  warnUnknownKeys,
  withDepth,
} from './import-core.internal';
import { importPmDocument, readPmAttrs } from './import-pm-shared.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
} from './import-types.internal';

/** Import a Tiptap JSON document (`{ type: 'doc', content }`) into canonical Plate v54 format. */
export function importTiptap(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importPmDocument(
    'tiptap',
    input,
    options,
    (
      state,
      sourceType,
      rawNode,
      nodePath,
      rawChildren,
      convertNodes,
      convertNode
    ) => {
      const contentPath = `${nodePath}.content`;

      if (sourceType === 'mention') {
        warnNonEmptyChildren(state, rawChildren, contentPath, sourceType);
        const attrs = readPmAttrs(
          state,
          rawNode,
          nodePath,
          sourceType,
          'id label mentionSuggestionChar'
        );
        if (
          attrs.mentionSuggestionChar != null &&
          attrs.mentionSuggestionChar !== '@'
        ) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${nodePath}.attrs.mentionSuggestionChar`,
            sourceType
          );
        }
        const label = readOptionalStringField(
          state,
          attrs.label,
          `${nodePath}.attrs.label`,
          sourceType
        );
        const ref =
          readOptionalStringField(
            state,
            attrs.id,
            `${nodePath}.attrs.id`,
            sourceType
          ) ?? label;
        return createMentionOrFallback(state, nodePath, sourceType, ref, label);
      }

      if (
        sourceType === 'inlineMath' ||
        sourceType === 'mathematics' ||
        sourceType === 'blockMath'
      ) {
        warnNonEmptyChildren(state, rawChildren, contentPath, sourceType);
        const attrs = readPmAttrs(
          state,
          rawNode,
          nodePath,
          sourceType,
          'latex'
        );
        return [
          createImportedElement(
            sourceType === 'blockMath' ? 'equation' : 'inlineEquation',
            nodePath,
            sourceType,
            {
              latex: readStringField(
                state,
                attrs.latex,
                `${nodePath}.attrs.latex`,
                sourceType
              ),
            }
          ),
        ];
      }

      if (sourceType === 'youtube') {
        warnNonEmptyChildren(state, rawChildren, contentPath, sourceType);
        const attrs = readPmAttrs(
          state,
          rawNode,
          nodePath,
          sourceType,
          'src start width'
        );
        if (attrs.start != null && attrs.start !== 0) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${nodePath}.attrs.start`,
            sourceType
          );
        }
        return [
          createImportedElement(
            'mediaEmbed',
            nodePath,
            sourceType,
            {
              provider: 'youtube',
              url: attrs.src,
              width: readPositiveWidth(
                state,
                attrs.width,
                `${nodePath}.attrs.width`,
                sourceType
              ),
            },
            undefined,
            { url: 'attrs.src' }
          ),
        ];
      }

      if (sourceType === 'details') {
        const attrs = readPmAttrs(state, rawNode, nodePath, sourceType, 'open');
        return convertCollapsibleChildren(
          state,
          nodePath,
          sourceType,
          rawChildren,
          {
            checkPart: (child, childPath, partType) => {
              warnUnknownKeys(
                state,
                child,
                childPath,
                partType,
                'attrs content type'
              );
              readPmAttrs(state, child, childPath, partType, '');
            },
            childKey: 'content',
            contentType: 'detailsContent',
            convertBody: (raw, path) => convertNodes(raw, path, 0),
            convertFallback: (child, childPath) =>
              convertNode(child, childPath, 0),
            convertSummary: (raw, path) => convertNodes(raw, path, 0, true),
            open: attrs.open,
            openPath: `${nodePath}.attrs.open`,
            summaryType: 'detailsSummary',
          }
        );
      }

      if (sourceType === 'callout') {
        const attrs = readPmAttrs(
          state,
          rawNode,
          nodePath,
          sourceType,
          'backgroundColor icon variant'
        );
        return [
          createImportedElement(
            sourceType,
            nodePath,
            sourceType,
            {
              backgroundColor: attrs.backgroundColor,
              icon: readOptionalStringField(
                state,
                attrs.icon,
                `${nodePath}.attrs.icon`,
                sourceType
              ),
              variant: readOptionalStringField(
                state,
                attrs.variant,
                `${nodePath}.attrs.variant`,
                sourceType
              ),
            },
            withDepth(state, nodePath, sourceType, () =>
              convertNodes(rawChildren, contentPath, 0)
            ),
            { backgroundColor: 'attrs.backgroundColor' }
          ),
        ];
      }

      return undefined;
    }
  );
}
