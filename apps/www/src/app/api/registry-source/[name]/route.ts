import { NextResponse } from 'next/server';
import { z } from 'zod';

import { highlightFiles } from '@/lib/highlight-code';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { getRegistryItem } from '@/lib/rehype-utils';

const registry = getRegistryMetadata();

const ParamsSchema = z.object({
  name: z.string().min(1, 'Name parameter is required'),
});

export function generateStaticParams() {
  return registry.items.map(({ name }) => ({
    name,
  }));
}

export async function GET(
  _: Request,
  { params }: { params: Promise<{ name: string }> }
) {
  let requestedName = '';

  try {
    const resolvedParams = await params;
    requestedName = resolvedParams.name ?? '';
    const { name } = ParamsSchema.parse({ name: resolvedParams.name });
    const item = await getRegistryItem(name);

    if (!item?.files) {
      return NextResponse.json({ files: null });
    }

    const highlightedFiles = await highlightFiles(item.files);

    return NextResponse.json({
      files: highlightedFiles,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error(
        'Failed to get registry source files:',
        requestedName,
        error.issues[0].message
      );

      return NextResponse.json(
        { error: error.issues[0].message },
        { status: 400 }
      );
    }

    console.error('Failed to get registry source files:', requestedName, error);

    return NextResponse.json(
      { error: `Failed to get registry source files: ${requestedName}` },
      { status: 500 }
    );
  }
}
