# Builds the interface, then serves it together with the calculations on one port.
FROM node:24-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
COPY frontend/scripts ./scripts
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.14-slim
WORKDIR /app/backend
ENV PYTHONUNBUFFERED=1
# Reads the NOAA forecast files. The Python package does not bring this library on Linux.
RUN apt-get update && apt-get install -y --no-install-recommends libeccodes-dev && rm -rf /var/lib/apt/lists/*
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/fallline ./fallline
COPY --from=web /web/dist /app/frontend/dist
EXPOSE 8317
# Hosts choose the port through PORT. One worker, because running studies are kept in memory.
CMD ["sh", "-c", "exec uvicorn fallline.main:app --host 0.0.0.0 --port ${PORT:-8317} --workers 1"]
