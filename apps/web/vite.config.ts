import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';
// Relative path on purpose: the config loader does not compile a workspace package's .ts entry.
import { PORTS, WEB_PROXY } from '../../packages/contracts/src/config.ts';

// One origin for the browser: the prefix is removed and the rest goes to that service.
// Inside a container set PROXY_<SERVICE>_URL, e.g. PROXY_IDENTITY_URL=http://identity:4000.
const proxy: Record<string, ProxyOptions> = Object.fromEntries(
  Object.entries(WEB_PROXY).map(([prefix, service]) => [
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
  // host: true so a container's published port and a phone scanning a certificate QR can reach the app.
  server: { host: true, port: PORTS.web, strictPort: true, proxy },
  preview: { host: true, port: PORTS.web, strictPort: true, proxy },
});
