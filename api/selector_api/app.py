import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Annotated

import pandas as pd
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, RedirectResponse
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel, ConfigDict, Field

from .live_model import LiveModel, Registry
from .monitoring import AlreadyReported, History, Metrics, UnknownRequest

FALLBACK = "TCA"
ALPHAS = [i / 100 for i in range(101)]

Feature = Annotated[float, Field(ge=0, allow_inf_nan=False)]
Cost = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]


class PredictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    features: dict[str, Feature] = Field(description="Scenario features, named as in the generator's dataset.csv")
    alpha: float = Field(ge=0, le=1, allow_inf_nan=False, description="Weight of placement quality; runtime gets 1 - alpha")


class PredictResponse(BaseModel):
    model_config = ConfigDict(protected_namespaces=())
    request_id: str
    algorithm: str
    fallback: str
    ranking: list[str] = Field(description="All algorithms, best predicted first")
    model_version: str


class FeedbackRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str
    costs: dict[str, Cost] = Field(description="Measured total cost of every algorithm at the requested alpha")
    failed: list[str] = Field(default=[], description="Algorithms that found no placement")
    fallback_cost: Cost | None = Field(default=None, description="Measured cost of the fallback, if it is not in costs; otherwise assumed to be the worst, 1")


def check_names(given, expected, what):
    missing, unknown = sorted(set(expected) - set(given)), sorted(set(given) - set(expected))
    if missing or unknown:
        raise HTTPException(422, {"message": f"Wrong {what}", "missing": missing, "unknown": unknown})


def create_app(registry, refresh_seconds=15.0, window=200):
    metrics = Metrics()
    history = History(metrics, window=window)
    live = LiveModel(registry, on_change=lambda loaded: history.new_model(loaded.version), on_failure=metrics.refresh_failures.inc)

    @asynccontextmanager
    async def lifespan(_):
        live.start(refresh_seconds)
        yield
        live.stop()

    app = FastAPI(title="Placement algorithm selector", version="0.1.0", lifespan=lifespan)
    app.state.live = live

    @app.middleware("http")
    async def count(request: Request, call_next):
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            return response
        finally:
            route = request.scope.get("route")
            metrics.http.labels(getattr(route, "path", "other"), status).inc()

    @app.exception_handler(RequestValidationError)
    async def invalid(_, error):
        return JSONResponse({"detail": [{k: e[k] for k in ("loc", "msg", "type")} for e in error.errors()]}, 422)

    def loaded_model():
        if live.current is None:
            raise HTTPException(503, "No live model is loaded yet")
        return live.current

    @app.post("/predict", response_model=PredictResponse)
    def predict(body: PredictRequest):
        loaded = loaded_model()
        check_names(body.features, loaded.features, "features")
        start = time.perf_counter()
        row = pd.DataFrame([{**body.features, "alpha": body.alpha}], columns=[*loaded.features, "alpha"], dtype=float)
        out = loaded.model.predict(row).iloc[0]
        metrics.latency.observe(time.perf_counter() - start)
        algorithm = str(out["algorithm"])
        ranking = sorted(loaded.pool, key=lambda a: (out[f"score_{a}"], a != algorithm))
        metrics.predictions.labels(algorithm, loaded.version).inc()
        return PredictResponse(request_id=history.add(body.features, body.alpha, algorithm, loaded), algorithm=algorithm,
                               fallback=FALLBACK, ranking=ranking, model_version=loaded.version)

    @app.post("/feedback")
    def feedback(body: FeedbackRequest):
        try:
            pool = history.get(body.request_id)["pool"]
            check_names(body.costs, pool, "algorithms in costs")
            if set(body.failed) - set(pool):
                raise HTTPException(422, "Unknown algorithm in failed")
            spare = body.costs.get(FALLBACK, 1.0) if body.fallback_cost is None else body.fallback_cost
            return history.report(body.request_id, body.costs, body.failed, spare)
        except UnknownRequest:
            raise HTTPException(404, "Unknown or expired request_id") from None
        except AlreadyReported:
            raise HTTPException(409, "Feedback for this request was already received") from None

    @app.get("/choices/{request_id}", description="What the live model would choose for the same scenario at every SLA weight. It is not counted as a request to choose.")
    def choices(request_id: str):
        loaded = loaded_model()
        try:
            features = history.get(request_id)["features"]
        except UnknownRequest:
            raise HTTPException(404, "Unknown or expired request_id") from None
        check_names(features, loaded.features, "features")
        rows = pd.DataFrame([{**features, "alpha": a} for a in ALPHAS], columns=[*loaded.features, "alpha"], dtype=float)
        return {"model_version": loaded.version, "alphas": ALPHAS, "algorithms": [str(a) for a in loaded.model.predict(rows)["algorithm"]]}

    @app.get("/recent", description="Latest requests, oldest first. The drift monitor compares them with the training data.")
    def recent(limit: Annotated[int, Query(ge=1, le=5000)] = 500):
        return {"requests": history.recent(limit)}

    @app.get("/model")
    def model():
        loaded = loaded_model()
        return {"version": loaded.version, "algorithms": loaded.pool, "features": loaded.features, "fallback": FALLBACK}

    @app.get("/", include_in_schema=False)
    def home():
        return RedirectResponse("/docs")

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/ready")
    def ready():
        return {"status": "ready", "model_version": loaded_model().version}

    @app.get("/metrics")
    def prometheus():
        return Response(generate_latest(metrics.registry), media_type=CONTENT_TYPE_LATEST)

    return app


def from_environment():
    import mlflow
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    mlflow.set_tracking_uri(os.environ.get("MLFLOW_TRACKING_URI", "http://127.0.0.1:5050"))
    return create_app(Registry(os.environ.get("MODEL_NAME", "algorithm-selector")),
                      refresh_seconds=float(os.environ.get("MODEL_REFRESH_SECONDS", "15")),
                      window=int(os.environ.get("FEEDBACK_WINDOW", "200")))
