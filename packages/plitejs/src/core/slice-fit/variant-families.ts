import type {
  ContentSlice,
  Descendant,
  Element,
  Range,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi, RangeApi } from '../../interfaces';
import { getDefined } from '../../internal/get-defined';
import { ContentSlice as ContentSliceValue } from '../content-slice';
import { canonicalizeElement } from '../representation';
import type { CompiledSchemaContentProgram } from '../schema-compiler';
import type { ContentFitter } from './content-fitting';
import type { SliceVariantFamily } from './frontier';
import type {
  SliceFitRuntimeTargetOptions,
  SliceFitterDependencies,
} from './types';

export const createVariantFamilyBuilder = <V extends Value>(
  deps: SliceFitterDependencies<V>,
  contentFitter: ContentFitter
) => {
  const {
    contentAllowsAt,
    createDeclarativeAndFill,
    elementUsesInlineContent,
    getCompiledElement,
    getDescendant,
    getEditor,
    getElementAncestors,
    getElementBehavior,
    getElementSlicePolicy,
    getElementType,
    schema,
  } = deps;
  const {
    allContentAllowed,
    contextsShareContent,
    fitClosedContent,
    getSliceEdgeOpenDepth,
  } = contentFitter;
  const getDeclarativeSchema = () => schema;

  const fitBlocksToLandingIndexes = (
    variant: ContentSlice,
    at: Range,
    root: string,
    rootChildren: readonly Descendant[],
    targetRootProgram: CompiledSchemaContentProgram | null
  ): readonly Descendant[] | null => {
    const targetSchema = getDeclarativeSchema();
    const [start, end] = RangeApi.edges(at);
    const blockPathOf = (path: readonly number[]) => {
      let blockPath = path.slice(0, -1);

      while (blockPath.length > 1) {
        const node = getDescendant(rootChildren, blockPath);

        if (!ElementApi.isElement(node) || !getElementBehavior(node).inline) {
          break;
        }
        blockPath = blockPath.slice(0, -1);
      }

      return blockPath;
    };
    const startBlockPath = blockPathOf(start.path);
    const endBlockPath = blockPathOf(end.path);
    const parentPath = startBlockPath.slice(0, -1);
    const endParentPath = endBlockPath.slice(0, -1);
    const startIndex = startBlockPath.at(-1);
    const parent = parentPath.length
      ? getDescendant(rootChildren, parentPath)
      : null;
    const content =
      targetSchema && parent && ElementApi.isElement(parent)
        ? targetSchema.elements.byType.get(getElementType(parent) ?? '')
            ?.content
        : targetSchema
          ? targetRootProgram
          : null;

    if (
      !targetSchema ||
      !content ||
      (!content.prefix && (variant.openStart !== 1 || variant.openEnd !== 1)) ||
      startIndex === undefined ||
      parentPath.length !== endParentPath.length ||
      parentPath.some((part, index) => part !== endParentPath[index]) ||
      variant.content.length === 0 ||
      variant.content.some((child) => !ElementApi.isElement(child))
    ) {
      return null;
    }

    const targetOptions: SliceFitRuntimeTargetOptions = {
      ancestors:
        parent && ElementApi.isElement(parent)
          ? [parent, ...getElementAncestors(rootChildren, parentPath)]
          : [],
      root,
    };
    const slotPastPrefix = ((content.prefix && content.remainder) || content)
      .defaultPlan;
    const fitted: Descendant[] = [];
    let changed = false;

    for (const [offset, descendant] of variant.content.entries()) {
      const sourceBlock = descendant as Element;
      const index = startIndex + offset;

      if (
        contentAllowsAt(
          targetSchema,
          content,
          sourceBlock,
          index,
          targetOptions
        )
      ) {
        fitted.push(sourceBlock);
        continue;
      }

      const slot =
        content.prefix?.[index] ??
        (slotPastPrefix?.kind === 'element' ? slotPastPrefix : null);
      if (!slot) return null;
      const shell = createDeclarativeAndFill(
        targetSchema,
        slot.type,
        slot.properties,
        new Set(),
        targetOptions
      );

      if (!contextsShareContent(shell, sourceBlock)) return null;
      const shellContent = targetSchema.elements.byType.get(slot.type)?.content;
      const children = shellContent
        ? fitClosedContent(
            targetSchema,
            shellContent,
            sourceBlock.children,
            {
              ancestors: [shell, ...(targetOptions.ancestors ?? [])],
              root,
            },
            true
          )
        : sourceBlock.children;

      if (!children) return null;
      fitted.push(
        Object.freeze({
          ...shell,
          children: Object.freeze([...children]),
        })
      );
      changed = true;
    }

    return changed ? fitted : null;
  };

  return (
    slice: ContentSlice,
    at: Range,
    root: string,
    rootChildren: readonly Descendant[],
    targetRootProgram: CompiledSchemaContentProgram | null
  ): readonly SliceVariantFamily[] => {
    const contents: Array<{
      allowOpen?: boolean;
      content: readonly Descendant[];
      cost: number;
      openEnd?: number;
      openStart?: number;
      priority: number;
    }> = [{ content: slice.content, cost: 0, priority: 0 }];
    const contentPrograms = new Map<
      CompiledSchemaContentProgram,
      Readonly<{ id: string; options: SliceFitRuntimeTargetOptions }>
    >();
    const declarative = getDeclarativeSchema();
    const rootProgram = targetRootProgram;

    if (rootProgram) {
      contentPrograms.set(rootProgram, {
        id: root === 'main' ? 'root' : `root:${root}`,
        options: { root },
      });
    }

    const [start, end] = RangeApi.edges(at);
    const nestedStructuralVariant = (() => {
      if (
        slice.openStart !== 0 ||
        slice.openEnd !== 0 ||
        slice.content.length !== 1
      ) {
        return null;
      }

      let targetPath = start.path.slice(0, -1);

      while (targetPath.length > 0) {
        const node = getDescendant(rootChildren, targetPath);

        if (!ElementApi.isElement(node) || !getElementBehavior(node).inline) {
          break;
        }

        targetPath = targetPath.slice(0, -1);
      }

      const target = getDescendant(rootChildren, targetPath);
      const targetParent = getDescendant(rootChildren, targetPath.slice(0, -1));
      const source = slice.content[0];

      if (
        targetPath.length < 2 ||
        !target ||
        !ElementApi.isElement(target) ||
        !elementUsesInlineContent(target) ||
        !targetParent ||
        !ElementApi.isElement(targetParent) ||
        elementUsesInlineContent(targetParent) ||
        !ElementApi.isElement(source)
      ) {
        return null;
      }

      const canOpenStructuralContext = (element: Element) => {
        const behavior = getElementBehavior(element);
        const policy = getElementSlicePolicy(element);

        return (
          !behavior.inline &&
          !behavior.isolating &&
          !behavior.void &&
          !policy.preserveContext &&
          !elementUsesInlineContent(element)
        );
      };

      if (!canOpenStructuralContext(source)) return null;

      let { children } = source;

      while (true) {
        const first = children[0];

        if (!first || !ElementApi.isElement(first)) return null;
        if (elementUsesInlineContent(first)) break;
        if (!canOpenStructuralContext(first)) return null;

        children = [...first.children, ...children.slice(1)];
      }

      const first = children[0];

      if (
        children.length < 2 ||
        !first ||
        !ElementApi.isElement(first) ||
        !children.every((child) => ElementApi.isElement(child)) ||
        getElementType(first) !== getElementType(target)
      ) {
        return null;
      }

      const last = children.at(-1);
      let endBlockPath = end.path.slice(0, -1);

      while (endBlockPath.length > 0) {
        const node = getDescendant(rootChildren, endBlockPath);

        if (!ElementApi.isElement(node) || !getElementBehavior(node).inline) {
          break;
        }

        endBlockPath = endBlockPath.slice(0, -1);
      }

      const endBlock = getDescendant(rootChildren, endBlockPath);
      const joinFitsLeafMax = (joined: Element, block: Element) => {
        const content = getCompiledElement(block)?.content;

        if (!content?.allowsText || content.max === null) return true;
        const endText = getDescendant(rootChildren, end.path);

        if (
          endBlockPath.length !== end.path.length - 1 ||
          !NodeApi.isText(endText)
        ) {
          return false;
        }
        const ancestors = endBlockPath
          .slice(0, -1)
          .map((_part, index) =>
            getDescendant(rootChildren, endBlockPath.slice(0, index + 1))
          )
          .filter((node): node is Element => ElementApi.isElement(node))
          .reverse();
        const canonical = canonicalizeElement(
          getEditor(),
          {
            ...joined,
            children: [
              ...joined.children,
              { ...endText, text: endText.text.slice(end.offset) },
              ...block.children.slice(getDefined(end.path.at(-1)) + 1),
            ],
          },
          root,
          ancestors
        );

        return canonical.children.length <= content.max;
      };
      const lastJoinsEndBlock =
        ElementApi.isElement(last) &&
        ElementApi.isElement(endBlock) &&
        getElementType(last) === getElementType(endBlock) &&
        endBlockPath.length === targetPath.length &&
        endBlockPath
          .slice(0, -1)
          .every((part, index) => part === targetPath[index]) &&
        joinFitsLeafMax(last, endBlock);

      return { children, openEnd: lastJoinsEndBlock ? 1 : 0 };
    })();

    if (nestedStructuralVariant) {
      contents.push({
        content: nestedStructuralVariant.children,
        cost: 0,
        openEnd: nestedStructuralVariant.openEnd,
        openStart: 1,
        priority: -1,
      });
    }

    for (let depth = start.path.length - 1; depth > 0; depth--) {
      const node = getDescendant(rootChildren, start.path.slice(0, depth));
      const type =
        node && ElementApi.isElement(node) ? getElementType(node) : null;
      const content = type
        ? declarative?.elements.byType.get(type)?.content
        : null;

      if (content && node && ElementApi.isElement(node)) {
        contentPrograms.set(content, {
          id: `element:${type}`,
          options: {
            ancestors: getElementAncestors(
              rootChildren,
              start.path.slice(0, depth),
              { includeTarget: true }
            ),
            root,
          },
        });
      }
    }

    if (
      (slice.openStart === 0 && slice.openEnd === 0) ||
      (slice.openStart === 1 && slice.openEnd === 1)
    ) {
      const landingBlocks = fitBlocksToLandingIndexes(
        slice,
        at,
        root,
        rootChildren,
        targetRootProgram
      );

      if (landingBlocks) {
        contents.push({
          allowOpen: true,
          content: landingBlocks,
          cost: 2,
          openEnd: slice.openEnd,
          openStart: slice.openStart,
          priority: 0,
        });
      }
    }

    for (const [content, { options }] of contentPrograms) {
      if (content.prefix) continue;

      const fitted = declarative
        ? fitClosedContent(declarative, content, slice.content, options)
        : null;

      if (
        fitted &&
        (fitted.length !== slice.content.length ||
          fitted.some((child, index) => child !== slice.content[index]))
      ) {
        contents.push({ content: fitted, cost: 2, priority: 0 });
      }
    }

    return contents.map(
      (
        { allowOpen, content, cost: contentCost, openEnd, openStart, priority },
        contentIndex
      ): SliceVariantFamily => {
        const preparedContent =
          contentIndex === 0
            ? slice
            : openStart === undefined || openEnd === undefined
              ? ContentSliceValue.closed(content)
              : ContentSliceValue.fromJSON({ content, openEnd, openStart });
        const baseOpenStart = preparedContent.openStart;
        const baseOpenEnd = preparedContent.openEnd;
        const targetTypes = new Set(
          start.path
            .slice(0, -1)
            .map((_part, index) =>
              getDescendant(rootChildren, start.path.slice(0, index + 1))
            )
            .filter((node): node is Element =>
              Boolean(node && ElementApi.isElement(node))
            )
            .map((element) => getElementType(element))
        );
        const canOpenInTargetContext = [content[0], content.at(-1)].some(
          (edge) =>
            ElementApi.isElement(edge) && targetTypes.has(getElementType(edge))
        );
        const canOpenAtRoot = declarative
          ? [declarative.primaryRoot, ...declarative.roots.values()].some(
              (compiledRoot) =>
                allContentAllowed(declarative, compiledRoot.content, content)
            )
          : content.every(
              (child) =>
                ElementApi.isElement(child) &&
                !getElementBehavior(child).inline &&
                child.children.every(
                  (grandchild) =>
                    NodeApi.isText(grandchild) ||
                    (ElementApi.isElement(grandchild) &&
                      getElementBehavior(grandchild).inline)
                )
            );
        const canOpenContent =
          (contentIndex === 0 || allowOpen === true) &&
          (slice.openStart > 0 ||
            slice.openEnd > 0 ||
            contents.length === 1 ||
            canOpenInTargetContext) &&
          (canOpenAtRoot || canOpenInTargetContext);
        const maxOpenStart = canOpenContent
          ? Math.max(
              baseOpenStart,
              getSliceEdgeOpenDepth(
                content,
                'start',
                (element) => targetTypes.has(getElementType(element)),
                true
              )
            )
          : baseOpenStart;
        const maxOpenEnd = canOpenContent
          ? Math.max(
              baseOpenEnd,
              getSliceEdgeOpenDepth(
                content,
                'end',
                (element) => targetTypes.has(getElementType(element)),
                true
              )
            )
          : baseOpenEnd;

        return Object.freeze({
          baseOpenEnd,
          baseOpenStart,
          contentCost,
          index: contentIndex,
          maxOpenEnd,
          maxOpenStart,
          priority,
          source: preparedContent,
        });
      }
    );
  };
};
