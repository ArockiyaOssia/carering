FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV PORT=3000
# Dose calls are at 8 AM, 2 PM and 9 PM India time, wherever the server runs.
ENV TZ=Asia/Kolkata
EXPOSE 3000
# Keys are optional: without them CareRing runs on offline rules and browser voices.
# IPv4 first: some networks stall Node on IPv6 routes to the LLM providers.
CMD ["node", "--env-file-if-exists=.env", "--dns-result-order=ipv4first", "server.js"]
