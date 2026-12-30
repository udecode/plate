import Link from 'next/link';

import { EXAMPLE_NAMES_AND_PATHS } from './plite-example-registry';

export default function PliteExamplesIndexPage() {
  return (
    <main style={{ margin: '0 auto', maxWidth: 768, padding: 32 }}>
      <h1>Plite device routes</h1>
      <ul>
        {EXAMPLE_NAMES_AND_PATHS.map(([name, example]) => (
          <li key={example}>
            <Link href={`/examples/plite/${example}`}>{name}</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
