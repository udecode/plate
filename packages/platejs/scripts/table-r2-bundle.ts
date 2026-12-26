import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const repoRoot = resolve(import.meta.dir, '../../..');
const tableIndex = resolve(
  repoRoot,
  'packages/platejs/src/features/table/index.ts'
);
const tableReactIndex = resolve(
  repoRoot,
  'packages/platejs/src/subpaths/table/react/index.ts'
);

async function measureClosure(label: string, code: string) {
  const tmpPath = resolve(import.meta.dir, `.tmp-probe-${label}.ts`);
  await Bun.write(tmpPath, code);
  try {
    const res = await Bun.build({
      entrypoints: [tmpPath],
      external: ['react', 'react-dom'],
      format: 'esm',
      metafile: true,
      minify: true,
      splitting: false,
      target: 'browser',
    });
    if (!res.success) {
      console.error(`[${label}] build failed:`, res.logs);
      process.exitCode = 1;
      return;
    }
    const out = await res.outputs[0].text();
    const gz = gzipSync(out, { level: 9 });
    const outMeta = Object.values(res.metafile.outputs)[0];
    const inputs = Object.entries(outMeta.inputs)
      .map(([file, meta]) => [file, meta.bytesInOutput] as const)
      .filter(([, b]) => b > 0)
      .sort((a, b) => b[1] - a[1]);

    console.log(
      `\n=== ${label} ===\nRaw minified: ${out.length} B (${(out.length / 1024).toFixed(2)} KiB)\nGzip L9:      ${gz.length} B (${(gz.length / 1024).toFixed(2)} KiB)`
    );
    console.log('Top 20 contributors (minified bytesInOutput):');
    for (const [file, bytes] of inputs.slice(0, 20)) {
      console.log(`  ${String(bytes).padStart(7)} ${file}`);
    }
  } finally {
    await Bun.file(tmpPath)
      .delete()
      .catch(() => {});
  }
}

await measureClosure(
  'two-column-verbs',
  `export { tableInsertColumn, tableRemoveColumn } from ${JSON.stringify(tableIndex)};\n`
);

await measureClosure(
  'table-headless-full',
  `export * from ${JSON.stringify(tableIndex)};\n`
);

await measureClosure(
  'table-react-plugin',
  `export { TablePlugin, TableRowPlugin, TableCellPlugin } from ${JSON.stringify(tableReactIndex)};\n`
);
