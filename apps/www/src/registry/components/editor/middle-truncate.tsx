'use no memo';

import { cn } from 'cn';
import * as React from 'react';

const MIN_SPLIT_LENGTH = 10;
const MIN_PATH_PREFIX = 4;
const MAX_LEAF_LENGTH = 20;
const DEFAULT_TAIL_LENGTH = 8;
const EXTENSION_STEM_CHARS = 8;
const MAX_EXTENSION_LENGTH = 10;

export function splitMiddleTruncate(
  raw: string,
  end?: number
): readonly [start: string, end: string] | null {
  const normalized = raw.replaceAll(/[\r\n]+/gu, ' ');
  const chars = Array.from(normalized);
  const len = chars.length;

  if (len === 0) return null;

  if (end !== undefined) {
    const suffixLen = Math.floor(end);

    if (suffixLen <= 0 || suffixLen >= len) return null;

    return [
      chars.slice(0, len - suffixLen).join(''),
      chars.slice(len - suffixLen).join(''),
    ];
  }

  if (len < MIN_SPLIT_LENGTH) return null;

  const maxSuffix = Math.floor(len / 2);

  // Path or URI: keep the trailing `/leaf` segment when it fits the leaf budget
  // and leaves a readable prefix before the slash (e.g. `ui://design` + `/launch-card`).
  const trimmedLen = chars[len - 1] === '/' ? len - 1 : len;
  const slashIndex = chars.lastIndexOf('/', trimmedLen - 1);

  if (slashIndex >= MIN_PATH_PREFIX) {
    const leafLen = len - slashIndex;

    if (leafLen > 1 && leafLen <= MAX_LEAF_LENGTH) {
      return [
        chars.slice(0, slashIndex).join(''),
        chars.slice(slashIndex).join(''),
      ];
    }
  }

  // Filename with extension: keep extension plus trailing stem chars (e.g. `v4-notes.pdf`).
  const dotIndex = chars.lastIndexOf('.');
  const extLen = len - dotIndex;

  if (
    dotIndex > Math.max(0, slashIndex + 1) &&
    extLen >= 2 &&
    extLen <= MAX_EXTENSION_LENGTH
  ) {
    const suffixLen = Math.min(maxSuffix, extLen + EXTENSION_STEM_CHARS);

    return [
      chars.slice(0, len - suffixLen).join(''),
      chars.slice(len - suffixLen).join(''),
    ];
  }

  const suffixLen = Math.min(maxSuffix, DEFAULT_TAIL_LENGTH);

  return [
    chars.slice(0, len - suffixLen).join(''),
    chars.slice(len - suffixLen).join(''),
  ];
}

export interface MiddleTruncateProps extends Omit<
  React.ComponentPropsWithoutRef<'span'>,
  'children'
> {
  children: string;
  /** Fixed number of trailing characters to preserve. */
  end?: number;
}

export function MiddleTruncate({
  children,
  className,
  dir = 'ltr',
  end,
  title,
  ...props
}: MiddleTruncateProps) {
  const normalized = children.replaceAll(/[\r\n]+/gu, ' ');
  const split = splitMiddleTruncate(normalized, end);
  const resolvedTitle = title === undefined ? normalized : title;

  if (!split) {
    return (
      <span
        className={cn('truncate', className)}
        data-slot="middle-truncate"
        dir={dir}
        title={resolvedTitle}
        {...props}
      >
        {normalized}
      </span>
    );
  }

  const [startPart, endPart] = split;

  return (
    <span
      className={cn(
        'inline-flex max-w-full min-w-0 items-baseline overflow-hidden',
        className
      )}
      data-slot="middle-truncate"
      dir={dir}
      title={resolvedTitle}
      {...props}
    >
      <span className="min-w-0 truncate whitespace-pre">{startPart}</span>
      <span className="shrink-0 whitespace-pre">{endPart}</span>
    </span>
  );
}
