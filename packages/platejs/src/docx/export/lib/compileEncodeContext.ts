import {
  type Descendant,
  type ElementNode,
  isElementNode,
  type Path,
  type TextNode,
} from '../../../core';
import type {
  DocxEncodeContext,
  DocxFormatDiagnosticInput,
  PluginReference,
} from '../../internal/docxMappingTypes.internal';
import {
  createPluginFormatModelView,
  readNamedRootChildren,
} from '../../internal/plateAdapter.internal';
import {
  createFragment,
  type PendingBlock,
  type PendingInline,
} from './compileAstTypes';
import type { ElementEncoderEntry } from './compileFormatRegistry';
import { indexStoryTree } from './compileStoryHelpers';
import type { StoryLowerer } from './compileStoryLowering';
import type { DecorationSlice, StoryCompileState } from './compileStoryRuntime';
import { reviewTargetKey } from './reviewProjection';

const visitLeafTextNodes = (
  nodes: readonly Descendant[],
  parentPath: Path,
  onText: (node: TextNode, path: Path) => void
): void => {
  nodes.forEach((child, index) => {
    const childPath = [...parentPath, index];

    if (isElementNode(child)) {
      visitLeafTextNodes(child.children, childPath, onText);
    } else {
      onText(child, childPath);
    }
  });
};

export const coverVoidBlockReviewRuns = (
  state: StoryCompileState,
  element: ElementNode,
  root: string,
  path: Path
): void => {
  const { review, voidCoveredReviewRuns } = state;

  if (!review) return;
  visitLeafTextNodes(element.children, path, (_node, childPath) => {
    const run = review.runsByTarget.get(
      reviewTargetKey(root, 'text', childPath)
    );

    if (run) voidCoveredReviewRuns.add(run);
  });
};

export const compileVoidTextAnchors = (
  state: StoryCompileState,
  element: ElementNode,
  root: string,
  path: Path,
  occurrence: number,
  rootsUsed: Set<string>
): PendingInline[] => {
  const { sharedOrderCounter } = state;
  const anchors: PendingInline[] = [];

  visitLeafTextNodes(element.children, path, (child, childPath) => {
    rootsUsed.add(root);
    sharedOrderCounter.value += 1;
    anchors.push({
      kind: 'voidAnchor',
      provenance: {
        length: child.text.length,
        occurrence,
        order: sharedOrderCounter.value,
        path: childPath,
        pathKey: childPath.join(','),
        root,
      },
    });
  });

  return anchors;
};

export type EncodeListCallbacks = Readonly<{
  compileBlockList: (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ) => PendingBlock[];
  compileInlineList: (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ) => PendingInline[];
}>;

export const createEncodeContext = (
  state: StoryCompileState,
  lowerer: StoryLowerer,
  callbacks: EncodeListCallbacks,
  element: ElementNode,
  root: string,
  path: Path,
  occurrence: number,
  rootStack: readonly string[],
  encoder: ElementEncoderEntry,
  decorations: readonly DecorationSlice[]
): DocxEncodeContext => {
  const {
    childrenLocations,
    nextOccurrence,
    nodeLocations,
    readFormatContext,
    runtime,
    storyDocument,
    storyRuntime,
  } = state;
  const readSchema = storyRuntime.schema;
  const resolveChildrenLocation = (
    children: readonly Descendant[] | undefined
  ) => {
    const targetNodes = children ?? element.children;
    const direct = childrenLocations.get(targetNodes);
    const first =
      !direct && targetNodes.length > 0
        ? nodeLocations.get(targetNodes[0])
        : undefined;
    const loc = direct
      ? direct
      : first
        ? { parentPath: first.path.slice(0, -1), root: first.root }
        : { parentPath: path, root };
    const isNewRoot = loc.root !== root;

    return {
      nodes: targetNodes,
      occ: isNewRoot ? nextOccurrence(loc.root) : occurrence,
      parentPath: loc.parentPath,
      root: loc.root,
      stack: isNewRoot ? [...rootStack, loc.root] : rootStack,
    };
  };

  return {
    ...readFormatContext(root, encoder.owner),
    ...createPluginFormatModelView(storyDocument, element, path, root),
    contentRoot: (slot: string) => {
      const targetRoot = readSchema.getElementContentRoots(element)[slot];

      if (!targetRoot) {
        throw new Error(
          `Element "${element.type}" does not own content root slot "${slot}".`
        );
      }
      if (rootStack.includes(targetRoot)) {
        throw new Error(
          `Content root "${targetRoot}" cannot recursively render itself.`
        );
      }
      const rootNodes = readNamedRootChildren(storyDocument.roots, targetRoot);

      if (!rootNodes) return [];
      if (!childrenLocations.has(rootNodes)) {
        indexStoryTree(
          rootNodes,
          targetRoot,
          [],
          nodeLocations,
          childrenLocations
        );
      }

      return rootNodes;
    },
    encodeBlocks: (children?: readonly Descendant[]) => {
      const r = resolveChildrenLocation(children);
      const rootsUsed = new Set<string>();
      const blocks = callbacks.compileBlockList(
        r.nodes,
        r.root,
        r.parentPath,
        r.occ,
        r.stack,
        rootsUsed
      );

      return blocks.length > 0
        ? [createFragment({ blocks, kind: 'blocks', rootsUsed })]
        : [];
    },
    encodeInlines: (children?: readonly Descendant[]) => {
      const r = resolveChildrenLocation(children);
      const rootsUsed = new Set<string>();
      const inlines = callbacks.compileInlineList(
        r.nodes,
        r.root,
        r.parentPath,
        r.occ,
        r.stack,
        decorations,
        rootsUsed
      );

      return inlines.length > 0
        ? [createFragment({ inlines, kind: 'inlines', rootsUsed })]
        : [];
    },
    key: (target?: Descendant) => storyRuntime.key(root, target ?? element),
    node: element,
    readPlugin: ((plugin?: PluginReference) =>
      storyRuntime.readPlugin(
        root,
        plugin ?? runtime.plugins[encoder.plugin]
      )) as DocxEncodeContext['readPlugin'],
    report: (input: DocxFormatDiagnosticInput) =>
      lowerer.pushFormatDiagnostic(input, root, path),
  };
};
