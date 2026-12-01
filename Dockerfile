# Root Dockerfile for Render (dockerfilePath: ./Dockerfile)
FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    curl \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt \
    && playwright install --with-deps chromium || true

COPY backend /app/backend
COPY public /app/public

WORKDIR /app/backend
ENV SQLITE_PATH=/app/backend/data/leads.db
RUN mkdir -p /app/backend/data

EXPOSE 8000

# Render injects $PORT — must bind to it
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
