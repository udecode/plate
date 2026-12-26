import { NextResponse } from 'next/server';

const NOT_FOUND_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600';

export function GET(request?: Request) {
  // Reading request.url opts /api/plite/ready into dynamic rendering under Next
  // Cache Components so browser-prod builds never bake build-time cwd into a
  // static ready.body artifact.
  void request?.url;
  const allowLocalBrowserProd =
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.PLATE_WWW_BROWSER_PROD === '1';

  if (
    process.env.VERCEL ||
    process.env.VERCEL_ENV === 'production' ||
    (process.env.NODE_ENV === 'production' && !allowLocalBrowserProd)
  ) {
    return new NextResponse(null, {
      headers: { 'Cache-Control': NOT_FOUND_CACHE_CONTROL },
      status: 404,
    });
  }

  return NextResponse.json({
    devSource: process.env.PLATE_WWW_DEV_SOURCE === '1',
    dynamicDocs: process.env.PLATE_WWW_DYNAMIC_DOCS === '1',
    mode: allowLocalBrowserProd ? 'prod' : 'dev',
    plite: process.env.PLATE_WWW_PLITE === '1',
    root:
      process.env.NODE_ENV === 'development' || allowLocalBrowserProd
        ? process.cwd()
        : undefined,
  });
}
