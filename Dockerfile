# syntax=docker/dockerfile:1

FROM node:26-bookworm-slim AS build
WORKDIR /app
# From the lockfile alone, so this layer stays cached until the dependencies change.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

# Only static files: the simulation runs in the browser. Listens on 8080 as an unprivileged user.
FROM nginxinc/nginx-unprivileged:stable-alpine-slim
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
