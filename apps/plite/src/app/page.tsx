import Link from 'next/link';

import { EXAMPLE_NAMES_AND_PATHS } from './examples/plite/plite-example-registry';

export default function HomePage() {
  return (
    <main style={{ margin: '0 auto', maxWidth: 768, padding: 32 }}>
      <h1>Plite device host</h1>
      <ul>
        {EXAMPLE_NAMES_AND_PATHS.map(([name, example]) => (
          <li key={example}>
            <Link href={`/examples/plite/${example}`}>{name}</Link>
          </li>
        ))}
        <li>
          <Link href="/dev/sync-m3">Sync M3</Link>
        </li>
      </ul>
    </main>
  );
}
