import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import ks_2samp


@dataclass
class Dataset:
    features: pd.DataFrame
    costs: np.ndarray
    failed: np.ndarray
    fallback: np.ndarray
    scenario: np.ndarray
    source: np.ndarray
    pool: list[str]
    manifests: dict[str, dict]

    def take(self, rows) -> "Dataset":
        return Dataset(self.features[rows].reset_index(drop=True), self.costs[rows], self.failed[rows],
                       self.fallback[rows], self.scenario[rows], self.source[rows], self.pool, self.manifests)

    @property
    def scenarios(self) -> int:
        return len(np.unique(self.scenario))


def _load_one(folder: Path) -> Dataset:
    table = pd.read_csv(folder / "dataset.csv")
    pool = [c.removeprefix("cost_") for c in table.columns if c.startswith("cost_")]
    skip = {"scenario_id", "label", "beta", "fallback_cost", *(f"cost_{a}" for a in pool)}
    features = table[[c for c in table.columns if c not in skip]].astype(float)
    costs = table[[f"cost_{a}" for a in pool]].to_numpy(float)
    if not np.isfinite(features.to_numpy()).all() or not np.isfinite(costs).all():
        raise ValueError(f"{folder} contains missing or infinite values")

    manifest = json.loads((folder / "manifest.json").read_text())
    failures = {}
    for line in (folder / "measurements.jsonl").read_text().splitlines():
        record = json.loads(line)
        failures[record.get("id") or f"{manifest['profile']}-{record['seed']}"] = [bool(record["results"][a].get("error")) for a in pool]
    ids = table["scenario_id"].to_numpy(str)
    failed = np.array([failures[i] for i in ids])
    fallback = table["fallback_cost" if "fallback_cost" in table else "cost_TCA"].to_numpy(float)
    if not np.isfinite(fallback).all():
        raise ValueError(f"{folder} contains missing or infinite fallback costs")
    return Dataset(features, costs, failed, fallback, ids, np.full(len(ids), folder.name), pool, {folder.name: manifest})


def load(folders) -> Dataset:
    folders = [Path(f).resolve() for f in folders]
    if len({f.name for f in folders}) != len(folders):
        raise ValueError("Dataset folders must have different names")
    parts = [_load_one(f) for f in folders]
    first = parts[0]
    shared = set.intersection(*(set(p.features["alpha"]) for p in parts))
    seen = set()
    unique = []
    for folder, part in zip(folders, parts):
        if part.pool != first.pool:
            raise ValueError(f"{folder} uses another algorithm pool: {part.pool}")
        if list(part.features.columns) != list(first.features.columns):
            raise ValueError(f"{folder} has different features")
        unique.append(part.take(np.array([s not in seen for s in part.scenario]) & part.features["alpha"].isin(shared).to_numpy()))
        seen |= set(part.scenario)
    return Dataset(pd.concat([p.features for p in unique], ignore_index=True), *(np.concatenate([getattr(p, k) for p in unique])
                   for k in ("costs", "failed", "fallback", "scenario", "source")), first.pool,
                   {k: v for p in parts for k, v in p.manifests.items()})


def is_test(scenario_id: str, fraction: float) -> bool:
    return int(hashlib.sha256(scenario_id.encode()).hexdigest()[:8], 16) / 2**32 < fraction


def split(data: Dataset, fraction: float) -> tuple[Dataset, Dataset]:
    test = np.array([is_test(s, fraction) for s in data.scenario])
    if test.all() or not test.any():
        raise ValueError("Too few scenarios to make both a training and a test set")
    return data.take(~test), data.take(test)


def similar(a: Dataset, b: Dataset) -> bool:
    a, b = (d.features[~pd.Series(d.scenario).duplicated().to_numpy()].drop(columns="alpha") for d in (a, b))
    tests = [ks_2samp(a[c], b[c]) for c in a.columns]
    return not any(t.statistic > 0.3 and t.pvalue * len(tests) < 0.001 for t in tests)


def exam_sources(data: Dataset, current: list[str], earlier: list[str], seen: set[str]) -> list[str]:
    now = data.take(np.isin(data.source, current))
    chosen = []
    for name in reversed(earlier):
        if name in seen:
            break
        part = data.take(data.source == name)
        if part.scenarios and not similar(now, part):
            break
        chosen.append(name)
    return [*current, *reversed(chosen)]
