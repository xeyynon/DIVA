# One image recipe for every backend service: build arg SERVICE picks services/<SERVICE>/src/index.ts.
FROM node:20-slim
WORKDIR /app

# Dependencies first, so a code change does not reinstall them.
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
COPY packages packages
COPY services services
COPY scripts scripts
COPY docker/healthcheck.mjs docker/

# Mount points for the generated keys; a new volume takes this ownership.
RUN mkdir -p /keys/private /keys/shared && chown -R node:node /keys

ARG SERVICE
ENV SERVICE=$SERVICE
USER node
CMD ["sh", "-c", "exec node --import tsx services/$SERVICE/src/index.ts"]
