import argparse
import json
import os
import tempfile
import time
from importlib.metadata import version
from pathlib import Path

import mlflow
import numpy as np
import pandas as pd
from mlflow.exceptions import MlflowException
from mlflow.models import infer_signature

from . import data as datasets
from .evaluation import compare, metrics, scenario_regret
from .models import CANDIDATES, SelectorModel

PACKAGE = Path(__file__).resolve().parent
DEFAULT_TRACKING = f"sqlite:///{PACKAGE.parent / 'mlflow.db'}"
FOLDS = 5
MAX_CANDIDATES = 10


def folds(scenario):
    ids = np.random.default_rng(0).permutation(np.unique(scenario))
    lookup = {s: i % FOLDS for i, s in enumerate(ids)}
    return np.array([lookup[s] for s in scenario])


def cross_validate(build, current, history):
    fold = folds(current.scenario)
    choice = np.zeros(len(fold), int)
    for k in range(FOLDS):
        train = current.take(fold != k)
        x, y = with_history(train, history)
        choice[fold == k] = build().fit(x, y).scores(current.features[fold == k]).argmin(axis=1)
    return metrics(current, choice)


def with_history(current, history):
    if history is None:
        return current.features, current.costs
    return pd.concat([history.features, current.features], ignore_index=True), np.concatenate([history.costs, current.costs])


def live_version(client, name):
    try:
        return client.get_model_version_by_alias(name, "champion")
    except MlflowException as error:
        if error.error_code in ("RESOURCE_DOES_NOT_EXIST", "INVALID_PARAMETER_VALUE"):
            return None
        raise


def accepted_run(live):
    return live.tags.get("accepted_run", live.run_id)


def seen_datasets(client, live):
    if live is None:
        return set()
    tags = client.get_run(accepted_run(live)).data.tags
    return {name for key in ("current_data", "history_data") for name in tags.get(key, "").split(", ") if name}


def rejected_since(client, name, live):
    versions = sorted(client.search_model_versions(f"name='{name}'"), key=lambda v: int(v.version), reverse=True)
    start = next((int(v.version) for v in versions if v.run_id == accepted_run(live)), int(live.version))
    return [str(v.version) for v in versions if int(v.version) > start and v.tags.get("decision") == "rejected"]


def examine(test, live_model, candidates, min_confidence):
    needed = 1 - (1 - min_confidence) / len(candidates)
    live = scenario_regret(test, live_choice(live_model, test.features, test.pool))
    results = {v: compare(live, scenario_regret(test, live_choice(m, test.features, test.pool)), needed) for v, m in candidates.items()}
    passed = [v for v in results if results[v]["promote"]]
    return min(passed, key=lambda v: results[v]["new_regret"], default=None), needed, results


def model_pool(model):
    return [c.removeprefix("score_") for c in model.metadata.get_output_schema().input_names() if c.startswith("score_")]


def live_choice(model, features, pool):
    index = {a: i for i, a in enumerate(pool)}
    return model.predict(features)["algorithm"].map(index).to_numpy(int)


def train(current_dirs, history_dirs=(), model_name="algorithm-selector", experiment="algorithm-selector",
          test_fraction=0.3, min_confidence=0.9, reason="manual", trigger=""):
    everything = datasets.load([*current_dirs, *history_dirs])
    names = {Path(d).resolve().name for d in current_dirs}
    older = [Path(d).resolve().name for d in history_dirs]
    is_current = np.isin(everything.source, list(names))
    current, _ = datasets.split(everything.take(is_current), test_fraction)
    if current.scenarios < FOLDS:
        raise ValueError(f"At least {FOLDS} current training scenarios are needed, found {current.scenarios}")
    history = None
    if history_dirs:
        history, _ = datasets.split(everything.take(~is_current), test_fraction)

    plans = [(f"{name}{suffix}", build, h) for name, build in CANDIDATES.items()
             for suffix, h in ([("", None)] if history is None else [("+history", history), ("", None)])]

    client = mlflow.MlflowClient()
    live = live_version(client, model_name)
    exam = datasets.exam_sources(everything, sorted(names), older, seen_datasets(client, live)) if live else sorted(names)
    _, test = datasets.split(everything.take(np.isin(everything.source, exam)), test_fraction)
    mlflow.set_experiment(experiment)
    with mlflow.start_run(run_name=f"train-{'-'.join(sorted(names))}") as run:
        mlflow.set_tags({"reason": reason, "trigger": trigger, "current_data": ", ".join(sorted(names)),
                         "history_data": ", ".join(older) or "none", "exam_data": ", ".join(exam)})
        mlflow.log_params({"test_fraction": test_fraction, "min_confidence": min_confidence, "pool": ",".join(everything.pool),
                           "current_train_scenarios": current.scenarios, "exam_scenarios": test.scenarios,
                           "history_train_scenarios": history.scenarios if history else 0})
        for name, manifest in everything.manifests.items():
            mlflow.log_dict(manifest, f"datasets/{name}.json")

        results = {}
        for label, build, h in plans:
            with mlflow.start_run(run_name=label, nested=True):
                mlflow.log_params({"candidate": label, **build.params})
                results[label] = cross_validate(build, current, h)
                mlflow.log_metrics({f"cv_{k}": v for k, v in results[label].items()})
        best = min(plans, key=lambda p: results[p[0]]["regret"])
        label, build, h = best

        selector = build().fit(*with_history(current, h))
        model = SelectorModel(selector, current.features.columns, current.pool)
        new_choice = selector.scores(test.features).argmin(axis=1)
        test_metrics = metrics(test, new_choice)
        rule = CANDIDATES["alpha-rule"]().fit(*with_history(current, h))
        test_metrics["rule_regret"] = metrics(test, rule.scores(test.features).argmin(axis=1))["regret"]
        one = test.features.iloc[[0]]
        start = time.perf_counter()
        for _ in range(50):
            model.predict(None, one)
        test_metrics["latency_ms"] = (time.perf_counter() - start) * 20
        mlflow.log_param("best_candidate", label)
        mlflow.log_metrics({**{f"cv_{k}": v for k, v in results[label].items()}, **{f"test_{k}": v for k, v in test_metrics.items()}})

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "reference_features.csv"
            first_rows = ~pd.Series(current.scenario).duplicated().to_numpy()
            current.features[first_rows].drop(columns="alpha").to_csv(path, index=False)
            mlflow.log_artifact(str(path))

        info = mlflow.pyfunc.log_model(
            name="model", python_model=model, code_paths=[str(PACKAGE)],
            signature=infer_signature(test.features, model.predict(None, test.features)),
            pip_requirements=[f"{p}=={version(p)}" for p in ("mlflow", "scikit-learn", "pandas", "numpy", "cloudpickle")])
        earlier = rejected_since(client, model_name, live)[:MAX_CANDIDATES - 1] if live else []
        registered = mlflow.register_model(info.model_uri, model_name)
        client.set_registered_model_alias(model_name, "challenger", registered.version)
        client.set_model_version_tag(model_name, registered.version, "candidate", label)

        new = str(registered.version)
        live_model = mlflow.pyfunc.load_model(f"models:/{model_name}/{live.version}") if live else None
        same_pool = live is not None and model_pool(live_model) == list(test.pool)
        if not same_pool:
            winner = new
            decision = {"promote": True, "why": "first model" if live is None else "the algorithm pool changed",
                        "new_regret": test_metrics["regret"], "test_scenarios": test.scenarios}
        else:
            candidates = {new: mlflow.pyfunc.load_model(info.model_uri),
                          **{v: mlflow.pyfunc.load_model(f"models:/{model_name}/{v}") for v in earlier}}
            winner, needed, exams = examine(test, live_model, candidates, min_confidence)
            decision = dict(exams[winner or new])
            decision["why"] = ("not clearly better than the live model" if winner is None else
                               "better than the live model" if winner == new else "an earlier model is better than the live model")
            decision.update(live_version=live.version, needed_confidence=needed)
            mlflow.log_metrics({"live_regret": decision["live_regret"], "confidence_better": exams[new]["confidence"],
                                "confidence_needed": needed})
            mlflow.log_dict(exams, "exam.json")
        mlflow.log_metric("decided_regret", decision["new_regret"])
        if decision["promote"]:
            if same_pool:
                client.set_registered_model_alias(model_name, "previous", live.version)
            elif live is not None and "previous" in client.get_registered_model(model_name).aliases:
                client.delete_registered_model_alias(model_name, "previous")
            client.set_model_version_tag(model_name, winner, "accepted_run", run.info.run_id)
            client.set_registered_model_alias(model_name, "champion", winner)
            client.set_model_version_tag(model_name, winner, "decision", "promoted")
        if new != winner:
            client.set_model_version_tag(model_name, new, "decision", "rejected")
        decision["version"] = winner or new
        mlflow.set_tag("decision", "promoted" if decision["promote"] else "rejected")
        mlflow.set_tag("model_version", decision["version"])
        summary = {"run_id": run.info.run_id, "version": registered.version, "best_candidate": label,
                   "cv_regret": {k: round(v["regret"], 5) for k, v in results.items()}, "test": test_metrics, "decision": decision}
        mlflow.log_dict(summary, "summary.json")
    return summary


def main():
    p = argparse.ArgumentParser(description="Train the candidate selectors, record them in MLflow and promote the best one if it earns it.")
    p.add_argument("--current", "--data", nargs="+", required=True, help="dataset folders that represent today's conditions")
    p.add_argument("--history", nargs="*", default=[], help="older dataset folders, from old to new; they may help training, and the ones since the live model also join the exam")
    p.add_argument("--test-fraction", type=float, default=0.3)
    p.add_argument("--min-confidence", type=float, default=0.9, help="confidence needed to replace the live model")
    p.add_argument("--reason", default="manual", help="why this training started, for example drift")
    p.add_argument("--trigger", default="", help="id of the drift event, so the monitor can find this run")
    args = p.parse_args()
    mlflow.set_tracking_uri(os.environ.get("MLFLOW_TRACKING_URI", DEFAULT_TRACKING))
    print(json.dumps(train(args.current, args.history, test_fraction=args.test_fraction,
                           min_confidence=args.min_confidence, reason=args.reason, trigger=args.trigger), indent=2))


if __name__ == "__main__":
    main()
