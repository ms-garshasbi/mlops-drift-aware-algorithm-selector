import json
import sys

import mlflow
import numpy as np
import pandas as pd
import pytest

from selector import data as datasets
from selector.evaluation import compare, metrics, row_regret, scenario_regret
from selector.models import TwoPartCostModel
from selector import train as training
from selector.train import examine, rejected_since, train

POOL = ["TCA", "SA", "MP"]
ALPHAS = [0.0, 0.5, 1.0]


def write_dataset(folder, profile, seeds, best_above, fail_seed=None, without=(), fallback_cost=None, shift=0):
    folder.mkdir()
    rows, lines = [], []
    for seed in seeds:
        x = np.random.default_rng(seed).random()
        costs = {"TCA": 0.5, "SA": 0.1 if x > best_above else 0.9, "MP": 0.9 if x > best_above else 0.1}
        failed = {a: seed == fail_seed and a == "SA" for a in POOL}
        costs = {a: 1.0 if failed[a] else c for a, c in costs.items()}
        for alpha in ALPHAS:
            rows.append({"scenario_id": f"{profile}-{seed}", "x": x, "users": seed % 7 + shift * 7, "alpha": alpha, "beta": 1 - alpha,
                         **{f"cost_{a}": c for a, c in costs.items() if a not in without}, "label": min(costs, key=costs.get),
                         **({} if fallback_cost is None else {"fallback_cost": fallback_cost})})
        lines.append(json.dumps({"seed": seed, "results": {a: {"error": "none"} if failed[a] else {} for a in POOL}}))
    pd.DataFrame(rows).to_csv(folder / "dataset.csv", index=False)
    (folder / "measurements.jsonl").write_text("\n".join(lines) + "\n")
    (folder / "manifest.json").write_text(json.dumps({"profile": profile}))
    return folder


@pytest.fixture
def tracking(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    mlflow.set_tracking_uri(f"sqlite:///{tmp_path}/test.db")
    return mlflow.MlflowClient()


def test_split_keeps_scenarios_whole_and_stable(tmp_path):
    a = write_dataset(tmp_path / "a", "a", range(100), 0.5)
    b = write_dataset(tmp_path / "b", "b", range(100), 0.5)
    train_a, test_a = datasets.split(datasets.load([a]), 0.3)
    assert not set(train_a.scenario) & set(test_a.scenario)
    assert 15 < test_a.scenarios < 45
    _, test_ab = datasets.split(datasets.load([a, b]), 0.3)
    assert set(test_a.scenario) <= set(test_ab.scenario)


def test_repeated_scenarios_count_once(tmp_path):
    a = write_dataset(tmp_path / "a", "a", range(10), 0.5)
    b = write_dataset(tmp_path / "b", "a", range(5, 15), 0.5)
    d = datasets.load([a, b])
    assert d.scenarios == 15 and len(d.scenario) == 15 * len(ALPHAS) == len(d.features) == len(d.costs)
    assert set(d.source[d.scenario == "a-7"]) == {"a"}


def test_only_shared_alphas_are_used(tmp_path, monkeypatch):
    new = write_dataset(tmp_path / "new", "new", range(10), 0.5)
    monkeypatch.setattr(sys.modules[__name__], "ALPHAS", [0.0, 0.25, 0.5, 0.75, 1.0])
    old = write_dataset(tmp_path / "old", "old", range(10), 0.5)
    d = datasets.load([new, old])
    assert set(d.features["alpha"]) == {0.0, 0.5, 1.0} and len(d.scenario) == 20 * 3 == len(d.costs)
    assert len(datasets.load([old]).scenario) == 10 * 5


def test_failed_choice_uses_the_fallback(tmp_path):
    d = datasets.load([write_dataset(tmp_path / "a", "a", range(10), 0.0, fail_seed=3)])
    choice = np.full(len(d.scenario), POOL.index("SA"))
    row = d.scenario == "a-3"
    assert row_regret(d, choice)[row] == pytest.approx(0)
    assert row_regret(d, choice, fallback=False)[row] == pytest.approx(0.5)
    assert metrics(d, choice)["failed_choices"] == pytest.approx(0.1)
    assert len(scenario_regret(d, choice)) == 10


def test_the_fallback_may_be_outside_the_pool(tmp_path):
    for cost, expected in ((0.95, 0.05), (0.2, 0)):
        d = datasets.load([write_dataset(tmp_path / str(cost), "a", range(10), 0.0, fail_seed=3, without=["TCA"], fallback_cost=cost)])
        assert d.pool == ["SA", "MP"] and list(d.features.columns) == ["x", "users", "alpha"]
        regret = row_regret(d, np.full(len(d.scenario), d.pool.index("SA")))
        assert regret[d.scenario == "a-3"] == pytest.approx(expected)


def test_two_part_model_applies_the_sla_weight():
    rows = [(x, a) for x in np.linspace(0, 1, 30) for a in ALPHAS]
    features = pd.DataFrame(rows, columns=["x", "alpha"])
    alpha = features["alpha"].to_numpy()
    model = TwoPartCostModel().fit(features, np.column_stack([alpha, 1 - alpha]))
    unseen = pd.DataFrame({"x": [0.5, 0.5], "alpha": [0.3, 0.8]})
    assert list(model.scores(unseen).argmin(axis=1)) == [0, 1]
    with pytest.raises(ValueError, match="alpha = 0"):
        TwoPartCostModel().fit(features[alpha > 0], np.zeros((60, 2)))


def test_compare_only_promotes_clear_improvements():
    rng = np.random.default_rng(1)
    live = rng.random(40) * 0.04
    assert compare(live, live * 0.5)["promote"]
    assert not compare(live, live)["promote"]
    assert not compare(live, live * 1.5)["promote"]
    noisy = live + rng.normal(0, 0.05, 40)
    assert not compare(live, noisy - (noisy - live).mean() - 0.0005)["promote"]


def test_training_promotes_after_drift_but_not_without_it(tmp_path, tracking):
    normal = write_dataset(tmp_path / "normal", "normal", range(120), 0.5)
    first = train([normal])
    assert first["decision"]["why"] == "first model"
    assert first["best_candidate"] != "alpha-rule"
    assert first["test"]["regret"] < 0.1

    again = train([normal])
    assert not again["decision"]["promote"]
    assert tracking.get_model_version_by_alias("algorithm-selector", "champion").version == first["version"]

    drifted = write_dataset(tmp_path / "drifted", "drifted", range(1000, 1120), 0.9)
    third = train([drifted], [normal], reason="drift")
    assert third["decision"]["promote"] and third["decision"]["new_regret"] < third["decision"]["live_regret"]
    aliases = tracking.get_registered_model("algorithm-selector").aliases
    assert str(aliases["champion"]) == str(third["version"]) and str(aliases["previous"]) == str(first["version"])

    served = mlflow.pyfunc.load_model("models:/algorithm-selector@champion")
    out = served.predict(pd.DataFrame({"x": [0.95, 0.2], "users": [1.0, 1.0], "alpha": [0.5, 0.5]}))
    assert list(out["algorithm"]) == ["SA", "MP"]


def test_the_exam_grows_until_a_new_model_is_accepted(tmp_path, tracking):
    def attempt(current, history):
        result = train([current], history, reason="drift")
        run = tracking.get_run(result["run_id"]).data
        return result, run.tags["exam_data"], int(run.params["exam_scenarios"])

    normal, a, b, c = (write_dataset(tmp_path / n, n, seeds, 0.5) for n, seeds in
                       [("normal", range(120)), ("a", range(200, 300)), ("b", range(300, 400)), ("c", range(400, 500))])
    train([normal])
    first, data, small = attempt(a, [normal])
    assert not first["decision"]["promote"] and data == "a"
    second, data, large = attempt(b, [normal, a])
    assert not second["decision"]["promote"] and data == "b, a" and large > small
    drifted = write_dataset(tmp_path / "d", "d", range(1000, 1120), 0.9, shift=2)
    third, data, _ = attempt(drifted, [normal, a, b])
    assert third["decision"]["promote"] and data == "d"
    _, data, _ = attempt(c, [normal, a, b, drifted])
    assert data == "c"


def test_a_rejected_model_gets_a_second_chance(tmp_path, tracking, monkeypatch):
    normal = write_dataset(tmp_path / "normal", "normal", range(120), 0.5)
    a, b, c = (write_dataset(tmp_path / n, n, seeds, 0.9) for n, seeds in [("a", range(200, 320)), ("b", range(400, 520)), ("c", range(600, 720))])
    first = train([normal])
    good = train([a], [normal], min_confidence=1.1)
    assert not good["decision"]["promote"]
    with monkeypatch.context() as m:
        m.setattr(training, "CANDIDATES", {"alpha-rule": training.CANDIDATES["alpha-rule"]})
        later = train([b], [normal, a], trigger="t")
    assert later["decision"]["promote"] and later["decision"]["version"] == str(good["version"]) != str(later["version"])
    assert later["decision"]["new_regret"] < later["test"]["regret"]
    live = tracking.get_model_version_by_alias("algorithm-selector", "champion")
    assert str(live.version) == str(good["version"]) and live.tags["decision"] == "promoted"
    assert str(tracking.get_registered_model("algorithm-selector").aliases["previous"]) == str(first["version"])
    run = tracking.get_run(later["run_id"]).data
    assert run.tags["model_version"] == str(good["version"]) and run.metrics["decided_regret"] == later["decision"]["new_regret"]
    assert live.tags["accepted_run"] == later["run_id"]
    assert rejected_since(tracking, "algorithm-selector", live) == []
    assert tracking.get_run(train([c], [normal, a, b])["run_id"]).data.tags["exam_data"] == "c"


def test_more_candidates_need_more_confidence(tmp_path):
    data = datasets.load([write_dataset(tmp_path / "a", "a", range(60), 0.5)])

    class Model:
        def __init__(self, wrong): self.wrong = wrong
        def predict(self, x):
            best, other = np.where(x["x"] > 0.5, "SA", "MP"), np.where(x["x"] > 0.5, "MP", "SA")
            return pd.DataFrame({"algorithm": np.where(x["x"] * 7 % 1 < self.wrong, other, best)})
    winner, needed, _ = examine(data, Model(0.9), {"2": Model(0.5), "3": Model(0.1)}, 0.9)
    assert winner == "3" and needed == pytest.approx(0.95)
    winner, needed, results = examine(data, Model(0.1), {str(v): Model(0.5) for v in range(5)}, 0.9)
    assert winner is None and needed == pytest.approx(0.98) and len(results) == 5


def test_a_new_algorithm_pool_replaces_the_model_without_a_comparison(tmp_path, tracking):
    old = write_dataset(tmp_path / "old", "normal", range(60), 0.5)
    train([old])
    train([write_dataset(tmp_path / "drifted", "drifted", range(1000, 1120), 0.9)], reason="drift")
    assert "previous" in tracking.get_registered_model("algorithm-selector").aliases
    new = write_dataset(tmp_path / "new", "normal", range(60), 0.5, without=["TCA"], fallback_cost=0.5)
    result = train([new])
    assert result["decision"]["promote"] and result["decision"]["why"] == "the algorithm pool changed"
    aliases = tracking.get_registered_model("algorithm-selector").aliases
    assert str(aliases["champion"]) == str(result["version"]) and "previous" not in aliases
    with pytest.raises(ValueError, match="another algorithm pool"):
        train([new], [old])
