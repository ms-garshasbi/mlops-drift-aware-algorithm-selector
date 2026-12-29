import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from drift_monitor.app import Metrics, create_app
from drift_monitor.clients import KubernetesLauncher, LocalLauncher
from drift_monitor.drift import distinct_scenarios, measure
from drift_monitor.monitor import Monitor, Settings


def scenarios(n, users, seed=0):
    rng = np.random.default_rng(seed)
    return pd.DataFrame({"users": rng.integers(*users, n).astype(float), "nodes": rng.normal(20, 5, n), "delay": rng.random(n)})


NORMAL, MANY = (2, 21), (60, 121)


class World:

    def __init__(self):
        self.now, self.version, self.requests = 1000.0, "1", []
        self.available = self.arrived = 100
        self.labelling = None
        self.references = {"run-1": scenarios(200, NORMAL, 1)}
        self.started, self.finished, self.result_of = [], None, None
        self.down = False

    def traffic(self, n, users, seed):
        for row in scenarios(n, users, seed).to_dict("records"):
            self.requests += [{"features": row, "alpha": a} for a in (0.1, 0.5, 0.9)]

    def recent(self):
        if self.down:
            raise ConnectionError("API down")
        return self.requests

    def status(self): return {"available": self.available, "arrived": self.arrived, "labelling": self.labelling}
    def label(self, name, last): self.labelling = {"name": name, "state": "running", "done": 0, "total": last, "labelled": 0}
    def live(self): return self.version, f"run-{self.version}"
    def reference(self, run_id): return self.references[run_id]
    def start(self, trigger): self.started.append(trigger); self.finished = None
    def result(self): return self.finished
    def outcome(self, trigger): return self.result_of


@pytest.fixture
def world():
    return World()


@pytest.fixture
def monitor(world):
    return Monitor(Settings(), world, world, world, world, Metrics(), clock=lambda: world.now)


def value(monitor, name, **labels):
    return monitor.metrics.registry.get_sample_value(name, labels)


def drift_until_training(world, monitor):
    world.traffic(40, NORMAL, 2)
    monitor.step()
    assert monitor.state == "stable" and monitor.drift.level < 0.4
    world.traffic(40, MANY, 3)
    monitor.step()
    assert monitor.state == "labelling" and monitor.drift.features == ("users",)
    assert world.labelling["name"] == "drift-1000" and world.labelling["total"] == 100
    world.labelling["done"] = 60
    monitor.step()
    assert monitor.state == "labelling" and monitor.status()["labelled"] == 60 and not world.started
    assert value(monitor, "drift_labelled_scenarios") == 60
    world.labelling.update(state="done", done=100, labelled=97)
    monitor.step()
    assert monitor.state == "training" and world.started == ["drift-1000"]
    monitor.step()
    assert monitor.state == "training" and len(world.started) == 1


def test_after_clearing_a_drift_waits_for_enough_scenarios(world, monitor):
    world.traffic(40, NORMAL, 2)
    monitor.step()
    world.traffic(40, MANY, 3)
    world.available = 99
    monitor.step()
    assert monitor.state == "stable" and monitor.drift.detected and world.labelling is None and not monitor.events
    world.available = 100
    monitor.step()
    assert monitor.state == "labelling"


def test_same_distribution_rarely_raises_an_alarm():
    reference = scenarios(218, NORMAL, 1)
    alarms = sum(measure(reference, scenarios(40, NORMAL, s)).detected for s in range(100, 400))
    assert alarms <= 6
    assert all(measure(reference, scenarios(40, MANY, s)).detected for s in range(20))


def test_one_scenario_with_several_weights_counts_once(world):
    world.traffic(10, NORMAL, 1)
    assert len(distinct_scenarios(world.requests, 40)) == 10
    assert distinct_scenarios(world.requests, 4)["nodes"].iloc[-1] == world.requests[-1]["features"]["nodes"]


def test_a_scenario_that_comes_back_counts_as_recent(world, monitor):
    world.traffic(40, NORMAL, 1)
    world.traffic(40, MANY, 3)
    world.traffic(40, NORMAL, 1)
    monitor.step()
    assert monitor.state == "stable" and monitor.drift.level < 0.4


def test_waits_for_enough_scenarios(world, monitor):
    world.traffic(39, MANY, 1)
    monitor.step()
    assert monitor.state == "waiting"


def test_waits_until_enough_scenarios_exist_to_learn_from(world, monitor):
    world.traffic(40, MANY, 1)
    world.available = 99
    monitor.step()
    assert monitor.state == "waiting" and world.labelling is None
    world.available = 100
    monitor.step()
    assert monitor.state == "labelling"


def test_drift_leads_to_a_promoted_model_and_then_calm(world, monitor):
    drift_until_training(world, monitor)
    world.version, world.references["run-2"] = "2", scenarios(80, MANY, 5)
    world.finished, world.result_of = True, {"outcome": "promoted", "version": "2", "new_regret": .01, "live_regret": .02}
    monitor.step()
    assert monitor.state == "stable" and not monitor.drift.detected and monitor.version == "2"
    assert value(monitor, "drift_retrainings_total", outcome="promoted") == 1
    assert value(monitor, "drift_last_exam_regret", model="new") == .01 and value(monitor, "drift_last_exam_regret", model="live") == .02
    assert value(monitor, "drift_state", state="stable") == 1 and value(monitor, "drift_state", state="training") == 0
    events = monitor.status()["events"]
    assert [e["kind"] for e in events] == ["drift", "labelled", "promoted"]
    assert events[0]["features"] == ["users"] and events[1]["scenarios"] == 97 and events[2]["version"] == "2"
    world.traffic(40, NORMAL, 9)
    monitor.step()
    assert monitor.state == "labelling"


@pytest.mark.parametrize("finished,result,expected", [(True, {"outcome": "rejected", "version": "2"}, "rejected"), (False, None, "failed")])
def test_no_better_model_starts_a_cooldown(world, monitor, finished, result, expected):
    drift_until_training(world, monitor)
    world.finished, world.result_of = finished, result
    monitor.step()
    assert monitor.state == "cooldown" and monitor.status()["last_training"]["outcome"] == expected
    world.arrived += 99
    monitor.step()
    assert monitor.state == "cooldown" and len(world.started) == 1
    world.arrived, world.now = world.arrived + 1, 2000
    monitor.step()
    assert monitor.state == "labelling" and world.labelling["name"] == "drift-2000"
    assert [e["kind"] for e in monitor.status()["events"]][2:] == [expected, "resumed", "drift"]


@pytest.mark.parametrize("problem", [None, {"name": "drift-1000", "state": "failed", "done": 3, "total": 100, "labelled": 3}])
def test_failed_labelling_does_not_block_the_monitor(world, monitor, problem):
    world.traffic(40, MANY, 3)
    monitor.step()
    assert monitor.state == "labelling"
    world.labelling = problem
    monitor.step()
    assert monitor.state == "cooldown" and not world.started


def test_service_keeps_running_when_another_service_is_down(world, monitor):
    world.down = True
    with TestClient(create_app(monitor, monitor.metrics, seconds=0.01)) as client:
        while value(monitor, "drift_check_errors_total") < 3:
            pass
        assert client.get("/health").status_code == 200
        world.traffic(40, NORMAL, 2)
        world.down = False
        while client.get("/status").json()["state"] != "stable":
            pass
        assert "drift_level" in client.get("/metrics").text


def test_training_command_uses_older_datasets_as_history(tmp_path):
    for name in ("drift-1", "drift-2", "drift-3.partial-9"):
        (tmp_path / "datasets" / name).mkdir(parents=True)
        (tmp_path / "datasets" / name / "manifest.json").write_text("{}")
    command = LocalLauncher("training", tmp_path, [tmp_path / "normal"], "http://x").command("drift-2")
    current, history = command[command.index("--current") + 1], command[command.index("--history") + 1:command.index("--reason")]
    assert current.endswith("datasets/drift-2")
    assert [p.rsplit("/", 1)[1] for p in history] == ["normal", "drift-1"]


def test_datasets_with_another_algorithm_pool_are_left_out(tmp_path):
    for name, pool in (("drift-1", ["SA", "GA"]), ("drift-2", ["SA"]), ("drift-3", ["SA"])):
        (tmp_path / "datasets" / name).mkdir(parents=True)
        (tmp_path / "datasets" / name / "manifest.json").write_text(json.dumps({"config": {"pool": pool}}))
    command = LocalLauncher("training", tmp_path, [tmp_path / "normal"], "http://x").command("drift-3")
    history = command[command.index("--history") + 1:command.index("--reason")]
    assert [p.rsplit("/", 1)[1] for p in history] == ["normal", "drift-2"]


def test_kubernetes_job_is_created_from_the_template_and_followed(tmp_path):
    from types import SimpleNamespace as Obj

    from kubernetes.client import ApiException

    class Batch:
        jobs, conditions = {}, None

        def create_namespaced_job(self, namespace, job):
            if job["metadata"]["name"] in self.jobs:
                raise ApiException(status=409)
            self.jobs[job["metadata"]["name"]] = (namespace, job)

        def read_namespaced_job(self, name, namespace):
            if name not in self.jobs:
                raise ApiException(status=404)
            return Obj(status=Obj(conditions=self.conditions))

    template = Path(__file__).parents[2] / "k8s" / "training-job.yaml"
    batch = Batch()
    launcher = KubernetesLauncher(template, tmp_path, ["/initial/normal-v3"], batch, "ecsp")
    launcher.start("drift-7")
    launcher.start("drift-7")
    namespace, job = batch.jobs["train-drift-7"]
    args = job["spec"]["template"]["spec"]["containers"][0]["args"]
    assert namespace == "ecsp" and args[args.index("--current") + 1] == f"{tmp_path}/datasets/drift-7"
    assert args[args.index("--history") + 1] == "/initial/normal-v3" and args[-1] == "drift-7"
    assert launcher.result() is None
    batch.conditions = [Obj(type="Complete", status="True")]
    assert launcher.result() is True
    batch.conditions = [Obj(type="Failed", status="True")]
    assert launcher.result() is False
    batch.jobs.clear()
    assert launcher.result() is False


def test_an_earlier_model_that_goes_live_is_compared_with_the_latest_scenarios():
    from types import SimpleNamespace as N
    from drift_monitor import clients
    registry = clients.Registry.__new__(clients.Registry)
    registry.model_name = registry.experiment = "m"
    run = N(data=N(tags={"decision": "promoted", "model_version": "3"}, metrics={"test_regret": .04, "decided_regret": .02, "live_regret": .03}))
    registry.client = N(get_model_version_by_alias=lambda *_: N(version=3, run_id="old", tags={"accepted_run": "new"}),
                        get_experiment_by_name=lambda _: N(experiment_id="1"), search_runs=lambda *_, **__: [run])
    assert registry.live() == ("3", "new")
    assert registry.outcome("t") == {"outcome": "promoted", "version": "3", "new_regret": .02, "live_regret": .03}
