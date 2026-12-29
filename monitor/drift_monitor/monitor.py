import logging
import time
from collections import deque
from dataclasses import dataclass

from .drift import distinct_scenarios, measure

log = logging.getLogger("drift_monitor")

WAITING, STABLE, LABELLING, TRAINING, COOLDOWN = STATES = ("waiting", "stable", "labelling", "training", "cooldown")


@dataclass(frozen=True)
class Settings:
    window: int = 40
    last_scenarios: int = 100


class Monitor:

    def __init__(self, settings, api, simulator, registry, launcher, metrics, clock=time.time):
        self.settings, self.api, self.simulator, self.registry = settings, api, simulator, registry
        self.launcher, self.metrics, self.clock = launcher, metrics, clock
        self.state, self.version, self.reference, self.drift = WAITING, None, None, None
        self.trigger = self.resume_at = self.last_training = None
        self.labelled = 0
        self.events = deque(maxlen=30)
        self.metrics.state(self.state)

    def _go(self, state, message):
        if state != self.state:
            log.info("%s -> %s: %s", self.state, state, message)
            self.state = state
            self.metrics.state(state)

    def _note(self, kind, **details):
        self.events.append({"at": self.clock(), "kind": kind, **details})

    def step(self):
        if self.state == LABELLING:
            self._check_labelling()
        elif self.state == TRAINING:
            self._check_training()
        self.metrics.labelled.set(self.labelled if self.state == LABELLING else 0)
        self._follow_live_model()

        recent = distinct_scenarios(self.api.recent(), self.settings.window)
        self.metrics.window.set(len(recent))
        if len(recent) < self.settings.window:
            if self.state == STABLE:
                self._go(WAITING, "too few recent scenarios")
            return
        self.drift = measure(self.reference, recent[self.reference.columns])
        self.metrics.drift(self.drift)

        if self.state == WAITING and self.simulator.status()["available"] >= self.settings.last_scenarios:
            self._go(STABLE, "monitoring")
        elif self.state == COOLDOWN and self.simulator.status()["arrived"] >= self.resume_at:
            self._note("resumed")
            self._go(STABLE, "enough new scenarios have arrived to try again")
        if self.state == STABLE and self.drift.detected:
            if self.simulator.status()["available"] < self.settings.last_scenarios:
                return
            self.trigger, self.labelled = f"drift-{int(self.clock())}", 0
            self.simulator.label(self.trigger, self.settings.last_scenarios)
            self.metrics.detected.inc()
            self._note("drift", features=list(self.drift.features), level=round(self.drift.level, 3))
            self._go(LABELLING, f"drift in {', '.join(self.drift.features[:3])}")

    def _follow_live_model(self):
        version, run_id = self.registry.live()
        if version != self.version:
            self.reference = self.registry.reference(run_id)
            self.version = version
            self.metrics.version.set(int(version))
            log.info("Comparing with the training data of model version %s", version)

    def _check_labelling(self):
        labelling = self.simulator.status()["labelling"]
        if not labelling or labelling["name"] != self.trigger or labelling["state"] == "failed":
            self._finish({"trigger": self.trigger, "outcome": "failed"})
            return
        self.labelled = labelling["done"]
        if labelling["state"] == "done":
            self.launcher.start(self.trigger)
            self._note("labelled", scenarios=labelling["labelled"])
            self._go(TRAINING, f"{labelling['labelled']} of the last {labelling['total']} scenarios labelled as {self.trigger}")

    def _check_training(self):
        succeeded = self.launcher.result()
        if succeeded is None:
            return
        outcome = {"trigger": self.trigger, "outcome": "failed"}
        if succeeded:
            outcome.update(self.registry.outcome(self.trigger))
        self._finish(outcome)

    def _finish(self, outcome):
        if outcome["outcome"] != "promoted":
            self.resume_at = self.simulator.status()["arrived"] + self.settings.last_scenarios
        self.last_training = outcome
        self.metrics.finished(outcome)
        self._note(outcome["outcome"], **{k: outcome[k] for k in ("version", "new_regret", "live_regret") if k in outcome})
        if outcome["outcome"] == "promoted":
            self._go(STABLE, f"version {outcome['version']} is live")
        else:
            self._go(COOLDOWN, f"training {outcome['outcome']}; the live model stays")

    def status(self):
        return {
            "state": self.state, "live_version": self.version,
            "drift_level": round(self.drift.level, 3) if self.drift else None,
            "drifted_features": list(self.drift.features) if self.drift else [],
            "labelled": self.labelled if self.state == LABELLING else 0, "last_scenarios": self.settings.last_scenarios,
            "last_training": self.last_training, "events": list(self.events),
        }
