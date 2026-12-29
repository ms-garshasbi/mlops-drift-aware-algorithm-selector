FROM ghcr.io/astral-sh/uv:0.12 AS uv
FROM python:3.12-slim
COPY --from=uv /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never HOME=/tmp PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --no-cache
COPY selector selector
RUN uv sync --frozen --no-dev --no-cache
COPY --from=data normal-v3 /initial/normal-v3
USER 1000:1000
ENTRYPOINT ["python", "-W", "ignore", "-m", "selector.train"]
