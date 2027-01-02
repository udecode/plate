import Link from 'next/link';

import { EXAMPLE_NAMES_AND_PATHS } from './examples/example-registry';

export default function HomePage() {
  return (
    <main style={{ margin: '0 auto', maxWidth: 768, padding: 32 }}>
      <h1>Plate device host</h1>
      <ul>
        {EXAMPLE_NAMES_AND_PATHS.map(([name, example]) => (
          <li key={example}>
            <Link href={`/examples/${example}`}>{name}</Link>
          </li>
        ))}
        <li>
          <Link href={{ pathname: '/dev/sync-m3' }}>Sync M3</Link>
        </li>
      </ul>
    </main>
  );
}
