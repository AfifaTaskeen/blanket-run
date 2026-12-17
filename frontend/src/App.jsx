import { useEffect, useState } from 'react';
import { getHealth } from './lib/api.js';

// Chunk 1B: shows the result of the backend health check. Real screens start in Chunk 2D.
export default function App() {
  const [status, setStatus] = useState('Checking backend...');

  useEffect(() => {
    getHealth()
      .then((d) => setStatus(d.seeded ? `Backend OK: ${d.message}` : d.message))
      .catch((e) => setStatus(`Backend not reachable: ${e.message}`));
  }, []);

  return (
    <main>
      <h1>Welcome to Blanket Run</h1>
      <p>{status}</p>
    </main>
  );
}
