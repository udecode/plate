import { utf8ByteLength } from '../../interchange';

export type HtmlParseLimits = Readonly<{
  maxBytes: number;
  maxDepth: number;
  maxNodes: number;
}>;

export const DEFAULT_TEXT_PARSE_LIMITS: HtmlParseLimits = Object.freeze({
  maxBytes: 5 * 1024 * 1024,
  maxDepth: 256,
  maxNodes: 100_000,
});

const getHtmlByteLength = (source: string) => utf8ByteLength(source);

export const fitsHtmlByteLimit = (source: string) =>
  getHtmlByteLength(source) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes;
