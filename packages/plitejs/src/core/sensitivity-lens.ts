import type { Element } from '../interfaces/element';
import { ElementApi } from '../interfaces/element';
import type { EditorLens, EditorLensTextMask } from '../interfaces/lens';
import type { Descendant } from '../interfaces/node';
import { TextApi } from '../interfaces/text';
import { attachLensSensitivity } from './lens';
import { defineLens } from './lens-bootstrap';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from './sensitivity';
import {
  computeElementStructuralSensitivity,
  computeNodeSubtreeSensitivity,
  readExplicitSensitivityLabelFailClosed,
} from './sensitivity-document';

/** Options for `createSensitivityLens`. */
export type CreateSensitivityLensOptions = Readonly<{
  /**
   * When `false` (default), blocks and records cannot have their sensitivity label
   * downgraded (`afterLabel ⊒ beforeLabel` required on every edit).
   */
  allowDeclassify?: boolean;
  /** Maximum sensitivity label visible to this lens (`clearance ⊒ label`). */
  clearance: SensitivityLabel;
  /** Property key inspected on blocks, text marks, and records (default `'sensitivity'`). */
  labelProperty?: string;
  /** Sensitivity lattice governing ordering and compartments (default `DEFAULT_SENSITIVITY_LATTICE`). */
  lattice?: SensitivityLattice;
  /** Optional lens name. */
  name?: string;
  /** Lock all writes through this lens. */
  readOnly?: boolean;
  /** Replacement string for masked inline text spans exceeding `clearance` (default `'[REDACTED]'`). */
  redactionText?: string;
}>;

const collectTextMaskRanges = (
  element: Element,
  clearance: SensitivityLabel,
  lattice: SensitivityLattice,
  labelProperty: string,
  redactionText: string
): readonly EditorLensTextMask[] => {
  const masks: EditorLensTextMask[] = [];
  let offset = 0;

  const visit = (nodes: readonly Descendant[]): void => {
    for (const child of nodes) {
      if (TextApi.isText(child)) {
        const len = child.text.length;

        if (len > 0) {
          const leafLabel = readExplicitSensitivityLabelFailClosed(
            child,
            lattice,
            labelProperty
          );

          if (leafLabel && !lattice.dominates(clearance, leafLabel)) {
            masks.push(
              Object.freeze({
                end: offset + len,
                replacement: redactionText,
                start: offset,
              })
            );
          }
        }
        offset += len;
      } else if (ElementApi.isElement(child)) {
        visit(child.children);
      }
    }
  };

  visit(element.children);

  return masks;
};

/**
 * Compile a monotonic sensitivity clearance ceiling into a `#4`/`#13` `EditorLens`.
 *
 * - Blocks whose own label or non-text-maskable descendant subtree exceeds `clearance`
 *   are hidden via `blocks.where`.
 * - Text leaf spans carrying marks exceeding `clearance` inside an otherwise visible
 *   block are masked via `text.mask` (preserving complement non-interference on edits).
 * - `#1` records and fields whose row label or `SchemaRecordFieldAcl.sensitivity`
 *   exceeds `clearance` are filtered automatically via `LensSession`.
 * - `blocks.admitWrite` forbids unauthorized declassification (`afterLabel ⊒ beforeLabel`)
 *   when `allowDeclassify` is `false` (default).
 */
export const createSensitivityLens = (
  options: CreateSensitivityLensOptions
): EditorLens => {
  const lattice = options.lattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const clearance = lattice.normalize(options.clearance);
  const labelProperty = options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const redactionText = options.redactionText ?? '[REDACTED]';
  const allowDeclassify = options.allowDeclassify === true;
  const readOnly = options.readOnly === true;

  const baseLens = defineLens({
    blocks: {
      admitWrite: ({ before, kind, next }) => {
        if (readOnly) return false;
        if (kind === 'remove') {
          if (!before) return true;
          const beforeEff = computeNodeSubtreeSensitivity(
            before,
            lattice,
            labelProperty
          );

          return lattice.dominates(clearance, beforeEff);
        }
        if (kind === 'insert') {
          if (!next) return true;
          const nextStruct = computeElementStructuralSensitivity(
            next,
            lattice,
            labelProperty
          );

          return lattice.dominates(clearance, nextStruct);
        }
        if (!before || !next) return true;
        if (!allowDeclassify) {
          const beforeSubtree = computeNodeSubtreeSensitivity(
            before,
            lattice,
            labelProperty
          );
          const nextSubtree = computeNodeSubtreeSensitivity(
            next,
            lattice,
            labelProperty
          );

          if (!lattice.dominates(nextSubtree, beforeSubtree)) {
            return false;
          }
          const beforeOwn =
            readExplicitSensitivityLabelFailClosed(
              before,
              lattice,
              labelProperty
            ) ?? lattice.bottom;
          const nextOwn =
            readExplicitSensitivityLabelFailClosed(
              next,
              lattice,
              labelProperty
            ) ?? lattice.bottom;

          if (!lattice.dominates(nextOwn, beforeOwn)) {
            return false;
          }
        }

        return true;
      },
      readOnly,
      where: (block) => {
        const structural = computeElementStructuralSensitivity(
          block,
          lattice,
          labelProperty
        );

        return lattice.dominates(clearance, structural);
      },
    },
    ...(options.name ? { name: options.name } : {}),
    readOnly,
    records: {
      defaultAccess: readOnly ? 'read-only' : 'passthrough',
    },
    stateFields: readOnly ? 'read-only' : 'passthrough',
    text: {
      mask: (_text, element) =>
        collectTextMaskRanges(
          element,
          clearance,
          lattice,
          labelProperty,
          redactionText
        ),
    },
  });

  return attachLensSensitivity(
    baseLens,
    Object.freeze({
      allowDeclassify,
      clearance,
      labelProperty,
      lattice,
    })
  );
};
