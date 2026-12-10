const DO_TITLE_REGEX = /^do(?:\s*:.*)?$/i;
const DONT_TITLE_REGEX = /^don['’]?t(?:\s*:.*)?$/i;

export function getCodeCalloutTitleKind(
  title: unknown
): 'do' | 'dont' | undefined {
  if (typeof title !== 'string') return undefined;

  const trimmed = title.trim();

  if (DO_TITLE_REGEX.test(trimmed)) return 'do';
  if (DONT_TITLE_REGEX.test(trimmed)) return 'dont';

  return undefined;
}

export function getCodeTitleIconLabel(language: unknown) {
  if (typeof language !== 'string') return undefined;

  switch (language) {
    case 'css': {
      return '#';
    }
    case 'javascript':
    case 'js':
    case 'jsx': {
      return 'JS';
    }
    case 'json': {
      return '{}';
    }
    case 'bash':
    case 'sh':
    case 'shell': {
      return '>';
    }
    case 'ts':
    case 'tsx':
    case 'typescript': {
      return 'TS';
    }
    case 'yaml':
    case 'yml': {
      return 'YML';
    }
    default: {
      return language.slice(0, 3).toUpperCase();
    }
  }
}
