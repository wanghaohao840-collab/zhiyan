FROM node:22-bookworm-slim AS web-build

WORKDIR /web

COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/index.html web/tsconfig.app.json web/tsconfig.node.json web/vite.config.ts ./
COPY web/src ./src
RUN npm run build:app

FROM python:3.11-slim-bookworm@sha256:d29f48a31a8b408ed19272ca1e7b10ebae13b240a27e862d3d4217c528e2e0c3

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Upgrade the system Perl package in the pinned Bookworm base image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends --only-upgrade perl-base \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' perl-base)" ge '5.36.0-7+deb12u4' \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 app \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin app

COPY requirements.txt /app/requirements.txt
RUN python -m pip install --upgrade pip \
    && python -m pip install -r /app/requirements.txt

COPY api/ /app/api/
COPY app/ /app/app/
COPY assistants/ /app/assistants/
COPY hello_agents/ /app/hello_agents/
COPY ui/ /app/ui/
COPY evals/ /app/evals/
COPY deploy/entrypoint.sh deploy/healthcheck.py deploy/backup.sh deploy/restore.sh deploy/smoke_test.py deploy/embedding_probe.py deploy/embedding_migrate.py deploy/embedding_cutover.py /app/deploy/
COPY server.py /app/server.py
COPY deploy/learning_offline_upgrade.py /app/deploy/learning_offline_upgrade.py
COPY deploy/maintenance_app.py /app/deploy/maintenance_app.py
COPY --from=web-build /web/dist /app/web/dist
RUN mkdir -p /app/data \
    && chmod 0755 /app/deploy/entrypoint.sh \
    && chown -R app:app /app

USER app

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
    CMD ["python", "/app/deploy/healthcheck.py"]

ENTRYPOINT ["/app/deploy/entrypoint.sh"]
