from dataclasses import dataclass

import pandas as pd
from scipy.stats import ks_2samp


@dataclass(frozen=True)
class Drift:
    level: float
    features: tuple[str, ...]
    distances: dict[str, float]

    @property
    def detected(self):
        return bool(self.features)


def distinct_scenarios(requests, window):
    seen = {}
    for r in requests:
        key = tuple(sorted(r["features"].items()))
        seen.pop(key, None)
        seen[key] = r["features"]
    return pd.DataFrame(list(seen.values())[-window:])


def measure(reference, recent, significance=0.001, min_distance=0.3) -> Drift:
    distances, drifted = {}, []
    for name in reference.columns:
        test = ks_2samp(reference[name], recent[name], method="asymp")
        distances[name] = float(test.statistic)
        if test.pvalue * len(reference.columns) < significance and test.statistic > min_distance:
            drifted.append(name)
    drifted.sort(key=distances.get, reverse=True)
    return Drift(max(distances.values()), tuple(drifted), distances)
