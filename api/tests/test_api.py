import json
import math
import time

import pandas as pd
import pytest
from fastapi.testclient import TestClient

from selector_api.app import create_app
from selector_api.live_model import Loaded

POOL = ("TCA", "SA", "MP")


class FakeModel:

    def __init__(self, best):
        self.best = best

    def predict(self, frame):
        assert list(frame.columns) == ["users", "nodes", "alpha"]
        choices = [self.best if users > 10 and alpha > 0.2 else "MP" for users, alpha in zip(frame["users"], frame["alpha"])]
        return pd.DataFrame([{"algorithm": c, **{f"score_{a}": 0.0 if a == c else 0.5 for a in POOL}} for c in choices])


class FakeRegistry:
    def __init__(self, version="1"):
        self.version, self.broken = version, False

    def live_version(self):
        if self.version is None:
            raise RuntimeError("no champion")
        return self.version

    def load(self, version):
        if self.broken:
            raise RuntimeError("cannot load")
        return Loaded(version, FakeModel("SA" if version == "1" else "TCA"), ("users", "nodes"), POOL)


@pytest.fixture
def registry():
    return FakeRegistry()


@pytest.fixture
def client(registry):
    with TestClient(create_app(registry, refresh_seconds=3600)) as c:
        deadline = time.time() + 5
        while registry.version and c.get("/ready").status_code != 200 and time.time() < deadline:
            time.sleep(0.01)
        yield c


def ask(client, users=20, alpha=0.5, **extra):
    return client.post("/predict", json={"features": {"users": users, "nodes": 5, **extra}, "alpha": alpha})


def value(client, name):
    for line in client.get("/metrics").text.splitlines():
        if line.startswith(name + " "):
            return float(line.split()[-1])
    raise AssertionError(f"{name} not exported")


def test_predict_returns_the_choice_and_a_ranking(client):
    out = ask(client).json()
    assert (out["algorithm"], out["fallback"], out["model_version"]) == ("SA", "TCA", "1")
    assert out["ranking"][0] == "SA" and sorted(out["ranking"]) == sorted(POOL)
    assert ask(client, users=5).json()["algorithm"] == "MP"
    assert value(client, 'selector_predictions_total{algorithm="SA",model_version="1"}') == 1
    recent = client.get("/recent", params={"limit": 1}).json()["requests"]
    assert len(recent) == 1 and recent[0]["features"] == {"users": 5, "nodes": 5}


def test_choices_show_the_effect_of_alpha_without_counting_as_requests(client):
    request_id = ask(client).json()["request_id"]
    out = client.get(f"/choices/{request_id}").json()
    assert out["alphas"][0] == 0 and out["alphas"][-1] == 1 and len(out["alphas"]) == 101
    assert out["algorithms"][20] == "MP" and out["algorithms"][25] == "SA" and out["model_version"] == "1"
    assert out["algorithms"] == sorted(out["algorithms"])
    assert len(client.get("/recent").json()["requests"]) == 1
    assert client.get("/choices/unknown").status_code == 404


@pytest.mark.parametrize("body", [
    {"features": {"users": 5}, "alpha": 0.5},
    {"features": {"users": 5, "nodes": 5, "other": 1}, "alpha": 0.5},
    {"features": {"users": -5, "nodes": 5}, "alpha": 0.5},
    {"features": {"users": float("nan"), "nodes": 5}, "alpha": 0.5},
    {"features": {"users": 5, "nodes": 5}, "alpha": 1.5},
    {"features": {"users": 5, "nodes": 5}},
])
def test_bad_input_is_refused(client, body):
    response = client.post("/predict", content=json.dumps(body), headers={"content-type": "application/json"})
    assert response.status_code == 422, response.text
    assert client.get("/recent").json()["requests"] == []


def test_feedback_updates_regret_and_accuracy(client):
    assert math.isnan(value(client, "selector_recent_regret"))
    first, second, third = (ask(client).json()["request_id"] for _ in range(3))
    send = lambda rid, sa, failed=(): client.post("/feedback", json={"request_id": rid, "costs": {"TCA": .5, "SA": sa, "MP": .3}, "failed": list(failed)})
    assert send(first, .1).json()["regret"] == 0
    assert send(second, .4).json()["regret"] == pytest.approx(.1)
    assert send(third, 1, ["SA"]).json()["regret"] == pytest.approx(.2)
    assert value(client, "selector_recent_regret") == pytest.approx(.1)
    assert value(client, "selector_recent_accuracy") == pytest.approx(1 / 3)
    assert value(client, "selector_recent_failed_choices") == pytest.approx(1 / 3)
    assert send(first, .1).status_code == 409
    assert send("nope", .1).status_code == 404
    rid = ask(client).json()["request_id"]
    assert client.post("/feedback", json={"request_id": rid, "costs": {"SA": .1}}).status_code == 422
    assert send(rid, .1).status_code == 200


@pytest.mark.parametrize(("extra", "regret"), [({"fallback_cost": .8}, .5), ({"fallback_cost": .1}, 0), ({}, .7)])
def test_the_fallback_may_be_outside_the_pool(extra, regret):
    registry = FakeRegistry("1")
    registry.load = lambda version: Loaded(version, FakeModel("SA"), ("users", "nodes"), ("SA", "MP"))
    with TestClient(create_app(registry, refresh_seconds=3600)) as c:
        while c.get("/ready").status_code != 200:
            pass
        rid = ask(c).json()["request_id"]
        out = c.post("/feedback", json={"request_id": rid, "costs": {"SA": 1, "MP": .3}, "failed": ["SA"], **extra}).json()
        assert out["regret"] == pytest.approx(regret)


def test_a_promoted_model_is_picked_up_and_problems_keep_the_old_one(client, registry):
    old = ask(client).json()
    live = client.app.state.live
    registry.version, registry.broken = "2", True
    assert not live.refresh()
    assert ask(client).json()["model_version"] == "1"
    assert value(client, "selector_model_refresh_failures_total") == 1

    registry.broken = False
    assert live.refresh() and not live.refresh()
    new = ask(client).json()
    assert (new["algorithm"], new["model_version"]) == ("TCA", "2")
    assert value(client, "selector_model_version") == 2
    costs = {"TCA": .5, "SA": .9, "MP": .3}
    client.post("/feedback", json={"request_id": old["request_id"], "costs": costs})
    assert value(client, "selector_recent_feedback") == 0
    client.post("/feedback", json={"request_id": new["request_id"], "costs": costs})
    assert value(client, "selector_recent_regret") == pytest.approx(.2)


def test_without_a_model_the_api_is_alive_but_not_ready():
    with TestClient(create_app(FakeRegistry(None), refresh_seconds=3600)) as c:
        assert c.get("/health").status_code == 200
        assert c.get("/ready").status_code == 503
        assert ask(c).status_code == 503
        assert c.get("/unknown/123").status_code == 404
        assert 'path="other"' in c.get("/metrics").text
