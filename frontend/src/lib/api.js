// Base URL of the backend. Set VITE_API_URL in frontend/.env.local (local) or in Amplify (hosted).
const API_URL = import.meta.env.VITE_API_URL;

export async function getHealth() {
  if (!API_URL) throw new Error('VITE_API_URL is not set');
  const res = await fetch(`${API_URL}/health`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
}
