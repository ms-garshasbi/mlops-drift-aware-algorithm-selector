import threading
import time
import uuid
from collections import OrderedDict, deque

from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram


class Metrics:
    def __init__(self):
        self.registry = CollectorRegistry()
        r = self.registry
        self.http = Counter("selector_http_requests", "HTTP requests", ["path", "status"], registry=r)
        self.predictions = Counter("selector_predictions", "Algorithm choices", ["algorithm", "model_version"], registry=r)
        self.latency = Histogram("selector_prediction_seconds", "Time to choose an algorithm", registry=r,
                                 buckets=(.001, .0025, .005, .01, .025, .05, .1, .25, 1))
        self.version = Gauge("selector_model_version", "Version of the live model", registry=r)
        self.refresh_failures = Counter("selector_model_refresh_failures", "Failed attempts to check or load the live model", registry=r)
        self.feedback = Counter("selector_feedback", "Measured results received", ["model_version"], registry=r)
        self.regret = Gauge("selector_recent_regret", "Mean regret of the live model over recent feedback", registry=r)
        self.accuracy = Gauge("selector_recent_accuracy", "Share of recent choices that were the best algorithm", registry=r)
        self.failed = Gauge("selector_recent_failed_choices", "Share of recent choices that found no placement", registry=r)
        self.window = Gauge("selector_recent_feedback", "Feedback results behind the recent values", registry=r)


class UnknownRequest(Exception):
    pass


class AlreadyReported(Exception):
    pass


class History:

    def __init__(self, metrics, keep=5000, window=200):
        self.metrics = metrics
        self.keep = keep
        self.requests = OrderedDict()
        self.results = deque(maxlen=window)
        self.version = None
        self.lock = threading.Lock()
        self._publish()

    def new_model(self, version):
        with self.lock:
            self.version = version
            self.results.clear()
            self._publish()
        self.metrics.version.set(int(version))

    def add(self, features, alpha, algorithm, loaded):
        request_id = uuid.uuid4().hex
        with self.lock:
            self.requests[request_id] = {"at": time.time(), "features": features, "alpha": alpha, "algorithm": algorithm,
                                         "model_version": loaded.version, "pool": loaded.pool, "reported": False}
            while len(self.requests) > self.keep:
                self.requests.popitem(last=False)
        return request_id

    def get(self, request_id):
        with self.lock:
            if request_id not in self.requests:
                raise UnknownRequest
            return self.requests[request_id]

    def report(self, request_id, costs, failed, fallback_cost):
        with self.lock:
            request = self.requests.get(request_id)
            if request is None:
                raise UnknownRequest
            if request["reported"]:
                raise AlreadyReported
            request["reported"] = True
            choice = request["algorithm"]
            best = min(costs, key=costs.get)
            did_fail = choice in failed
            regret = max(0.0, (fallback_cost if did_fail else costs[choice]) - costs[best])
            self.metrics.feedback.labels(request["model_version"]).inc()
            if request["model_version"] == self.version:
                self.results.append((regret, choice == best, did_fail))
                self._publish()
        return {"algorithm": choice, "best": best, "regret": regret, "model_version": request["model_version"]}

    def recent(self, limit):
        with self.lock:
            rows = list(self.requests.values())[-limit:]
        return [{k: r[k] for k in ("at", "features", "alpha", "algorithm", "model_version")} for r in rows]

    def _publish(self):
        n = len(self.results)
        for i, gauge in enumerate((self.metrics.regret, self.metrics.accuracy, self.metrics.failed)):
            gauge.set(sum(r[i] for r in self.results) / n if n else float("nan"))
        self.metrics.window.set(n)
