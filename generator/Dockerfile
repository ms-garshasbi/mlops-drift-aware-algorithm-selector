FROM node:18-slim
WORKDIR /app/generator
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src src
COPY models models
COPY config.json ./
COPY --from=simulator client/platform-simulator.js client/configurations.json /app/simulator/client/
COPY --from=simulator server/ /app/simulator/server/
ARG SIMULATOR_COMMIT=
ENV SIMULATOR_DIR=/app/simulator SIMULATOR_COMMIT=$SIMULATOR_COMMIT HOST=0.0.0.0 DATA_DIR=/data
USER 1000:1000
CMD ["node", "src/simulate.js"]
