import { decodeHTMLStrict } from 'entities/decode';

export const namedEntity = (name: string): string | null => {
  const raw = `&${name};`;
  const value = decodeHTMLStrict(raw);

  return value === raw ? null : value;
};
