FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY web ./web
# Sample vault is copied in as a fallback; mount your real vault at /vault.
COPY vault ./vault-sample
ENV HQ_VAULT=/vault PORT=8787 HOST=0.0.0.0
EXPOSE 8787
USER node
CMD ["sh", "-c", "[ -n \"$(ls -A /vault 2>/dev/null)\" ] || cp -r /app/vault-sample/. /vault/; exec node server/index.js"]
