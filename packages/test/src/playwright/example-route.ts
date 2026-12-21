import type { OpenExampleOptions } from './types';

const baseUrl = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3101';

export const getExampleRoute = (
  name: string,
  query: OpenExampleOptions['query']
) => {
  const examplePath = `/examples/${name}`;

  return {
    path: examplePath,
    url: `${baseUrl}${examplePath}${formatExampleQuery(query)}`,
  };
};

const formatExampleQuery = (query: OpenExampleOptions['query']) => {
  if (!query) {
    return '';
  }

  if (typeof query === 'string') {
    return query.startsWith('?') ? query : `?${query}`;
  }

  const params =
    query instanceof URLSearchParams ? query : new URLSearchParams();

  if (!(query instanceof URLSearchParams)) {
    for (const [key, value] of Object.entries(query)) {
      if (value == null) {
        continue;
      }

      params.set(key, String(value));
    }
  }

  const serialized = params.toString();

  return serialized ? `?${serialized}` : '';
};
