# The web app: built once, served by `vite preview`, which also proxies /api/* to the services.
FROM node:20-slim
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/platform/package.json packages/platform/
COPY services/identity/package.json services/identity/
COPY services/batch/package.json services/batch/
COPY services/workflow/package.json services/workflow/
COPY services/issuance/package.json services/issuance/
COPY services/verification/package.json services/verification/
COPY services/simulators/package.json services/simulators/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund

COPY tsconfig.base.json tsconfig.json ./
COPY packages/contracts packages/contracts
COPY apps/web apps/web
RUN npm run build -w @diva/web

# vite writes a temporary copy of its config at start.
RUN mkdir -p node_modules/.vite-temp && chown -R node:node node_modules/.vite-temp apps/web
USER node
CMD ["npm", "run", "preview", "-w", "@diva/web", "--", "--host", "0.0.0.0"]
