FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV PORT=3000
EXPOSE 3000
# Keys are optional: without them CareRing runs on offline rules and browser voices.
CMD ["node", "--env-file-if-exists=.env", "server.js"]
