import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';
// Relative path on purpose: the config loader does not compile a workspace package's .ts entry.
import { PORTS } from '../../packages/contracts/src/config.ts';

const BACKENDS = {
  '/api/identity': 'identity',
  '/api/batch': 'batch',
  '/api/workflow': 'workflow',
  '/api/issuance': 'issuance',
  '/api/verify': 'verification',
} as const;

// One origin for the browser: the prefix is removed and the rest goes to that service.
// Inside a container set PROXY_<SERVICE>_URL, e.g. PROXY_IDENTITY_URL=http://identity:4000.
const proxy: Record<string, ProxyOptions> = Object.fromEntries(
  Object.entries(BACKENDS).map(([prefix, service]) => [
    `${prefix}/`,
    {
      target: process.env[`PROXY_${service.toUpperCase()}_URL`] ?? `http://localhost:${PORTS[service]}`,
      changeOrigin: true,
      rewrite: (path: string) => path.slice(prefix.length),
    },
  ]),
);

export default defineConfig({
  plugins: [react()],
  server: { port: PORTS.web, strictPort: true, proxy },
  preview: { port: PORTS.web, strictPort: true, proxy },
});
