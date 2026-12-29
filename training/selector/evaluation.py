import numpy as np

NEAR = 0.005


def row_regret(data, choice, fallback=True):
    rows = np.arange(len(choice))
    cost = data.costs[rows, choice]
    if fallback:
        cost = np.where(data.failed[rows, choice], data.fallback, cost)
    return np.maximum(cost - data.costs.min(axis=1), 0)


def scenario_regret(data, choice, fallback=True):
    _, index = np.unique(data.scenario, return_inverse=True)
    return np.bincount(index, row_regret(data, choice, fallback)) / np.bincount(index)


def metrics(data, choice):
    regret = row_regret(data, choice)
    return {
        "regret": float(scenario_regret(data, choice).mean()),
        "regret_no_fallback": float(scenario_regret(data, choice, fallback=False).mean()),
        "accuracy": float((choice == data.costs.argmin(axis=1)).mean()),
        "near_best": float((regret < NEAR).mean()),
        "failed_choices": float(data.failed[np.arange(len(choice)), choice].mean()),
    }


def compare(live, new, min_confidence=0.9, samples=10_000):
    gain = np.asarray(live) - np.asarray(new)
    picks = np.random.default_rng(0).integers(0, len(gain), (samples, len(gain)))
    confidence = float((gain[picks].mean(axis=1) > 0).mean())
    return {
        "live_regret": float(np.mean(live)),
        "new_regret": float(np.mean(new)),
        "confidence": confidence,
        "test_scenarios": len(gain),
        "promote": bool(gain.mean() > 0 and confidence >= min_confidence),
    }
