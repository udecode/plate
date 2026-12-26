import type { ContentSlice, ElementNode, RootKey } from '../../../core';
import { resolveLossPolicy } from '../../../interchange/conversion-laws';
import type { Nodes, Parent, Root } from '../mdast';
import { convertNodesSerialize } from '../serializer/convertNodesSerialize';
import { finishMarkdownLists } from '../serializer/listToMdastTree';
import type {
  EditorDocumentValue,
  MarkdownAstEncodePolicy,
  MarkdownAstEncodeResult,
  MarkdownDiagnostic,
  MarkdownSerializePolicy,
  MarkdownSerializeResult,
} from '../types';
import type { SerializeMdContext } from './conversionTypes';
import {
  createFrontmatterMdastNode,
  prependFrontmatterNode,
} from './markdownAst';
import { collectSafeBareLinks, withBareLinks } from './markdownBareLinks';
import {
  createMarkdownModelLocator,
  MarkdownDiagnostics,
} from './markdownDiagnostics';
import { isGfmAlertText } from './markdownEscapes';
import { MARKDOWN_FRONTMATTER_KEY } from './markdownFrontmatter';
import {
  getMarkdownParser,
  hasOnlyKnownLocalRemarkPlugins,
  readCommonMark,
  supportsBareAutolinks,
} from './markdownParser';
import { allocateMarkdownFootnoteLabels } from './markdownReferences';
import {
  createConversionContext,
  getMergedOptionsSerialize,
  type MarkdownRuntime,
} from './markdownRuntime';
import { cleanMarkdownDestinations, writeMathSafely } from './markdownSafety';
import {
  FRONTMATTER_OMITTED_MESSAGES,
  type MarkdownFrontmatterOmitted,
  writeMarkdownDocument,
  writeStoredMarkdownFrontmatter,
} from './markdownSerializeFrontmatter';
import {
  createFallbackMarkdownStringifier,
  getMarkdownStringifier,
  type MarkdownWriterExtension,
} from './markdownStringifier';

const printsNoText = (node: Nodes): boolean =>
  node.type === 'html' || node.type === 'text'
    ? node.value === ''
    : node.type === 'table'
      ? node.children.every((row) => row.children.length === 0)
      : node.type === 'list' || node.type === 'tableRow'
        ? node.children.length === 0
        : (node.type === 'emphasis' ||
            node.type === 'paragraph' ||
            node.type === 'strong' ||
            node.type === 'tableCell') &&
          node.children.every(printsNoText);

const dropUnwritableMarkdownNodes = (
  parent: { children: Parent['children'] },
  writable: ReadonlySet<string>,
  configuredWriters: ReadonlySet<string>,
  report: (nodeType: string) => void
) => {
  parent.children = parent.children.filter((child) => {
    if (!writable.has(child.type)) {
      report(child.type);
      return false;
    }
    if ('children' in child && !configuredWriters.has(child.type)) {
      dropUnwritableMarkdownNodes(child, writable, configuredWriters, report);
    }
    return true;
  });
};

const collectUnwritableMarkdownKinds = (
  parent: { children: Parent['children'] },
  writable: ReadonlySet<string>,
  unwritable: Set<string>
) => {
  for (const child of parent.children) {
    if (!writable.has(child.type)) {
      unwritable.add(child.type);
    }
    if ('children' in child) {
      collectUnwritableMarkdownKinds(child, writable, unwritable);
    }
  }
};

const lowerGfmAlertTextToHtml = (parent: { children: Parent['children'] }) => {
  for (let index = 0; index < parent.children.length; index++) {
    const child = parent.children[index];

    if (child.type === 'inlineCode' && child.value === '') {
      parent.children.splice(index, 1);
      index -= 1;
      continue;
    }
    if (child.type === 'text' && isGfmAlertText(child)) {
      parent.children[index] = { type: 'html', value: child.value };
      continue;
    }
    if ('children' in child) {
      lowerGfmAlertTextToHtml(child);
    }
  }
};

const buildMarkdownAstBody = (context: SerializeMdContext): Root => {
  const tree: Root = {
    children: convertNodesSerialize(context.value, context),
    type: 'root',
  };

  finishMarkdownLists(tree, context);
  cleanMarkdownDestinations(tree, {
    lossPolicy: context.lossPolicy,
    phase: 'serialize',
    report: context.report,
  });
  allocateMarkdownFootnoteLabels(tree, (label) =>
    context.report({
      action: 'replaced',
      code: 'markdown-unsupported-node',
      impact: 'lossy',
      message: `Footnote reference "${label}" has no definition in the output and reads back as text.`,
      nodeType: 'footnoteReference',
      owner: 'markdown',
      phase: 'serialize',
      severity: 'warning',
    })
  );

  return tree;
};

const writeMarkdownBody = (
  runtime: MarkdownRuntime,
  context: SerializeMdContext
) => {
  const stringifier = getMarkdownStringifier(
    runtime,
    context.remarkStringifyOptions
  );
  const tree = buildMarkdownAstBody(context);

  lowerGfmAlertTextToHtml(tree);

  const transformed = stringifier.processor.runSync(tree);

  writeMathSafely(transformed, readCommonMark);

  const reportUnwritable = (nodeType: string) =>
    context.report({
      action: 'dropped',
      code: 'markdown-unsupported-node',
      impact: 'lossy',
      message: `Markdown cannot write "${nodeType}": no configured remark plugin serializes it.`,
      nodeType,
      owner: 'markdown',
      phase: 'serialize',
      severity: context.lossPolicy === 'allow' ? 'warning' : 'error',
    });

  // mdast-util-to-markdown's own writers write every child and read its
  // neighbors' output, so a child no writer handles leaves the tree before
  // they run. A configured writer may write its children itself, so a node
  // under one reports only when that writer reaches it.
  if (!stringifier.configuredWriters.has('root')) {
    dropUnwritableMarkdownNodes(
      transformed,
      stringifier.writable,
      stringifier.configuredWriters,
      reportUnwritable
    );
  }
  const unwritableKinds = new Set<string>();

  collectUnwritableMarkdownKinds(
    transformed,
    stringifier.writable,
    unwritableKinds
  );

  let { processor } = stringifier;

  if (unwritableKinds.size > 0) {
    const unwritable: MarkdownWriterExtension & {
      handlers: Record<string, (node: { type: string }) => string>;
    } = { handlers: {} };

    for (const nodeType of unwritableKinds) {
      unwritable.handlers[nodeType] = (node) => {
        reportUnwritable(node.type);

        return '';
      };
    }
    processor = createFallbackMarkdownStringifier(stringifier, unwritable);
  }

  const written = transformed.children.filter(
    (node) => !unwritableKinds.has(node.type)
  );
  const canWriteBareLinks =
    context.remarkStringifyOptions?.resourceLink !== true &&
    !stringifier.configuredWriters.has('link') &&
    supportsBareAutolinks(runtime) &&
    hasOnlyKnownLocalRemarkPlugins(runtime);
  const bareLinks = canWriteBareLinks
    ? collectSafeBareLinks(transformed, {
        parse: (source) => getMarkdownParser(runtime).parse(source),
        stringify: (node) => processor.stringify(node),
      })
    : new Set<never>();

  return {
    data: withBareLinks(bareLinks, () => processor.stringify(transformed)),
    emptyRootHasBom: stringifier.emptyRootHasBom,
    lastKind: written.findLast((node) => !printsNoText(node))?.type,
  };
};

const reportDocumentMetadataDiagnostics = (
  document: EditorDocumentValue,
  readRoots: ReadonlySet<RootKey>,
  frontmatterReason: MarkdownFrontmatterOmitted['reason'] | null,
  lossPolicy: 'allow' | 'reject' | undefined,
  serialized: MarkdownDiagnostics,
  initialDiagnostics: readonly MarkdownDiagnostic[]
): MarkdownDiagnostics => {
  const diagnostics = new MarkdownDiagnostics(initialDiagnostics);

  Object.keys(document.roots ?? {})
    .filter((root) => !readRoots.has(root))
    .sort()
    .forEach((root) => {
      diagnostics.report({
        code: 'markdown-unsupported-root',
        impact: 'lossy',
        message: `Semantic Markdown omits document root "${root}".`,
        root,
        severity: 'warning',
      });
    });
  if (frontmatterReason !== null) {
    diagnostics.report({
      code: 'markdown-frontmatter-omitted',
      impact: 'lossy',
      message: `Markdown omits the front matter block at document metadata "${MARKDOWN_FRONTMATTER_KEY}": ${FRONTMATTER_OMITTED_MESSAGES[frontmatterReason]}.`,
      reason: frontmatterReason,
      severity: lossPolicy === 'allow' ? 'warning' : 'error',
    });
  }
  Object.keys(document.meta ?? {})
    .filter((key) => key !== 'authored' && key !== MARKDOWN_FRONTMATTER_KEY)
    .sort()
    .forEach((key) => {
      diagnostics.report({
        code: 'markdown-unsupported-metadata',
        impact: 'lossy',
        key,
        message: `Semantic Markdown omits document metadata "${key}".`,
        severity: 'warning',
      });
    });
  serialized.all().forEach(diagnostics.report);

  return diagnostics;
};

const runDocumentSerialize = <TValue>(
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  lossPolicy: 'allow' | 'reject' | undefined,
  initialDiagnostics: readonly MarkdownDiagnostic[],
  internalOptions: Readonly<{ skipAssertDocument?: boolean }> | undefined,
  build: (
    readRoots: Set<RootKey>,
    serialized: MarkdownDiagnostics
  ) => Readonly<{
    frontmatterReason: MarkdownFrontmatterOmitted['reason'] | null;
    value: TValue;
  }>
): Readonly<{ diagnostics: MarkdownDiagnostics; value: TValue }> => {
  if (!internalOptions?.skipAssertDocument) {
    runtime.state.schema.assertDocument(document);
  }
  const readRoots = new Set<RootKey>();
  const serialized = new MarkdownDiagnostics();
  const { frontmatterReason, value } = build(readRoots, serialized);
  const diagnostics = reportDocumentMetadataDiagnostics(
    document,
    readRoots,
    frontmatterReason,
    lossPolicy,
    serialized,
    initialDiagnostics
  );

  return { diagnostics, value };
};

const finishMarkdownSerialize = (
  data: string,
  diagnostics: MarkdownDiagnostics
): MarkdownSerializeResult => {
  const failure = diagnostics.failure();

  if (failure) return Object.freeze({ diagnostics: failure, ok: false });

  return Object.freeze({
    data,
    diagnostics: diagnostics.warnings(),
    ok: true,
  });
};

export const serializeMarkdownWithRuntime = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  options: MarkdownSerializePolicy = {},
  initialDiagnostics: readonly MarkdownDiagnostic[] = [],
  internalOptions?: Readonly<{ skipAssertDocument?: boolean }>
): MarkdownSerializeResult => {
  const { diagnostics, value } = runDocumentSerialize(
    runtime,
    document,
    options.lossPolicy,
    initialDiagnostics,
    internalOptions,
    (readRoots, serialized) => {
      const frontmatter = writeStoredMarkdownFrontmatter(document);
      const context = getMergedOptionsSerialize(
        runtime,
        options,
        document,
        serialized,
        readRoots
      );

      return {
        frontmatterReason:
          frontmatter && 'reason' in frontmatter ? frontmatter.reason : null,
        value: writeMarkdownDocument(
          runtime,
          context,
          frontmatter && 'block' in frontmatter ? frontmatter.block : null,
          () => writeMarkdownBody(runtime, context)
        ),
      };
    }
  );

  return finishMarkdownSerialize(value, diagnostics);
};

export const encodeMdastWithRuntime = (
  runtime: MarkdownRuntime,
  document: EditorDocumentValue,
  options: MarkdownAstEncodePolicy = {},
  initialDiagnostics: readonly MarkdownDiagnostic[] = [],
  internalOptions?: Readonly<{ skipAssertDocument?: boolean }>
): MarkdownAstEncodeResult => {
  const { diagnostics, value: ast } = runDocumentSerialize(
    runtime,
    document,
    options.lossPolicy,
    initialDiagnostics,
    internalOptions,
    (readRoots, serialized) => {
      const frontmatter = createFrontmatterMdastNode(document);
      let locate: ReturnType<typeof createMarkdownModelLocator> | undefined;
      const body = buildMarkdownAstBody({
        ...createConversionContext(runtime),
        document,
        lossPolicy: resolveLossPolicy(options.lossPolicy),
        mappings: runtime.formats,
        modelLocation: (node) =>
          (locate ??= createMarkdownModelLocator(document))(node),
        plainMarks: null,
        readRoots,
        remarkPlugins: [],
        remarkStringifyOptions: null,
        report: serialized.report,
        state: runtime.state,
        textWire: false,
        value: [...document.children],
      });

      return {
        frontmatterReason:
          frontmatter && 'reason' in frontmatter ? frontmatter.reason : null,
        value:
          frontmatter && 'node' in frontmatter
            ? prependFrontmatterNode(body, frontmatter.node)
            : body,
      };
    }
  );
  const failure = diagnostics.failure();

  if (failure) return Object.freeze({ diagnostics: failure, ok: false });

  return Object.freeze({
    ast,
    diagnostics: diagnostics.warnings(),
    ok: true,
  });
};

export const serializeMarkdownSliceWithRuntime = (
  runtime: MarkdownRuntime,
  children: ElementNode[],
  roots?: ContentSlice['roots'],
  clipboardUnwrapTypes?: ReadonlySet<string>
) => {
  const diagnostics = new MarkdownDiagnostics();
  const { data } = writeMarkdownBody(
    runtime,
    getMergedOptionsSerialize(
      runtime,
      {},
      { children, ...(roots ? { roots } : {}) },
      diagnostics,
      undefined,
      clipboardUnwrapTypes
    )
  );

  return finishMarkdownSerialize(data, diagnostics);
};
