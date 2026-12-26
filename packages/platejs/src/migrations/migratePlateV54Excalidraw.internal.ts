import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  isElementNode,
} from '../core';
import type { DocumentMigrationContext } from './document-migrations';
import type { AuthoredMark } from './documentMigrationAuthored.internal';
import { resolveV54BuiltIns } from './migratePlateV54BuiltIns.internal';
import { convertExcalidrawScene } from './migratePlateV54ExcalidrawScene.internal';
import {
  createStageMapping,
  forEachDocumentRoot,
  isRecord,
  mapDocumentRoots,
  pathKey,
  type PlateV54StageResult,
  withoutKeys,
} from './migratePlateV54Stage.internal';
import { migratePlateV54DrawingCodeText } from './migratePlateV54SuggestionData.internal';
import { BOARD_SHAPES_SLOT } from './migration-builtins.internal';
import { deriveDocumentValue, type Value } from './migration-schema.internal';

const collectExistingRootsAndShapeIds = (
  document: DocumentValue,
  usedRoots: Set<string>,
  usedShapeIds: Set<string>
) => {
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const shapeId = Reflect.get(node, 'shapeId');

      if (typeof shapeId === 'string' && shapeId.length > 0) {
        usedShapeIds.add(shapeId);
      }

      const childRoots = Reflect.get(node, 'childRoots');

      if (isRecord(childRoots)) {
        for (const rootKey of Object.values(childRoots)) {
          if (typeof rootKey === 'string' && rootKey.length > 0) {
            usedRoots.add(rootKey);
          }
        }
      }
      visit(node.children);
    }
  };

  forEachDocumentRoot(document, (children, root) => {
    if (root !== MAIN_ROOT_KEY) usedRoots.add(root);
    visit(children);
  });
};

const allocateBoardRootKey = (boardType: string, usedRoots: Set<string>) => {
  let index = 1;
  let candidate = `${boardType}:excalidraw-${index}`;

  while (usedRoots.has(candidate)) {
    index += 1;
    candidate = `${boardType}:excalidraw-${index}`;
  }
  usedRoots.add(candidate);

  return candidate;
};

export const migratePlateV54Excalidraw = ({
  document,
  target,
}: Pick<
  DocumentMigrationContext,
  'document' | 'target'
>): PlateV54StageResult => {
  if (target.schema.element('excalidraw')) {
    return { document };
  }

  const builtIns = resolveV54BuiltIns(target);
  const boardType = builtIns.board.board;
  const paragraphType = builtIns.elementType('paragraph');
  const imageType = builtIns.elementType('image');
  const boardRootContent = boardType
    ? target.schema.element(boardType)?.contentRoots[BOARD_SHAPES_SLOT]?.content
    : undefined;
  const allowedShapes =
    boardRootContent && !boardRootContent.allowsUnknownElements
      ? new Set(boardRootContent.allowedElementTypes)
      : null;

  const usedRoots = new Set<string>();
  const usedShapeIds = new Set<string>();
  let collected = false;
  const ensureCollected = () => {
    if (collected) return;
    collectExistingRootsAndShapeIds(document, usedRoots, usedShapeIds);
    collected = true;
  };

  const addedRoots: Record<string, Value> = {};
  const convertedPaths = new Map<string, Path>();

  const migrateElement = (
    input: ElementNode,
    path: Path,
    root: string
  ): ElementNode => {
    if (input.type === 'excalidraw') {
      const location = `${root}[${path.join(', ')}]`;

      if (!boardType) {
        throw new Error(
          `Plate v54 migration encountered a legacy "excalidraw" element at ${location}, which requires BaseBoardPlugin (and board shape plugins) to convert it to a board, or a custom "excalidraw" element plugin.`
        );
      }

      const authored = Reflect.get(input, 'authored') as
        | readonly AuthoredMark[]
        | undefined;

      if (
        authored?.some(
          (mark) =>
            mark.kind === 'format' &&
            (mark.key === 'data' || mark.key === 'width')
        )
      ) {
        throw new Error(
          `Plate v54 migration cannot keep the suggested change to the Excalidraw drawing at ${location}, because the board it becomes has no data or width property.`
        );
      }

      ensureCollected();
      const rootKey = allocateBoardRootKey(boardType, usedRoots);
      const { height, shapes } = convertExcalidrawScene({
        allowedShapes,
        boardTypes: builtIns.board,
        data: Reflect.get(input, 'data'),
        imageType,
        paragraphType,
        target,
        usedShapeIds,
      });

      addedRoots[rootKey] = shapes;
      convertedPaths.set(pathKey(root, path), path);

      return {
        ...withoutKeys(input, ['data', 'width']),
        childRoots: { [BOARD_SHAPES_SLOT]: rootKey },
        children: [migratePlateV54DrawingCodeText(input, '')],
        height,
        type: boardType,
      };
    }

    let changed = false;
    const nextChildren = input.children.map((child, index) => {
      if (!isElementNode(child)) return child;
      const migrated = migrateElement(child, [...path, index], root);

      if (migrated !== child) changed = true;

      return migrated;
    });

    return changed ? { ...input, children: nextChildren } : input;
  };

  const migrated = mapDocumentRoots(document, (children, root) => {
    let changed = false;
    const next = children.map((node, index) => {
      if (!isElementNode(node)) return node;
      const migratedNode = migrateElement(node, [index], root);

      if (migratedNode !== node) changed = true;

      return migratedNode;
    });

    return changed ? next : children;
  });

  if (Object.keys(addedRoots).length === 0) {
    return { document };
  }

  const nextDocument: DocumentValue = deriveDocumentValue(migrated, {
    roots: { ...migrated.roots, ...addedRoots },
  });

  const clampPoint = (point: Point): Point => {
    const root = point.root ?? MAIN_ROOT_KEY;

    for (let depth = point.path.length - 1; depth >= 1; depth -= 1) {
      const prefix = point.path.slice(0, depth);

      if (convertedPaths.has(pathKey(root, prefix))) {
        return {
          ...(point.root === undefined ? {} : { root: point.root }),
          offset: 0,
          path: [...prefix, 0],
        };
      }
    }

    return point;
  };

  return {
    document: nextDocument,
    ...createStageMapping(clampPoint, (root, path) => {
      for (let depth = path.length - 1; depth >= 1; depth -= 1) {
        const prefix = path.slice(0, depth);

        if (convertedPaths.has(pathKey(root, prefix))) {
          return prefix;
        }
      }

      return path;
    }),
  };
};
