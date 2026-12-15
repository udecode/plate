'use client';

type ActiveDocMarkdown = {
  markdown: string;
  slug: string;
};

let currentDocMarkdown: ActiveDocMarkdown | null = null;

export function setActiveDocMarkdown(
  slug: string | undefined,
  markdown: string | undefined
) {
  currentDocMarkdown = slug && markdown ? { markdown, slug } : null;
}

export function getActiveDocMarkdown(pathname: string): string | undefined {
  if (!currentDocMarkdown) return undefined;

  const normalized = pathname.replace(/\/+$/, '') || '/';
  const activeSlug = currentDocMarkdown.slug.replace(/\/+$/, '') || '/';

  return normalized === activeSlug ? currentDocMarkdown.markdown : undefined;
}
