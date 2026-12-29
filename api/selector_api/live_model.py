import logging
import threading
from dataclasses import dataclass
from typing import Any

import mlflow

log = logging.getLogger("selector_api")


@dataclass(frozen=True)
class Loaded:
    version: str
    model: Any
    features: tuple[str, ...]
    pool: tuple[str, ...]


class Registry:

    def __init__(self, name):
        self.name = name

    def live_version(self) -> str:
        return str(mlflow.MlflowClient().get_model_version_by_alias(self.name, "champion").version)

    def load(self, version) -> Loaded:
        model = mlflow.pyfunc.load_model(f"models:/{self.name}/{version}")
        inputs = model.metadata.get_input_schema().input_names()
        outputs = model.metadata.get_output_schema().input_names()
        return Loaded(version, model, tuple(f for f in inputs if f != "alpha"),
                      tuple(c.removeprefix("score_") for c in outputs if c.startswith("score_")))


class LiveModel:
    def __init__(self, registry, on_change=lambda loaded: None, on_failure=lambda: None):
        self.registry = registry
        self.on_change = on_change
        self.on_failure = on_failure
        self.current: Loaded | None = None
        self._stop = threading.Event()

    def refresh(self) -> bool:
        try:
            version = self.registry.live_version()
            if self.current and self.current.version == version:
                return False
            loaded = self.registry.load(version)
        except Exception as error:
            log.warning("Could not refresh the model: %s", str(error).splitlines()[0] if str(error) else type(error).__name__)
            self.on_failure()
            return False
        self.current = loaded
        self.on_change(loaded)
        log.info("Serving model version %s", version)
        return True

    def start(self, seconds):
        def loop():
            self.refresh()
            while not self._stop.wait(seconds):
                self.refresh()
        threading.Thread(target=loop, name="model-refresh", daemon=True).start()

    def stop(self):
        self._stop.set()
