FROM node:20-alpine

WORKDIR /app

# Build the React dashboard
COPY dashboard/package.json dashboard/package-lock.json* ./dashboard/
RUN cd dashboard && npm install
COPY dashboard ./dashboard
RUN cd dashboard && npm run build

# Install server deps
COPY dashboard-server/package.json dashboard-server/package-lock.json* ./dashboard-server/
RUN cd dashboard-server && npm install --omit=dev
COPY dashboard-server ./dashboard-server

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["node", "dashboard-server/src/server.js"]

