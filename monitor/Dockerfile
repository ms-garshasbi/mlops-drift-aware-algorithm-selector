FROM ghcr.io/astral-sh/uv:0.12 AS uv
FROM python:3.12-slim
COPY --from=uv /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never HOME=/tmp PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --no-cache
COPY drift_monitor drift_monitor
RUN uv sync --frozen --no-dev --no-cache
USER 1000:1000
CMD ["uvicorn", "--factory", "drift_monitor.app:from_environment", "--host", "0.0.0.0", "--port", "8020", "--log-level", "warning"]
