import ts from 'typescript5';

// Only audited, discardable constructions get a marker from the publisher.
// Other factories must declare purity at the call site.
const factories = new Set(
  `
  Annotation.define Array.from ArrayBuffer BigInt DataView DiffMatchPatch EditorView.baseTheme Error HANDLE_POS
  Float64Array Int32Array Intl.Collator Intl.Segmenter Map Math.abs Math.floor
  Math.max Math.sin Math.tan Number Object.create Object.entries Object.fromEntries
  Object.getPrototypeOf Object.keys Object.values Promise.resolve
  RASTER_SIGNATURES.keys React.createContext React.memo RegExp Set
  StateEffect.define StateField.define String.fromCharCode String.fromCodePoint
  Symbol Symbol.for TextDecoder TextEncoder Uint16Array Uint32Array Uint8Array
  WeakMap WeakSet
  aggregate boardStrokeReach boardStyleProperties canonicalizeMemoryJson compileStaticKit
  compileWordReplacer createAuthoredPointerHandlers createBoardArrowHtmlCodec
  createBoardFrameHtmlCodec createBoardHtmlCodec createBoardImageHtmlCodec
  createBoardStrokeHtmlCodec createCommentPointerHandlers createContext
  createDetailsCapability createDiagnosticsPlugin createDomWalkerAdapter
  createElementWithDefaultText createFoldingRegionsInstance createHeadingFoldProvider
  createHyperscript createInkStrokeTextDecoration createMediaPluginApi
  createMediaPluginUpdate createNativeAuthoredCapability createPlateDocProjection
  createPluginPoint createPortToken createRemoteCursorDecorate createSyncReactPlugin
  customAlphabet defineBoardShape defineBuiltinPlugin defineCommand defineContributionPoint defineFacet defineLens definePlugin definePluginPoint defineSchema defineStore defineTxExtension
  domEvents failure hasOne highlights inexact inputRules inputRuleVeto inputRuleVeto.of inputStages inputSurfaces isApplePlatform isFunction
  isStoredInterchangeUrl keymap lockWriteExemption makeAround makeStandaloneBlock
  makeStandaloneMark mediaFormats mediaNode nestedRoots numeric oneOf paginationFlowSource.of
  paginationFootnotesRenderer.of peerViews pluginNodeType provide recordSetSchema relSet
  sBool sEnum sInt sStr sStrArr sStrRecord sha256HexSync tableInputSlots tagMap text
  transferVeto transferVeto.of withoutPrototype words wrapReactHandle
`
    .trim()
    .split(/\s+/u)
);

const pure = /\/\*\s*[@#]__PURE__\s*\*\/\s*$/u;

function isFactory(node) {
  const callee = node.expression;
  const name = callee.getText();
  if (factories.has(name)) return true;
  if (name === 'Object.assign' || name === 'Object.freeze') {
    const target = node.arguments[0];
    return (
      ts.isObjectLiteralExpression(target) ||
      ts.isArrayLiteralExpression(target) ||
      ts.isArrowFunction(target) ||
      ts.isNewExpression(target) ||
      (ts.isCallExpression(target) &&
        target.expression.getText() === 'Object.create')
    );
  }
  if (
    ts.isParenthesizedExpression(callee) &&
    ts.isArrowFunction(callee.expression)
  ) {
    return (
      ts.isVariableDeclaration(node.parent) &&
      ['BASE58_MAP', 'CRC32_TABLE', 'TICK_PATHS'].includes(
        node.parent.name.getText()
      )
    );
  }
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const base = callee.expression;
  if (ts.isArrayLiteralExpression(base) && callee.name.text === 'includes') {
    return true;
  }
  if (['entry.kind.startsWith', 'table.split', 'text.replace'].includes(name)) {
    return true;
  }
  if (callee.name.text === 'extend') {
    return (
      /Plugin(?:Core)?$|^ReactInkTyped$/u.test(base.getText()) ||
      (ts.isCallExpression(base) &&
        ['definePlugin', 'wrapReactHandle'].includes(base.expression.getText()))
    );
  }
  return (
    [
      'filter',
      'flatMap',
      'join',
      'map',
      'repeat',
      'split',
      'toSorted',
    ].includes(callee.name.text) &&
    (ts.isArrayLiteralExpression(base) ||
      ts.isStringLiteralLike(base) ||
      ts.isTemplateExpression(base) ||
      ts.isCallExpression(base) ||
      /^[A-Z_0-9]+$/u.test(base.getText()))
  );
}

export function checkInitializers(file) {
  const edits = new Map();
  const allocated = new Set();
  const localMaps = new Set();
  function fail(node, reason) {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    throw new Error(
      `${file.fileName}:${line + 1} ${reason}: ${node.getText().slice(0, 100)}`
    );
  }
  function visit(node) {
    if (ts.isFunctionLike(node)) {
      if (node.name && ts.isComputedPropertyName(node.name)) visit(node.name);
      // Collection callbacks run during initialization, unlike plugin methods.
      if (
        ts.isCallExpression(node.parent) &&
        /\.(?:map|flatMap|filter|toSorted|from)$/u.test(
          node.parent.expression.getText()
        )
      ) {
        ts.forEachChild(node, visit);
      }
      return;
    }
    if (
      ts.isPropertyDeclaration(node) &&
      !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
    ) {
      if (ts.isComputedPropertyName(node.name)) visit(node.name);
      return;
    }
    if (ts.isImportDeclaration(node) && !node.importClause) {
      fail(node, 'Side-effect import');
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer;
      if (ts.isNewExpression(init) && init.expression.getText() === 'Map') {
        localMaps.add(node.name.getText());
      }
      if (
        ts.isObjectLiteralExpression(init) ||
        ts.isArrowFunction(init) ||
        ts.isNewExpression(init) ||
        (ts.isCallExpression(init) &&
          init.expression.getText() === 'React.memo')
      ) {
        allocated.add(node.name.getText());
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      ts.isAssignmentOperator(node.operatorToken.kind)
    ) {
      // Table population and function metadata may only write to fresh module-local values.
      const lhs = node.left;
      const localProperty =
        (ts.isElementAccessExpression(lhs) ||
          ts.isPropertyAccessExpression(lhs)) &&
        allocated.has(lhs.expression.getText());
      const increment =
        ts.isForStatement(node.parent) &&
        node.parent.incrementor === node &&
        ts.isVariableDeclarationList(node.parent.initializer) &&
        node.parent.initializer.declarations.some(
          (decl) => decl.name.getText() === lhs.getText()
        );
      const classFactory =
        ts.isArrowFunction(node.right) &&
        ts.isIdentifier(lhs) &&
        ts.isBlock(node.parent.parent) &&
        ts.isClassStaticBlockDeclaration(node.parent.parent.parent) &&
        file.statements.some(
          (stmt) =>
            ts.isVariableStatement(stmt) &&
            stmt.declarationList.declarations.some(
              (decl) =>
                !decl.initializer && decl.name.getText() === lhs.getText()
            )
        );
      if (!localProperty && !increment && !classFactory) {
        fail(node, 'Top-level write');
      }
    }
    if (
      ts.isAwaitExpression(node) ||
      ts.isDeleteExpression(node) ||
      ts.isThrowStatement(node) ||
      ts.isPostfixUnaryExpression(node) ||
      (ts.isPrefixUnaryExpression(node) &&
        [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(
          node.operator
        )) ||
      (ts.isTaggedTemplateExpression(node) &&
        node.tag.getText() !== 'String.raw')
    ) {
      fail(node, 'Top-level effect');
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const localMap =
        ts.isPropertyAccessExpression(callee) &&
        localMaps.has(callee.expression.getText());
      // A discarded table write or validation must never be annotated as a factory.
      const checksOutputLimits =
        callee.getText() === 'resolveDocxImportLimits' &&
        ts.isVariableDeclaration(node.parent) &&
        node.parent.name.getText() === 'OUTPUT_LIMITS';
      if ((localMap && callee.name.text === 'set') || checksOutputLimits) {
        ts.forEachChild(node, visit);
        return;
      }
      if (ts.isExpressionStatement(node.parent)) fail(node, 'Top-level call');
      const start = node.getStart();
      if (!pure.test(file.text.slice(node.pos, start))) {
        if (!isFactory(node) && !(localMap && callee.name.text === 'get')) {
          fail(node, 'Unmarked top-level factory');
        }
        edits.set(start, { start, end: start, text: '/*#__PURE__*/ ' });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return [...edits.values()];
}
