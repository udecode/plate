import { NextResponse } from 'next/server';

const NOT_FOUND_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600';

export function GET() {
  if (
    process.env.VERCEL_ENV === 'production' ||
    process.env.NODE_ENV === 'production'
  ) {
    return new NextResponse(null, {
      headers: { 'Cache-Control': NOT_FOUND_CACHE_CONTROL },
      status: 404,
    });
  }

  return NextResponse.json({
    devSource: process.env.PLATE_WWW_DEV_SOURCE === '1',
    dynamicDocs: process.env.PLATE_WWW_DYNAMIC_DOCS === '1',
    plite: process.env.PLATE_WWW_PLITE === '1',
    root: process.env.NODE_ENV === 'development' ? process.cwd() : undefined,
  });
}
