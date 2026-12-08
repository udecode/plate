import type {
  ContentSlice,
  Descendant,
  EditorDocumentValue,
  EditorSchemaRepairCode,
  Element,
  Range,
  RootKey,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi } from '../../interfaces';
import { getDefined } from '../../internal/get-defined';
import { ChangeDraft } from '../change/builder';
import { DocumentIndex } from '../change/document-index';
import { cloneFrozen } from '../clone';
import { ContentSlice as ContentSliceValue } from '../content-slice';
import { profileCoreDuration } from '../profiling';
import { constructCanonicalDocumentChange } from '../representation';
import {
  resolveCompiledSchemaProperty,
  resolveCompiledSchemaWrapperPlan,
  type CompiledEditorSchema,
  type CompiledSchemaContentProgram,
} from '../schema-compiler';
import { EditorSchemaValidationError } from '../schema-validation';
import { snapshotEditorJsonValue } from '../value-codec';
import {
  type EditorSchemaModelLocation,
  type EditorSchemaRepair,
  schemaModelLocation,
  schemaRepair,
} from './fit-report';
import type { RootFitPathProvenance } from './provenance';
import type {
  InternalSliceFitOptions,
  SliceFitRuntimeTargetOptions,
  SliceFitterDependencies,
} from './types';

export const createContentFitter = <V extends Value>(
  deps: SliceFitterDependencies<V>
) => {
  const {
    canContain,
    contentAllows,
    contentAllowsAt,
    createDeclarativeAndFill,
    elementUsesInlineContent,
    getCompiledElement,
    getDocumentRoot,
    getEditor,
    getElementBehavior,
    getElementContentRoots,
    getElementSlicePolicy,
    getElementType,
    indexConstructedRoot,
    isSetValuedProperty,
    schema,
    schemaApi: api,
    validateDeclarativeChildren,
  } = deps;
  const getDeclarativeSchema = () => schema;
  const contentSchema = { getElementBehavior, getElementContentRoots };

  const isGridCell = (element: Element) => {
    const structure = getCompiledElement(element)?.structure;

    return structure?.kind === 'grid' && structure.role === 'cell';
  };

  const reportRepair = (
    options: SliceFitRuntimeTargetOptions,
    repair: Readonly<{
      code: EditorSchemaRepairCode;
      impact: EditorSchemaRepair['impact'];
      outputs?: readonly EditorSchemaModelLocation[];
    }>,
    sources: readonly Descendant[] = []
  ) => {
    const { report } = options;

    report?.repairs.push(
      schemaRepair({
        ...repair,
        inputs: sources.flatMap((node) =>
          report
            .inputsOf(node)
            .map((path) => schemaModelLocation(options.root ?? 'main', path))
        ),
        owner: 'grammar',
      })
    );
  };

  const allContentAllowed = (
    candidateSchema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    source: readonly Descendant[],
    from = 0,
    to = source.length
  ) => {
    const allowedByKind = new Map<string | null, boolean>();

    for (let index = from; index < to; index++) {
      const child = source[index];
      const kind = NodeApi.isText(child) ? null : (getElementType(child) ?? '');
      let allowed = allowedByKind.get(kind);

      if (allowed === undefined) {
        allowed = contentAllows(candidateSchema, content, child);
        allowedByKind.set(kind, allowed);
      }
      if (!allowed) return false;
    }

    return true;
  };

  const acceptsReplacement = (
    candidateSchema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    children: readonly Descendant[],
    from: number,
    to: number,
    inserted: readonly Descendant[],
    options: SliceFitRuntimeTargetOptions
  ) => {
    const shift = to - from - inserted.length;
    const length = children.length - shift;
    const prefix = (content.remainder && content.prefix) || [];
    const rest = (content.prefix && content.remainder) || content;
    const start = prefix.length;

    for (const index of prefix.keys()) {
      const child =
        index < from
          ? children[index]
          : index < from + inserted.length
            ? inserted[index - from]
            : children[index + shift];

      if (
        !child ||
        !contentAllowsAt(candidateSchema, content, child, index, options)
      ) {
        return false;
      }
    }

    return (
      length - start >= rest.min &&
      (rest.max === null || length - start <= rest.max) &&
      (content.max === null || length <= content.max) &&
      allContentAllowed(candidateSchema, rest, children, start, from) &&
      allContentAllowed(
        candidateSchema,
        rest,
        inserted,
        Math.max(start - from, 0)
      ) &&
      allContentAllowed(
        candidateSchema,
        rest,
        children,
        Math.max(start + shift, to)
      )
    );
  };

  const createDefaultForContent = (
    innerSchema: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    creating: ReadonlySet<string>,
    options: SliceFitRuntimeTargetOptions
  ): Descendant | null => {
    const plan = content.defaultPlan;

    if (plan?.kind === 'text') return { text: '' };
    if (!plan || creating.has(plan.type)) return null;

    return createDeclarativeAndFill(
      innerSchema,
      plan.type,
      plan.properties,
      creating,
      options
    );
  };

  const fitDirectContent = (
    innerSchema2: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    source: readonly Descendant[],
    createdDefaults: readonly Descendant[] = [],
    options: SliceFitRuntimeTargetOptions = {},
    indexOffset = 0
  ): readonly Descendant[] | null => {
    if (content.prefix && content.remainder) {
      const fitted: Descendant[] = [];
      let consumed = 0;

      for (const [index, slot] of content.prefix.entries()) {
        const candidate = source[consumed];

        if (
          candidate &&
          contentAllowsAt(innerSchema2, content, candidate, index, options)
        ) {
          fitted.push(candidate);
          consumed += 1;
          continue;
        }

        fitted.push(
          createDeclarativeAndFill(
            innerSchema2,
            slot.type,
            slot.properties,
            new Set(),
            options
          )
        );
        reportRepair(options, {
          code: 'insert-required-content',
          impact: 'lossless',
          outputs: [
            schemaModelLocation(options.root ?? 'main', [
              ...(options.path ?? []),
              indexOffset + fitted.length - 1,
            ]),
          ],
        });
      }

      const remainder = fitDirectContent(
        innerSchema2,
        content.remainder,
        source.slice(consumed),
        [],
        options,
        indexOffset + fitted.length
      );

      if (
        !remainder ||
        (content.max !== null && fitted.length + remainder.length > content.max)
      ) {
        return null;
      }

      return Object.freeze([...fitted, ...remainder]);
    }

    if (
      (content.max !== null && source.length > content.max) ||
      !allContentAllowed(innerSchema2, content, source)
    ) {
      return null;
    }

    const fitted = [...source];

    while (fitted.length < content.min) {
      const createdDefault = createdDefaults[fitted.length];
      const child =
        createdDefault && contentAllows(innerSchema2, content, createdDefault)
          ? createdDefault
          : createDefaultForContent(innerSchema2, content, new Set(), options);

      if (!child) return null;
      fitted.push(child);
      reportRepair(options, {
        code: 'insert-required-content',
        impact: 'lossless',
        outputs: [
          schemaModelLocation(options.root ?? 'main', [
            ...(options.path ?? []),
            indexOffset + fitted.length - 1,
          ]),
        ],
      });
    }

    return Object.freeze(fitted);
  };

  const createWrappedContent = (
    innerSchema3: CompiledEditorSchema,
    wrappers: readonly string[],
    source: readonly Descendant[],
    options: SliceFitRuntimeTargetOptions = {},
    parentContent?: CompiledSchemaContentProgram
  ): readonly Descendant[] | null => {
    const created: Element[] = [];
    const ancestorsByDepth: Element[][] = [];
    const ancestors = [...(options.ancestors ?? [])];
    let currentProgram = parentContent;

    for (const type of wrappers) {
      const slot = currentProgram?.prefix?.find((entry) => entry.type === type);
      const properties =
        currentProgram?.defaultPlan?.kind === 'element' &&
        currentProgram.defaultPlan.type === type &&
        currentProgram.defaultPlan.properties
          ? currentProgram.defaultPlan.properties
          : slot && Object.keys(slot.properties).length > 0
            ? slot.properties
            : undefined;
      const wrapper = createDeclarativeAndFill(
        innerSchema3,
        type,
        properties,
        new Set(),
        {
          ancestors,
          root: options.root,
        },
        []
      );

      created.push(wrapper);
      ancestorsByDepth.push([wrapper, ...ancestors]);
      ancestors.unshift(wrapper);
      currentProgram =
        innerSchema3.elements.byType.get(type)?.content ?? undefined;
    }

    let children = [...source];

    for (let index = created.length - 1; index >= 0; index -= 1) {
      const wrapper = getDefined(created[index]);
      const content = getCompiledElement(wrapper)?.content;
      const fitted = content
        ? fitDirectContent(innerSchema3, content, children, [], {
            ...options,
            ancestors: ancestorsByDepth[index],
          })
        : children;

      if (!fitted) return null;
      children = [{ ...wrapper, children: [...fitted] }];
    }

    if (wrappers.length > 0) {
      reportRepair(
        options,
        {
          code: 'wrap-content',
          impact: 'lossless',
          outputs: [
            schemaModelLocation(options.root ?? 'main', options.path ?? []),
          ],
        },
        source
      );
    }

    return children;
  };

  const wrapperGroupHasCapacity = (
    innerSchema4: CompiledEditorSchema,
    wrappers: readonly string[],
    existing: readonly Descendant[],
    candidate: Descendant
  ) => {
    const innermost = wrappers.at(-1);
    const content = innermost
      ? innerSchema4.elements.byType.get(innermost)?.content
      : null;

    if (!content) return true;
    const { prefix, remainder } = content;

    if (!prefix || !remainder) {
      return content.max === null || existing.length < content.max;
    }

    const combined = [...existing, candidate];
    let consumed = 0;

    for (const [index] of prefix.entries()) {
      const item = combined[consumed];

      if (item && contentAllowsAt(innerSchema4, content, item, index)) {
        consumed += 1;
      }
    }

    const rest = combined.slice(consumed);

    if (remainder.max !== null && rest.length > remainder.max) {
      return false;
    }
    if (content.max !== null && prefix.length + rest.length > content.max) {
      return false;
    }

    return rest.every((item) => contentAllows(innerSchema4, remainder, item));
  };

  const findWrapping = (
    parent: Element,
    child: Descendant
  ): readonly string[] | null => {
    const innerSchema4 = getDeclarativeSchema();
    const parentType = getElementType(parent);
    const childType = NodeApi.isText(child) ? null : getElementType(child);

    if (
      !innerSchema4 ||
      !parentType ||
      (!NodeApi.isText(child) && !childType)
    ) {
      return canContain(parent, child) ? [] : null;
    }

    return resolveCompiledSchemaWrapperPlan(
      innerSchema4,
      `element:${parentType}`,
      childType
    );
  };

  const findWrappingForContent = (
    innerSchema5: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    child: Descendant,
    options: SliceFitRuntimeTargetOptions
  ): readonly string[] | null => {
    if (contentAllows(innerSchema5, content, child)) return [];
    const childType = NodeApi.isText(child) ? null : getElementType(child);

    if (!NodeApi.isText(child) && !childType) return null;

    const ancestors: string[] = [];

    for (const ancestor of options.ancestors ?? []) {
      const type = getElementType(ancestor);

      if (type) ancestors.push(type);
    }

    return resolveCompiledSchemaWrapperPlan(
      innerSchema5,
      content,
      childType,
      false,
      {
        ancestors,
        root: options.root && options.root !== 'main' ? options.root : null,
      }
    );
  };

  const recordSubtreeOrigins = (
    children: readonly Descendant[],
    fitOrigins: NonNullable<SliceFitRuntimeTargetOptions['fitOrigins']>
  ): void => {
    for (const child of children) {
      fitOrigins.record(child, child);
      if (ElementApi.isElement(child) && child.children.length > 0) {
        recordSubtreeOrigins(child.children, fitOrigins);
      }
    }
  };

  const fitClosedNode = (
    innerSchema6: CompiledEditorSchema,
    node: Descendant,
    options: SliceFitRuntimeTargetOptions,
    coerceDefaultShell = true
  ): Descendant | null => {
    const retainOrigin = (output: Descendant, subtree = false) => {
      const { fitOrigins } = options;

      if (!fitOrigins) return output;
      fitOrigins.record(output, node);
      if (subtree && ElementApi.isElement(node) && node.children.length > 0) {
        recordSubtreeOrigins(node.children, fitOrigins);
      }

      return output;
    };

    if (NodeApi.isText(node)) return retainOrigin(node);

    const type = getElementType(node);
    const element = type ? innerSchema6.elements.byType.get(type) : undefined;

    if (!element) {
      return innerSchema6.unknown === 'preserve'
        ? retainOrigin(node, true)
        : null;
    }
    if (!element.content) return retainOrigin(node, true);

    const children = fitClosedContent(
      innerSchema6,
      element.content,
      node.children,
      {
        ancestors: [node, ...(options.ancestors ?? [])],
        fitOrigins: options.fitOrigins,
        path: options.path,
        report: options.report,
        root: options.root,
      },
      coerceDefaultShell,
      false,
      0,
      false,
      coerceDefaultShell
    );

    if (!children) return null;
    if (
      children.length === node.children.length &&
      children.every((child, index) => child === node.children[index])
    ) {
      return retainOrigin(node);
    }

    return retainOrigin({ ...node, children: [...children] });
  };

  const fitClosedDefaultShell = (
    innerSchema7: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    node: Element,
    options: SliceFitRuntimeTargetOptions
  ): Element | null => {
    const plan = content.defaultPlan;

    if (plan?.kind !== 'element') return null;
    const shell = createDeclarativeAndFill(
      innerSchema7,
      plan.type,
      plan.properties,
      new Set(),
      options,
      []
    );
    const shellContent = innerSchema7.elements.byType.get(plan.type)?.content;

    if (!shellContent) return null;
    const children = fitClosedContent(
      innerSchema7,
      shellContent,
      node.children,
      {
        ancestors: [shell, ...(options.ancestors ?? [])],
        fitOrigins: options.fitOrigins,
        path: options.path,
        report: options.report,
        root: options.root,
      },
      true
    );

    if (!children) return null;
    const fitted = { ...shell, children: [...children] } as Element;

    options.fitOrigins?.record(fitted, node);
    reportRepair(
      options,
      {
        code: 'replace-element-shell',
        impact: 'lossy',
        outputs: [
          schemaModelLocation(options.root ?? 'main', options.path ?? []),
        ],
      },
      [node]
    );

    return fitted;
  };

  function fitClosedContent(
    innerSchema7: CompiledEditorSchema,
    content: CompiledSchemaContentProgram,
    source: readonly Descendant[],
    options: SliceFitRuntimeTargetOptions = {},
    coerceDefaultShell = false,
    dropMisplacedText = false,
    indexOffset = 0,
    wrapTextOnly = false,
    coerceNestedDefaultShell = true
  ): readonly Descendant[] | null {
    if (content.prefix && content.remainder) {
      const fittedPrefix: Descendant[] = [];
      let consumed = 0;

      for (const [index, slot] of content.prefix.entries()) {
        const candidate = source[consumed];

        if (
          candidate &&
          contentAllowsAt(innerSchema7, content, candidate, index, options)
        ) {
          const closed = fitClosedNode(
            innerSchema7,
            candidate,
            {
              ...options,
              path: [
                ...(options.path ?? []),
                indexOffset + fittedPrefix.length,
              ],
            },
            coerceNestedDefaultShell
          );

          if (!closed) return null;
          fittedPrefix.push(closed);
          consumed += 1;
          continue;
        }

        fittedPrefix.push(
          createDeclarativeAndFill(
            innerSchema7,
            slot.type,
            slot.properties,
            new Set(),
            options
          )
        );
        reportRepair(options, {
          code: 'insert-required-content',
          impact: 'lossless',
          outputs: [
            schemaModelLocation(options.root ?? 'main', [
              ...(options.path ?? []),
              indexOffset + fittedPrefix.length - 1,
            ]),
          ],
        });
      }

      const remainder = fitClosedContent(
        innerSchema7,
        content.remainder,
        source.slice(consumed),
        options,
        false,
        dropMisplacedText,
        indexOffset + fittedPrefix.length,
        true,
        coerceNestedDefaultShell
      );

      if (
        !remainder ||
        (content.max !== null &&
          fittedPrefix.length + remainder.length > content.max)
      ) {
        return null;
      }

      return Object.freeze([...fittedPrefix, ...remainder]);
    }

    const groups: Array<{
      children: Descendant[];
      wrappers: readonly string[];
    }> = [];

    for (const [sourceIndex, sourceChild] of source.entries()) {
      const child = fitClosedNode(
        innerSchema7,
        sourceChild,
        {
          ...options,
          path: [...(options.path ?? []), indexOffset + sourceIndex],
        },
        coerceNestedDefaultShell
      );

      if (!child) return null;
      const directlyAllowed = contentAllows(innerSchema7, content, child);
      const canWrapChild =
        directlyAllowed ||
        !wrapTextOnly ||
        NodeApi.isText(child) ||
        getElementBehavior(child).inline;
      let wrappers = canWrapChild
        ? findWrappingForContent(innerSchema7, content, child, options)
        : null;
      let fittedChild = child;

      if (!wrappers && coerceDefaultShell && ElementApi.isElement(child)) {
        const shell = fitClosedDefaultShell(innerSchema7, content, child, {
          ...options,
          path: [...(options.path ?? []), indexOffset + sourceIndex],
        });

        if (shell) {
          fittedChild = shell;
          wrappers = [];
        }
      }

      if (!wrappers) {
        if (dropMisplacedText && NodeApi.isText(child)) {
          reportRepair(
            options,
            { code: 'drop-unplaceable-text', impact: 'lossy' },
            [sourceChild]
          );
          continue;
        }

        return null;
      }
      const previous = groups.at(-1);

      if (
        wrappers.length > 0 &&
        previous &&
        previous.wrappers.length === wrappers.length &&
        wrappers.every((type, index) => type === previous.wrappers[index]) &&
        wrapperGroupHasCapacity(
          innerSchema7,
          wrappers,
          previous.children,
          fittedChild
        )
      ) {
        previous.children.push(fittedChild);
      } else {
        groups.push({ children: [fittedChild], wrappers });
      }
    }

    const fitted: Descendant[] = [];

    for (const group of groups) {
      const children = createWrappedContent(
        innerSchema7,
        group.wrappers,
        group.children,
        {
          ...options,
          path: [...(options.path ?? []), indexOffset + fitted.length],
        },
        content
      );

      if (!children) return null;
      fitted.push(...children);
    }

    if (content.max !== null && fitted.length > content.max) return null;

    return fitDirectContent(
      innerSchema7,
      content,
      fitted,
      [],
      options,
      indexOffset
    );
  }

  const fitClosedSliceInterior = (
    innerSchema9: CompiledEditorSchema,
    slice: ContentSlice,
    root: RootKey,
    provenance?: RootFitPathProvenance,
    repairs?: EditorSchemaRepair[]
  ): ContentSlice | null => {
    const stage = provenance?.stage(slice.content);
    const report =
      stage && repairs ? { inputsOf: stage.inputsOf, repairs } : undefined;
    const visit = (
      children: readonly Descendant[],
      openStart: number,
      openEnd: number,
      ancestors: readonly Element[],
      parentPath: readonly number[]
    ): readonly Descendant[] | null => {
      let changed = false;
      const fitted: Descendant[] = [];

      for (const [index, child] of children.entries()) {
        const opensStart = openStart > 0 && index === 0;
        const opensEnd = openEnd > 0 && index === children.length - 1;
        let next: Descendant | null = child;

        if (!opensStart && !opensEnd) {
          next = fitClosedNode(innerSchema9, child, {
            ancestors,
            fitOrigins: stage?.origins,
            path: [...parentPath, index],
            report,
            root,
          });
        } else if (ElementApi.isElement(child)) {
          const nested = visit(
            child.children,
            opensStart ? openStart - 1 : 0,
            opensEnd ? openEnd - 1 : 0,
            [child, ...ancestors],
            [...parentPath, index]
          );

          if (!nested) return null;
          if (
            nested.length !== child.children.length ||
            nested.some(
              (node, childIndex) => node !== child.children[childIndex]
            )
          ) {
            next = { ...child, children: [...nested] };
          }
        }

        if (!next) return null;
        changed ||= next !== child;
        fitted.push(next);
      }

      return changed ? Object.freeze(fitted) : children;
    };
    const content = visit(
      slice.content,
      slice.openStart,
      slice.openEnd,
      [],
      []
    );

    if (!content) return null;
    if (content !== slice.content) stage?.advance(content);

    return content === slice.content
      ? slice
      : ContentSliceValue.withContent(slice, content, { open: 'preserve' });
  };

  const getSliceEdgeOpenDepth = (
    content: readonly Descendant[],
    edge: 'end' | 'start',
    canOpenPreservedContext: (element: Element) => boolean = () => false,
    preserveObjects = false
  ) => {
    let children = content;
    let depth = 0;

    while (children.length > 0) {
      const node = edge === 'start' ? children[0] : children.at(-1);

      if (!ElementApi.isElement(node)) break;

      const behavior = getElementBehavior(node);

      if (
        behavior.void ||
        (((preserveObjects && behavior.object) ||
          getElementSlicePolicy(node).preserveContext) &&
          !canOpenPreservedContext(node))
      ) {
        break;
      }

      depth += 1;
      ({ children } = node);
    }

    return depth;
  };

  const contextsShareContent = (left: Element, right: Element) => {
    if (getElementType(left) === getElementType(right)) return true;

    const leftBehavior = getElementBehavior(left);
    const rightBehavior = getElementBehavior(right);

    return (
      !leftBehavior.inline &&
      !rightBehavior.inline &&
      elementUsesInlineContent(left) &&
      elementUsesInlineContent(right)
    );
  };

  const fitDetachedContent = (
    fit: (slice: ContentSlice, options: InternalSliceFitOptions) => boolean,
    slice: ContentSlice,
    options: Readonly<{ parent: Element; root?: RootKey }>
  ): readonly Descendant[] | null => {
    const innerSchema10 = getDeclarativeSchema();
    const parentType = getElementType(options.parent);

    if (!innerSchema10 || !parentType) return null;
    const element = innerSchema10.elements.byType.get(parentType);

    if (!element?.content) return null;
    const parentContent = element.content;
    const root = options.root ?? 'main';
    const rootContext = {
      ancestors: [],
      root: root === 'main' ? null : root,
      type: parentType,
    };
    // The detached parent sits at a root, so it keeps the properties its type
    // takes there, a required one included, and drops any that target other
    // ancestors.
    const structuralParent: Element = {
      ...Object.fromEntries(
        Object.entries(options.parent).filter(
          ([key]) =>
            resolveCompiledSchemaProperty(
              innerSchema10,
              'element',
              key,
              rootContext
            ) !== null
        )
      ),
      children: options.parent.children,
      type: parentType,
      ...(element.contentRoots.size > 0 &&
      Object.hasOwn(options.parent, 'childRoots')
        ? {
            childRoots: (options.parent as { childRoots?: unknown }).childRoots,
          }
        : {}),
    };
    let parent = snapshotEditorJsonValue(
      structuralParent,
      'Detached slice-fit parent'
    );
    let virtualChildren = Object.freeze([parent]);
    let virtualDocument = DocumentIndex.fromValue(virtualChildren);
    let parentRange = virtualDocument.nodeRange([0]);
    let anchor = virtualDocument.pointAt(parentRange.from + 1, 1);
    let focus = virtualDocument.pointAt(parentRange.to - 1, -1);

    if (!anchor || !focus) {
      parent = snapshotEditorJsonValue(
        { ...parent, children: [{ text: '' }] },
        'Detached slice-fit parent'
      );
      virtualChildren = Object.freeze([parent]);
      virtualDocument = DocumentIndex.fromValue(virtualChildren);
      parentRange = virtualDocument.nodeRange([0]);
      anchor = virtualDocument.pointAt(parentRange.from + 1, 1);
      focus = virtualDocument.pointAt(parentRange.to - 1, -1);
    }

    if (!anchor || !focus) return null;

    const virtualValue = snapshotEditorJsonValue<EditorDocumentValue>(
      root === 'main'
        ? { children: [parent] }
        : { children: [], roots: { [root]: [parent] } },
      'Detached slice-fit document'
    );
    const builder = new ChangeDraft(virtualValue, {
      construct: (
        { after, before, change, indexedAfter, indexedBefore },
        preparation
      ) =>
        constructCanonicalDocumentChange(getEditor(), after, change, {
          before,
          fitPreparation: preparation,
          indexedAfter,
          indexedBefore,
          schema: api,
        }),
      indexConstructedRoot,
      isSetValued: (node, key, context) =>
        isSetValuedProperty(node, key, context),
      recordV4: false,
      validateConstructed: ({ after }) => {
        profileCoreDuration('slice-fit-content-validation', () => {
          const fittedParent = getDocumentRoot(
            after as EditorDocumentValue,
            root
          )[0];

          if (
            !fittedParent ||
            !ElementApi.isElement(fittedParent) ||
            getElementType(fittedParent) !== parentType
          ) {
            throw new EditorSchemaValidationError(
              'Detached slice fitting must retain its parent element.'
            );
          }
          const { children } = fittedParent;

          if (
            children.length < parentContent.min ||
            (parentContent.max !== null &&
              children.length > parentContent.max) ||
            !allContentAllowed(innerSchema10, parentContent, children)
          ) {
            throw new EditorSchemaValidationError(
              `Editor element "${parentType}" has invalid fitted content.`
            );
          }

          validateDeclarativeChildren(
            children,
            innerSchema10,
            root,
            [fittedParent],
            []
          );
        });
      },
    });
    const at: Range = {
      anchor: {
        offset: anchor.offset,
        path: [...anchor.path],
        ...(root === 'main' ? {} : { root }),
      },
      focus: {
        offset: focus.offset,
        path: [...focus.path],
        ...(root === 'main' ? {} : { root }),
      },
    };
    const innerInput = ContentSliceValue.fromJSON(slice);
    const contentBounds = {
      from: parentRange.from + 1,
      to: parentRange.to - 1,
    };
    const fitted = fit(slice, {
      builder,
      target: {
        at,
        contentBounds,
        ...(innerInput.openStart === 0 && innerInput.openEnd === 0
          ? { exactBounds: contentBounds }
          : {}),
        kind: 'range',
      },
    });

    if (!fitted) return null;

    try {
      const after = builder.value as EditorDocumentValue;
      const fittedParent = getDocumentRoot(after, root)[0];

      return fittedParent && ElementApi.isElement(fittedParent)
        ? cloneFrozen(fittedParent.children)
        : null;
    } catch (error) {
      if (error instanceof EditorSchemaValidationError) return null;
      throw error;
    }
  };

  return {
    acceptsReplacement,
    allContentAllowed,
    contentSchema,
    contextsShareContent,
    findWrapping,
    fitClosedContent,
    fitClosedNode,
    fitClosedSliceInterior,
    fitDetachedContent,
    fitDirectContent,
    getSliceEdgeOpenDepth,
    isGridCell,
  };
};

export type ContentFitter = ReturnType<typeof createContentFitter>;
