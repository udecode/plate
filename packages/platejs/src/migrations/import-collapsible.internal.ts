import type { Descendant } from '../core/types';
import {
  createImportedElement,
  isRecord,
  readArrayField,
  readBooleanField,
  recordDiagnostic,
  withDepth,
} from './import-core.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

export const convertCollapsibleChildren = (
  state: ImportState,
  nodePath: string,
  sourceType: string,
  rawChildren: readonly unknown[],
  spec: Readonly<{
    checkPart: (
      child: UnknownRecord,
      childPath: string,
      partType: string
    ) => void;
    childKey: 'children' | 'content';
    contentType: string;
    convertBody: (raw: readonly unknown[], path: string) => Descendant[];
    convertFallback: (child: UnknownRecord, childPath: string) => Descendant[];
    convertSummary: (raw: readonly unknown[], path: string) => Descendant[];
    open: unknown;
    openPath: string;
    summaryType: string;
  }>
): Descendant[] => {
  const summaryChildren: Descendant[] = [];
  const bodyChildren: Descendant[] = [];
  const listPath = `${nodePath}.${spec.childKey}`;

  withDepth(state, nodePath, sourceType, () => {
    for (let childIndex = 0; childIndex < rawChildren.length; childIndex += 1) {
      const child = rawChildren[childIndex];
      const childPath = `${listPath}[${childIndex}]`;
      if (!isRecord(child)) {
        recordDiagnostic(state, 'unsupported-node', childPath, 'unknown');
        continue;
      }
      const partChildrenPath = `${childPath}.${spec.childKey}`;
      if (child.type === spec.summaryType) {
        spec.checkPart(child, childPath, spec.summaryType);
        const raw = readArrayField(
          state,
          child[spec.childKey],
          partChildrenPath,
          spec.summaryType
        );
        summaryChildren.push(...spec.convertSummary(raw, partChildrenPath));
      } else if (child.type === spec.contentType) {
        spec.checkPart(child, childPath, spec.contentType);
        const raw = readArrayField(
          state,
          child[spec.childKey],
          partChildrenPath,
          spec.contentType
        );
        bodyChildren.push(...spec.convertBody(raw, partChildrenPath));
      } else {
        bodyChildren.push(...spec.convertFallback(child, childPath));
      }
    }
  });

  return [
    createImportedElement(
      'details',
      nodePath,
      sourceType,
      {
        open: readBooleanField(state, spec.open, spec.openPath, sourceType),
      },
      [
        createImportedElement(
          'summary',
          nodePath,
          spec.summaryType,
          undefined,
          summaryChildren
        ),
        ...bodyChildren,
      ]
    ),
  ];
};
