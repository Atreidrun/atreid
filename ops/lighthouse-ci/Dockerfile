FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium python3 ca-certificates fonts-liberation && rm -rf /var/lib/apt/lists/*
RUN npm i -g @lhci/cli@0.16.1
ENV CHROME_PATH=/usr/bin/chromium
WORKDIR /w
COPY lighthouserc.json run.sh ./
CMD ["bash", "/w/run.sh"]
