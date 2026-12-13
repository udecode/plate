import {
  type AstNode,
  getNodeEnd,
  getNodeStart,
  getPropertyName,
  makeDiagnostic,
  type WalkContext,
} from '../../ast';
import type { BindingMap, ImportBinding } from '../../imports';
import type { CodemodEdit } from '../../types';
import type { PassContext } from './context';

const HISTORY_ALLOWED_KEYS = new Set(['enabled', 'maxDepth', 'newBatchDelay']);

export const extractStaticObjectProps = (
  node: AstNode
): Map<string, AstNode> | null => {
  if (node.type !== 'ObjectExpression') return null;
  const map = new Map<string, AstNode>();
  const properties = (node.properties as AstNode[]) ?? [];
  for (const prop of properties) {
    if (prop.type !== 'ObjectProperty') return null;
    const name = getPropertyName(prop);
    if (!name) return null;
    map.set(name, prop.value as AstNode);
  }
  return map;
};

const hasStaticAuthoredInstall = (
  elements: ReadonlyArray<AstNode | null>,
  bindings: BindingMap
): boolean => {
  for (const el of elements) {
    if (!el) continue;
    if (el.type === 'Identifier' && el.name === 'AuthoredPlugin') {
      return true;
    }
    if (
      el.type === 'CallExpression' &&
      (el.callee as AstNode).type === 'Identifier'
    ) {
      const b = bindings.get(String((el.callee as AstNode).name));
      if (
        b &&
        b.sourceModule === 'plitejs/authored' &&
        b.importedName === 'authored'
      ) {
        const callArgs = (el.arguments as AstNode[]) ?? [];
        if (callArgs.length === 0) return true;
        if (callArgs.length === 1 && callArgs[0]) {
          const staticOpts = extractStaticObjectProps(callArgs[0]);
          const authorIdOpt = staticOpts?.get('authorId');
          if (
            staticOpts &&
            [...staticOpts.keys()].every((k) => k === 'authorId') &&
            (!authorIdOpt || authorIdOpt.type === 'StringLiteral')
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
};

const emitImplicitHistoryWarning = (
  node: AstNode,
  importedName: string,
  ctx: PassContext
) => {
  ctx.diagnostics.push(
    makeDiagnostic(
      ctx.filePath,
      node,
      'warning',
      'implicit-history-default',
      `Plate ${importedName}() installs HistoryPlugin by default (Plite did not).`,
      'Add HistoryPlugin.configure({ enabled: false }) to plugins if undo/redo should stay disabled.'
    )
  );
};

export const rewriteEditorConstructorCall = (
  node: AstNode,
  binding: ImportBinding,
  bindings: BindingMap,
  source: string,
  walk: WalkContext,
  ctx: PassContext,
  edits: CodemodEdit[]
): void => {
  const isReactConstructor = binding.sourceModule === 'plitejs/react';
  const args = (node.arguments as AstNode[]) ?? [];
  const optionsArg = args[0];

  if (!optionsArg) {
    emitImplicitHistoryWarning(node, binding.importedName, ctx);
    return;
  }

  if (optionsArg.type !== 'ObjectExpression') {
    ctx.diagnostics.push(
      makeDiagnostic(
        ctx.filePath,
        node,
        'warning',
        'dynamic-editor-options',
        `Non-literal options passed to ${binding.importedName}(); verify history, dom, and authored plugin configuration manually.`
      )
    );
    return;
  }

  const topProps = (optionsArg.properties as AstNode[]) ?? [];
  let pluginsProp: AstNode | null = null;
  let hasClipboardFormatKey = false;
  let hasUserId = false;

  for (const prop of topProps) {
    if (prop.type !== 'ObjectProperty') continue;
    const name = getPropertyName(prop);
    if (name === 'plugins') pluginsProp = prop;
    if (name === 'clipboardFormatKey') hasClipboardFormatKey = true;
    if (name === 'userId') hasUserId = true;
  }

  if (!pluginsProp) {
    emitImplicitHistoryWarning(node, binding.importedName, ctx);
    return;
  }

  const pluginsValue = pluginsProp.value as AstNode;
  const unwrappedPlugins =
    pluginsValue.type === 'TSAsExpression'
      ? (pluginsValue.expression as AstNode)
      : pluginsValue;

  if (unwrappedPlugins.type !== 'ArrayExpression') {
    ctx.diagnostics.push(
      makeDiagnostic(
        ctx.filePath,
        pluginsProp,
        'manual',
        'dynamic-plugins-array',
        'Non-literal plugins array cannot be rewritten automatically for history(), dom(), or authored().'
      )
    );
    return;
  }

  const elements = (unwrappedPlugins.elements as Array<AstNode | null>) ?? [];
  const installsAuthoredPlugin = hasStaticAuthoredInstall(elements, bindings);
  let sawHistory = false;

  const nextPluginItems: string[] = [];
  const hoistedEntries: string[] = [];
  let pluginsChanged = false;

  for (const el of elements) {
    if (!el) continue;
    const rawEl = source.slice(getNodeStart(el), getNodeEnd(el));

    if (el.type === 'Identifier') {
      const name = String(el.name);
      const b = bindings.get(name);
      if (
        b &&
        b.sourceModule === 'plitejs/authored' &&
        b.importedName === 'authoredRecords' &&
        !walk.isShadowed(name)
      ) {
        if (installsAuthoredPlugin) {
          pluginsChanged = true;
          continue;
        }
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            el,
            'manual',
            'standalone-authored-records',
            'Kept authoredRecords because this editor does not install AuthoredPlugin.'
          )
        );
      }
      nextPluginItems.push(rawEl);
      continue;
    }

    if (
      el.type !== 'CallExpression' ||
      (el.callee as AstNode).type !== 'Identifier'
    ) {
      nextPluginItems.push(rawEl);
      continue;
    }

    const callName = String((el.callee as AstNode).name);
    const b = bindings.get(callName);
    if (!b || walk.isShadowed(callName)) {
      nextPluginItems.push(rawEl);
      continue;
    }
    const callArgs = (el.arguments as AstNode[]) ?? [];

    if (b.sourceModule === 'plitejs/history' && b.importedName === 'history') {
      sawHistory = true;
      if (callArgs.length === 0) {
        pluginsChanged = true;
        continue;
      }
      if (callArgs.length === 1 && callArgs[0]) {
        const staticOpts = extractStaticObjectProps(callArgs[0]);
        if (
          staticOpts &&
          [...staticOpts.keys()].every((key) => HISTORY_ALLOWED_KEYS.has(key))
        ) {
          if (staticOpts.size === 0) {
            pluginsChanged = true;
            continue;
          }
          const parts: string[] = [];
          const enabledVal = staticOpts.get('enabled');
          if (enabledVal) {
            parts.push(
              `enabled: ${source.slice(getNodeStart(enabledVal), getNodeEnd(enabledVal))}`
            );
          }
          const stateParts: string[] = [];
          for (const stateKey of ['maxDepth', 'newBatchDelay']) {
            const val = staticOpts.get(stateKey);
            if (val) {
              stateParts.push(
                `${stateKey}: ${source.slice(getNodeStart(val), getNodeEnd(val))}`
              );
            }
          }
          if (stateParts.length > 0) {
            parts.push(`initialState: { ${stateParts.join(', ')} }`);
          }
          nextPluginItems.push(
            `HistoryPlugin.configure({ ${parts.join(', ')} })`
          );
          ctx.addedImports.push({
            importKind: 'value',
            importedName: 'HistoryPlugin',
            localName: 'HistoryPlugin',
            targetModule: 'platejs',
          });
          pluginsChanged = true;
          continue;
        }
      }
      ctx.diagnostics.push(
        makeDiagnostic(
          ctx.filePath,
          el,
          'manual',
          'history-options-manual',
          'Could not rewrite non-literal history(...) options automatically; migrate to HistoryPlugin.configure(...) manually.'
        )
      );
      nextPluginItems.push(rawEl);
      continue;
    }

    if (b.sourceModule === 'plitejs/dom' && b.importedName === 'dom') {
      if (!isReactConstructor) {
        ctx.diagnostics.push(
          makeDiagnostic(
            ctx.filePath,
            el,
            'manual',
            'dom-on-headless-editor',
            'dom() on root createEditor() cannot be hoisted; platejs/react installs DOM support automatically.'
          )
        );
        nextPluginItems.push(rawEl);
        continue;
      }
      if (callArgs.length === 0) {
        pluginsChanged = true;
        continue;
      }
      if (callArgs.length === 1 && callArgs[0]) {
        const staticOpts = extractStaticObjectProps(callArgs[0]);
        if (
          staticOpts &&
          [...staticOpts.keys()].every((k) => k === 'clipboardFormatKey')
        ) {
          const keyVal = staticOpts.get('clipboardFormatKey');
          if (keyVal) {
            if (hasClipboardFormatKey) {
              ctx.diagnostics.push(
                makeDiagnostic(
                  ctx.filePath,
                  el,
                  'manual',
                  'duplicate-clipboard-format-key',
                  'clipboardFormatKey is already set on editor options; resolve duplicate dom({ clipboardFormatKey }) manually.'
                )
              );
              nextPluginItems.push(rawEl);
              continue;
            }
            hasClipboardFormatKey = true;
            hoistedEntries.push(
              `clipboardFormatKey: ${source.slice(getNodeStart(keyVal), getNodeEnd(keyVal))}`
            );
          }
          pluginsChanged = true;
          continue;
        }
      }
      ctx.diagnostics.push(
        makeDiagnostic(
          ctx.filePath,
          el,
          'manual',
          'dom-options-manual',
          'dom(...) options with unsupported keys or dynamic values cannot be hoisted automatically.'
        )
      );
      nextPluginItems.push(rawEl);
      continue;
    }

    if (
      b.sourceModule === 'plitejs/authored' &&
      b.importedName === 'authored'
    ) {
      if (callArgs.length === 0) {
        nextPluginItems.push('AuthoredPlugin');
        ctx.addedImports.push({
          importKind: 'value',
          importedName: 'AuthoredPlugin',
          localName: 'AuthoredPlugin',
          targetModule: 'platejs/authored',
        });
        pluginsChanged = true;
        continue;
      }
      if (callArgs.length === 1 && callArgs[0]) {
        const staticOpts = extractStaticObjectProps(callArgs[0]);
        if (
          staticOpts &&
          [...staticOpts.keys()].every((k) => k === 'authorId')
        ) {
          const authorIdVal = staticOpts.get('authorId');
          if (!authorIdVal) {
            nextPluginItems.push('AuthoredPlugin');
            ctx.addedImports.push({
              importKind: 'value',
              importedName: 'AuthoredPlugin',
              localName: 'AuthoredPlugin',
              targetModule: 'platejs/authored',
            });
            pluginsChanged = true;
            continue;
          }
          if (authorIdVal.type === 'StringLiteral') {
            if (hasUserId) {
              ctx.diagnostics.push(
                makeDiagnostic(
                  ctx.filePath,
                  el,
                  'manual',
                  'duplicate-user-id',
                  'userId is already set on editor options; resolve authored({ authorId }) manually.'
                )
              );
              nextPluginItems.push(rawEl);
              continue;
            }
            hasUserId = true;
            hoistedEntries.push(
              `userId: ${source.slice(getNodeStart(authorIdVal), getNodeEnd(authorIdVal))}`
            );
            nextPluginItems.push('AuthoredPlugin');
            ctx.addedImports.push({
              importKind: 'value',
              importedName: 'AuthoredPlugin',
              localName: 'AuthoredPlugin',
              targetModule: 'platejs/authored',
            });
            pluginsChanged = true;
            continue;
          }
        }
      }
      ctx.diagnostics.push(
        makeDiagnostic(
          ctx.filePath,
          el,
          'manual',
          'authored-options-manual',
          'Dynamic or function authorId in authored(...) cannot be hoisted to static userId; use AuthoredPlugin with createEditorView({ authorId }) or userId.'
        )
      );
      nextPluginItems.push(rawEl);
      continue;
    }

    nextPluginItems.push(rawEl);
  }

  if (!sawHistory) {
    emitImplicitHistoryWarning(node, binding.importedName, ctx);
  }

  if (pluginsChanged) {
    const rebuiltProps: string[] = [];
    for (const prop of topProps) {
      if (prop === pluginsProp) {
        if (nextPluginItems.length > 0) {
          rebuiltProps.push(`plugins: [${nextPluginItems.join(', ')}]`);
        }
        continue;
      }
      rebuiltProps.push(source.slice(getNodeStart(prop), getNodeEnd(prop)));
    }
    for (const entry of hoistedEntries) rebuiltProps.push(entry);

    const isMultiline = source
      .slice(getNodeStart(optionsArg), getNodeEnd(optionsArg))
      .includes('\n');
    const replacement =
      rebuiltProps.length === 0
        ? '{}'
        : isMultiline
          ? `{\n  ${rebuiltProps.join(',\n  ')},\n}`
          : `{ ${rebuiltProps.join(', ')} }`;

    edits.push({
      end: getNodeEnd(optionsArg),
      replacement,
      start: getNodeStart(optionsArg),
    });
  }
};
