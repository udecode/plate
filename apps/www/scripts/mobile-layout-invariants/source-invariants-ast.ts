import ts from '@typescript/typescript6';

import {
  INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS,
  INLINE_PREVIEW_MAX_HEIGHT_PX,
} from './types';

export const lineOf = (sourceFile: ts.SourceFile, node: ts.Node): number =>
  sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

export const hasClassToken = (text: string, token: string): boolean =>
  text.split(/\s+/u).includes(token);

const collectStringTokens = (sourceFile: ts.SourceFile): string[] => {
  const strings: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      strings.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return strings;
};

const getJsxAttrString = (
  attrs: ts.JsxAttributes,
  attrName: string
): string | null => {
  for (const prop of attrs.properties) {
    if (!ts.isJsxAttribute(prop) || prop.name.getText() !== attrName) continue;
    if (!prop.initializer) return '';
    if (ts.isStringLiteral(prop.initializer)) return prop.initializer.text;
    if (ts.isJsxExpression(prop.initializer) && prop.initializer.expression) {
      const chunks: string[] = [];
      const collect = (node: ts.Node) => {
        if (
          ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)
        ) {
          chunks.push(node.text);
        }
        ts.forEachChild(node, collect);
      };
      collect(prop.initializer.expression);
      return chunks.join(' ');
    }
  }
  return null;
};

const hasJsxAttr = (attrs: ts.JsxAttributes, attrName: string): boolean =>
  attrs.properties.some(
    (prop) => ts.isJsxAttribute(prop) && prop.name.getText() === attrName
  );

export type MobileSourceFacts = Readonly<{
  alertDescClass: string;
  alertDescNode: ts.Node | null;
  callsResolveEffectiveDomZoom: boolean;
  firstPagedNode: ts.Node | null;
  forbiddenP20Node: ts.Node | null;
  hasFitWiring: boolean;
  hasForbiddenP20: boolean;
  hasTurnIntoKeyboardHook: boolean;
  hasTurnIntoShortcutGuard: boolean;
  hasWrapOrScrollToolbar: boolean;
  inkDockClass: string;
  inkDockNode: ts.Node | null;
  joinedStrings: string;
  keyboardToolbarClass: string;
  keyboardToolbarNode: ts.Node | null;
  mobileToolbarScrollerClass: string;
  mobileToolbarScrollerNode: ts.Node | null;
  moreMenuHasKeyboardShortcutGuard: boolean;
  mountsPagedSurface: boolean;
  normalized: string;
  oversizedPreviewHeights: ReadonlyArray<{
    node: ts.Node;
    px: number;
    token: string;
  }>;
  rowPeekBlursActiveEditable: boolean;
  rowPeekClearsSelection: boolean;
  sourceFile: ts.SourceFile;
  switchButtons: ReadonlyArray<{
    className: string;
    node: ts.Node;
  }>;
  textColorContentNode: ts.Node | null;
  textColorHasKeyboardSide: boolean;
  textColorHasMaxHeight: boolean;
  turnIntoContentClass: string;
  turnIntoContentNode: ts.Node | null;
}>;

export const scanMobileSourceFacts = (
  filePath: string,
  sourceText: string
): MobileSourceFacts => {
  const normalized = filePath.replaceAll('\\', '/');
  const sourceFile = ts.createSourceFile(
    normalized,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const joinedStrings = collectStringTokens(sourceFile).join(' ');

  let mountsPagedSurface = false;
  let firstPagedNode: ts.Node | null = null;
  let hasFitWiring = false;
  let alertDescClass = '';
  let alertDescNode: ts.Node | null = null;
  let inkDockClass = '';
  let inkDockNode: ts.Node | null = null;
  let hasWrapOrScrollToolbar = false;
  let hasForbiddenP20 = false;
  let forbiddenP20Node: ts.Node | null = null;
  const oversizedPreviewHeights: Array<{
    node: ts.Node;
    px: number;
    token: string;
  }> = [];
  let callsResolveEffectiveDomZoom = false;
  let keyboardToolbarClass = '';
  let keyboardToolbarNode: ts.Node | null = null;
  let mobileToolbarScrollerClass = '';
  let mobileToolbarScrollerNode: ts.Node | null = null;
  let turnIntoContentClass = '';
  let turnIntoContentNode: ts.Node | null = null;
  let hasTurnIntoKeyboardHook = false;
  let hasTurnIntoShortcutGuard = false;
  let textColorHasKeyboardSide = false;
  let textColorContentNode: ts.Node | null = null;
  let textColorHasMaxHeight = false;
  let moreMenuHasKeyboardShortcutGuard = false;
  let rowPeekBlursActiveEditable = false;
  let rowPeekClearsSelection = false;
  let inRowPeekOpen = false;
  const switchButtons: Array<{
    className: string;
    node: ts.Node;
  }> = [];

  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sourceFile);
      const className = getJsxAttrString(node.attributes, 'className') ?? '';

      if (tag === 'PaginationContent') {
        mountsPagedSurface = true;
        if (!firstPagedNode) firstPagedNode = node;
        const fitAttr = node.attributes.properties.find(
          (attr): attr is ts.JsxAttribute =>
            ts.isJsxAttribute(attr) &&
            attr.name.getText(sourceFile) === 'fitToContainer'
        );
        if (fitAttr) {
          const initText = fitAttr.initializer?.getText(sourceFile)?.trim();
          if (initText !== '{false}') hasFitWiring = true;
        }
      }

      if (
        tag === 'PaperPagedCanvas' ||
        hasJsxAttr(node.attributes, 'data-page-zoom') ||
        hasJsxAttr(node.attributes, 'data-editor-zoom')
      ) {
        hasFitWiring = true;
      }

      if (
        getJsxAttrString(node.attributes, 'data-slot') === 'alert-description'
      ) {
        alertDescClass = className;
        alertDescNode = node;
      }

      if (hasJsxAttr(node.attributes, 'data-ink-dock')) {
        inkDockClass = className;
        inkDockNode = node;
      }

      if (
        getJsxAttrString(node.attributes, 'data-slot') === 'keyboard-toolbar'
      ) {
        keyboardToolbarClass = className;
        keyboardToolbarNode = node;
      }

      if (
        normalized.endsWith('/floating-toolbar-buttons.tsx') &&
        tag === 'div' &&
        node.attributes.properties.some(
          (attr) =>
            ts.isJsxAttribute(attr) &&
            attr.name.getText(sourceFile) === 'ref' &&
            attr.initializer?.getText(sourceFile).includes('setScrollElement')
        )
      ) {
        mobileToolbarScrollerClass = className;
        mobileToolbarScrollerNode = node;
      }

      if (
        normalized.endsWith('/turn-into-toolbar-button.tsx') &&
        tag === 'DropdownMenuContent'
      ) {
        turnIntoContentClass = className;
        turnIntoContentNode = node;
      }

      if (
        normalized.endsWith('/font-color-toolbar-button.tsx') &&
        tag === 'DropdownMenuContent' &&
        getJsxAttrString(node.attributes, 'data-slot') === 'text-color-menu'
      ) {
        textColorContentNode = node;
        if (hasJsxAttr(node.attributes, 'side')) {
          textColorHasKeyboardSide = true;
        }
        if (className.includes('--keyboard-toolbar-menu-max-height')) {
          textColorHasMaxHeight = true;
        }
      }

      if (
        tag === 'button' &&
        getJsxAttrString(node.attributes, 'role') === 'switch'
      ) {
        switchButtons.push({ className, node });
      }

      if (
        hasClassToken(className, 'flex-wrap') ||
        hasClassToken(className, 'overflow-x-auto')
      ) {
        hasWrapOrScrollToolbar = true;
      }

      if (hasClassToken(className, 'p-20')) {
        hasForbiddenP20 = true;
        if (!forbiddenP20Node) forbiddenP20Node = node;
      }

      if (
        INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS.has(normalized) ||
        normalized.startsWith('apps/www/src/registry/examples/')
      ) {
        for (const match of className.matchAll(
          /\b(?:min-)?h-\[(?:min\([^)]*,)?(\d+)px\]/gu
        )) {
          const px = Number(match[1]);
          if (px > INLINE_PREVIEW_MAX_HEIGHT_PX) {
            oversizedPreviewHeights.push({ node, px, token: match[0] });
          }
        }
      }
    }

    if (ts.isCallExpression(node)) {
      const exprText = node.expression.getText(sourceFile);
      if (
        exprText === 'PaginationPlugin.configure' &&
        node.getText(sourceFile).includes('wrapContent')
      ) {
        const callText = node.getText(sourceFile);
        const delegatesToVerifiedFitWrapper =
          /wrapContent:\s*(?:PageChromeContent|DocumentTabPaginationContent)\b/u.test(
            callText
          );
        if (!delegatesToVerifiedFitWrapper) {
          mountsPagedSurface = true;
          if (!firstPagedNode) firstPagedNode = node;
        }
      }
      if (
        exprText === 'resolvePagedFitLayout' ||
        exprText === 'resolveZoomStyles' ||
        exprText === 'resolvePaperEditorZoomLayout'
      ) {
        hasFitWiring = true;
      }
      if (exprText === 'resolveEffectiveDomZoom' || exprText === 'usePageBox') {
        callsResolveEffectiveDomZoom = true;
      }
      if (
        normalized.endsWith('/turn-into-toolbar-button.tsx') &&
        (exprText === 'useIsKeyboardToolbar' || exprText === 'useCoarsePointer')
      ) {
        hasTurnIntoKeyboardHook = true;
      }
      if (
        normalized.endsWith('/row-peek.tsx') &&
        inRowPeekOpen &&
        exprText.endsWith('.blur')
      ) {
        rowPeekBlursActiveEditable = true;
      }
      if (
        normalized.endsWith('/row-peek.tsx') &&
        inRowPeekOpen &&
        exprText.endsWith('.removeAllRanges')
      ) {
        rowPeekClearsSelection = true;
      }
    }

    if (
      normalized.endsWith('/turn-into-toolbar-button.tsx') &&
      ts.isJsxOpeningElement(node) &&
      node.tagName.getText(sourceFile) === 'DropdownMenuShortcut'
    ) {
      let cur: ts.Node | undefined = node.parent;
      while (cur) {
        const text = cur.getText(sourceFile);
        if (
          text.includes('!isKeyboardToolbar') ||
          text.includes('!touch') ||
          text.includes('showShortcuts')
        ) {
          hasTurnIntoShortcutGuard = true;
          break;
        }
        cur = cur.parent;
      }
    }

    if (
      normalized.endsWith('/floating-toolbar-buttons.tsx') &&
      ts.isFunctionDeclaration(node) &&
      node.name?.text === 'FloatingMoreToolbarButton'
    ) {
      const fnText = node.getText(sourceFile);
      if (
        fnText.includes('useIsKeyboardToolbar') &&
        (fnText.includes('!isKeyboardToolbar') ||
          fnText.includes('showShortcuts'))
      ) {
        moreMenuHasKeyboardShortcutGuard = true;
      }
    }

    if (
      normalized.endsWith('/row-peek.tsx') &&
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'open'
    ) {
      const prev = inRowPeekOpen;
      inRowPeekOpen = true;
      ts.forEachChild(node, visit);
      inRowPeekOpen = prev;
      return;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return {
    alertDescClass,
    alertDescNode,
    callsResolveEffectiveDomZoom,
    firstPagedNode,
    forbiddenP20Node,
    hasFitWiring,
    hasForbiddenP20,
    hasTurnIntoKeyboardHook,
    hasTurnIntoShortcutGuard,
    hasWrapOrScrollToolbar,
    inkDockClass,
    inkDockNode,
    joinedStrings,
    keyboardToolbarClass,
    keyboardToolbarNode,
    mobileToolbarScrollerClass,
    mobileToolbarScrollerNode,
    moreMenuHasKeyboardShortcutGuard,
    mountsPagedSurface,
    normalized,
    oversizedPreviewHeights,
    rowPeekBlursActiveEditable,
    rowPeekClearsSelection,
    sourceFile,
    switchButtons,
    textColorContentNode,
    textColorHasKeyboardSide,
    textColorHasMaxHeight,
    turnIntoContentClass,
    turnIntoContentNode,
  };
};
