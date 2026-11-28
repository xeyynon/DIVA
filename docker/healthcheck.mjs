// Container healthcheck: exits 0 only when /health reports the database and Redis as ok.
const port = process.argv[2];
try {
  const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2500) });
  const body = await res.json();
  process.exit(res.ok && body.db === 'ok' && body.redis === 'ok' ? 0 : 1);
} catch {
  process.exit(1);
}
