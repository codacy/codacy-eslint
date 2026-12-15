FROM node:lts-alpine3.21 AS builder

COPY package.json package-lock.json ./
COPY patches patches

RUN npm install --ignore-scripts --legacy-peer-deps --omit=dev &&\
    npx patch-package --error-on-fail --error-on-warn &&\
    npm cache clean --force

COPY src src
COPY docs docs
COPY tsconfig.json ./

RUN npm run build:docs  &&\
    npm run test

FROM node:lts-alpine3.21

COPY --from=builder --chown=docker:docker dist dist
COPY --from=builder --chown=docker:docker docs docs
COPY --from=builder node_modules node_modules
COPY  --chown=docker:docker tsconfig.src.json tsconfig.json
COPY entrypoint.sh entrypoint.sh
COPY compute-heap.mjs compute-heap.mjs
COPY memory-watchdog.cjs memory-watchdog.cjs

RUN adduser -u 2004 -D docker &&\
    chmod +x entrypoint.sh

WORKDIR /src

CMD [ "/entrypoint.sh" ]
