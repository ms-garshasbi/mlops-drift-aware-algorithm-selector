FROM node:18-slim
WORKDIR /app
COPY package.json ./
COPY src src
COPY public public
ENV HOST=0.0.0.0
USER 1000:1000
CMD ["node", "src/server.js"]
