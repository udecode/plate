// Consumer proofs must run with platejs alone, including in a browser.
export function pluginProofSource(name, typed = false) {
  const parameter = typed ? 'value: unknown' : 'value';
  const result = typed ? ': boolean' : '';
  return [
    `function isPluginValue(${parameter})${result} {`,
    '  if (Array.isArray(value)) return value.every(isPluginValue);',
    "  return typeof value === 'object' && value !== null && 'kind' in value &&",
    "    (value.kind === 'plugin' || value.kind === 'configured' || value.kind === 'facet');",
    '}',
    `function ${name}(${parameter})${result} {`,
    '  if (isPluginValue(value)) return true;',
    "  if (typeof value !== 'object' || value === null) return false;",
    "  if ('key' in value && typeof value.key === 'string' && 'configure' in value && typeof value.configure === 'function') return true;",
    `  return '__configured' in value && value.__configured === true && 'handle' in value && ${name}(value.handle);`,
    '}',
  ].join('\n');
}
