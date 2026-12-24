import type { Descendant } from '../core/types';
import {
  type ImportExternalDocumentOptions,
  type ImportExternalDocumentResult,
  createImportedElement,
  createMentionOrFallback,
  isRecord,
  readArrayField,
  readBooleanField,
  readOptionalStringField,
  readPositiveWidth,
  readStringField,
  recordDiagnostic,
  warnUnknownKeys,
  withDepth,
} from './import-pipeline.internal';
import { importPmDocument, readPmAttrs } from './import-pm-shared.internal';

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
      if (sourceType === 'mention') {
        if (rawChildren.length > 0) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${nodePath}.content`,
            sourceType
          );
        }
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
        if (rawChildren.length > 0) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${nodePath}.content`,
            sourceType
          );
        }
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
        if (rawChildren.length > 0) {
          recordDiagnostic(
            state,
            'dropped-property',
            `${nodePath}.content`,
            sourceType
          );
        }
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
        const summaryChildren: Descendant[] = [];
        const bodyChildren: Descendant[] = [];

        withDepth(state, nodePath, sourceType, () => {
          for (
            let childIndex = 0;
            childIndex < rawChildren.length;
            childIndex += 1
          ) {
            const child = rawChildren[childIndex];
            const childPath = `${nodePath}.content[${childIndex}]`;
            if (!isRecord(child)) {
              recordDiagnostic(state, 'unsupported-node', childPath, 'unknown');
              continue;
            }
            if (child.type === 'detailsSummary') {
              warnUnknownKeys(
                state,
                child,
                childPath,
                'detailsSummary',
                'attrs content type'
              );
              readPmAttrs(state, child, childPath, 'detailsSummary', '');
              const summaryRaw = readArrayField(
                state,
                child.content,
                `${childPath}.content`,
                'detailsSummary'
              );
              summaryChildren.push(
                ...convertNodes(summaryRaw, `${childPath}.content`, 0, true)
              );
            } else if (child.type === 'detailsContent') {
              warnUnknownKeys(
                state,
                child,
                childPath,
                'detailsContent',
                'attrs content type'
              );
              readPmAttrs(state, child, childPath, 'detailsContent', '');
              const bodyRaw = readArrayField(
                state,
                child.content,
                `${childPath}.content`,
                'detailsContent'
              );
              bodyChildren.push(
                ...convertNodes(bodyRaw, `${childPath}.content`, 0)
              );
            } else {
              bodyChildren.push(...convertNode(child, childPath, 0));
            }
          }
        });

        return [
          createImportedElement(
            sourceType,
            nodePath,
            sourceType,
            {
              open: readBooleanField(
                state,
                attrs.open,
                `${nodePath}.attrs.open`,
                sourceType
              ),
            },
            [
              createImportedElement(
                'summary',
                nodePath,
                'detailsSummary',
                undefined,
                summaryChildren
              ),
              ...bodyChildren,
            ]
          ),
        ];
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
              convertNodes(rawChildren, `${nodePath}.content`, 0)
            ),
            { backgroundColor: 'attrs.backgroundColor' }
          ),
        ];
      }

      return undefined;
    }
  );
}
