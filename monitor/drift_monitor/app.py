import logging
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Counter, Gauge, generate_latest

from .monitor import STATES, Monitor, Settings

log = logging.getLogger("drift_monitor")


class Metrics:
    def __init__(self):
        r = self.registry = CollectorRegistry()
        self.level = Gauge("drift_level", "Largest distance between recent and training scenarios (0 to 1)", registry=r)
        self.count = Gauge("drift_features_changed", "Number of features that clearly changed", registry=r)
        self.feature = Gauge("drift_feature_distance", "Distance per feature (0 to 1)", ["feature"], registry=r)
        self.window = Gauge("drift_window_scenarios", "Recent scenarios available for the comparison", registry=r)
        self.labelled = Gauge("drift_labelled_scenarios", "Scenarios labelled so far for the next training", registry=r)
        self.exam = Gauge("drift_last_exam_regret", "Regret in the last comparison of a new model with the live one", ["model"], registry=r)
        self.version = Gauge("drift_reference_model_version", "Model version whose training data is the reference", registry=r)
        self.detected = Counter("drift_detections", "Times drift was detected", registry=r)
        self.retrainings = Counter("drift_retrainings", "Finished trainings", ["outcome"], registry=r)
        self.errors = Counter("drift_check_errors", "Checks that failed, for example because a service was down", registry=r)
        self.states = Gauge("drift_state", "1 for the current state", ["state"], registry=r)
        for outcome in ("promoted", "rejected", "failed"):
            self.retrainings.labels(outcome)

    def state(self, current):
        for s in STATES:
            self.states.labels(s).set(s == current)

    def finished(self, outcome):
        self.retrainings.labels(outcome["outcome"]).inc()
        for model in ("live", "new"):
            if outcome.get(f"{model}_regret") is not None:
                self.exam.labels(model).set(outcome[f"{model}_regret"])

    def drift(self, drift):
        self.level.set(drift.level)
        self.count.set(len(drift.features))
        for name, distance in drift.distances.items():
            self.feature.labels(name).set(distance)


def create_app(monitor, metrics, seconds):
    stop = threading.Event()

    def loop():
        previous = None
        while not stop.is_set():
            try:
                monitor.step()
                previous = None
            except Exception as error:
                metrics.errors.inc()
                message = f"{type(error).__name__}: {str(error).splitlines()[0] if str(error) else ''}"
                if message != previous:
                    log.warning("Check failed: %s", message)
                previous = message
            stop.wait(seconds)

    @asynccontextmanager
    async def lifespan(_):
        threading.Thread(target=loop, name="drift-checks", daemon=True).start()
        yield
        stop.set()

    app = FastAPI(title="Drift monitor", version="0.1.0", lifespan=lifespan)
    app.get("/health")(lambda: {"status": "ok"})
    app.get("/status")(monitor.status)
    app.get("/metrics")(lambda: Response(generate_latest(metrics.registry), media_type=CONTENT_TYPE_LATEST))
    return app


def from_environment():
    import mlflow

    from .clients import Api, KubernetesLauncher, LocalLauncher, Registry, Simulator
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    env = os.environ
    project = Path(__file__).resolve().parents[2]
    tracking = env.get("MLFLOW_TRACKING_URI", "http://127.0.0.1:5050")
    mlflow.set_tracking_uri(tracking)
    data_dir = env.get("DATA_DIR", project / "runtime")
    initial = env.get("INITIAL_DATA", str(project / "generator/data/normal-v3")).split(",")
    if env.get("JOB_TEMPLATE"):
        launcher = KubernetesLauncher(env["JOB_TEMPLATE"], data_dir, initial)
    else:
        launcher = LocalLauncher(env.get("TRAINING_DIR", project / "training"), data_dir, initial, tracking)
    settings = Settings(window=int(env.get("DRIFT_WINDOW", 40)), last_scenarios=int(env.get("LAST_SCENARIOS", 100)))
    metrics = Metrics()
    monitor = Monitor(settings, Api(env.get("API_URL", "http://127.0.0.1:8000")), Simulator(env.get("SIMULATOR_URL", "http://127.0.0.1:8010")),
                      Registry(), launcher, metrics)
    return create_app(monitor, metrics, float(env.get("CHECK_SECONDS", 10)))
