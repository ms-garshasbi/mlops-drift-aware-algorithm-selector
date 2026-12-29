import json
import os
import subprocess
import tempfile
from pathlib import Path

import httpx
import mlflow
import pandas as pd
import yaml


class Api:
    def __init__(self, url):
        self.http = httpx.Client(base_url=url, timeout=10)

    def recent(self):
        return self.http.get("/recent", params={"limit": 5000}).raise_for_status().json()["requests"]


class Simulator:
    def __init__(self, url):
        self.http = httpx.Client(base_url=url, timeout=60)

    def status(self):
        return self.http.get("/status").raise_for_status().json()

    def label(self, name, last):
        self.http.post("/label", json={"name": name, "last": last}).raise_for_status()


class Registry:
    def __init__(self, model_name="algorithm-selector", experiment="algorithm-selector"):
        self.model_name, self.experiment = model_name, experiment
        self.client = mlflow.MlflowClient()

    def live(self):
        version = self.client.get_model_version_by_alias(self.model_name, "champion")
        return str(version.version), version.tags.get("accepted_run", version.run_id)

    def reference(self, run_id):
        with tempfile.TemporaryDirectory() as folder:
            return pd.read_csv(mlflow.artifacts.download_artifacts(run_id=run_id, artifact_path="reference_features.csv", dst_path=folder))

    def outcome(self, trigger):
        experiment = self.client.get_experiment_by_name(self.experiment)
        runs = self.client.search_runs([experiment.experiment_id], f"tags.trigger = '{trigger}'", max_results=1)
        if not runs:
            return {"outcome": "failed"}
        tags, values = runs[0].data.tags, runs[0].data.metrics
        return {"outcome": tags.get("decision", "failed"), "version": tags.get("model_version"),
                "new_regret": values.get("decided_regret", values.get("test_regret")), "live_regret": values.get("live_regret")}


def algorithm_pool(dataset):
    manifest = dataset / "manifest.json"
    return json.loads(manifest.read_text()).get("config", {}).get("pool") if manifest.exists() else None


def training_arguments(trigger, data_dir, initial):
    datasets = data_dir / "datasets"
    pool = algorithm_pool(datasets / trigger)
    older = sorted(p.parent for p in datasets.glob("*/manifest.json") if p.parent.name != trigger and ".partial" not in p.parent.name
                   and algorithm_pool(p.parent) == pool)
    return ["--current", str(datasets / trigger), "--history", *map(str, [*initial, *older]), "--reason", "drift", "--trigger", trigger]


class LocalLauncher:

    def __init__(self, training_dir, data_dir, initial_data, tracking_uri):
        self.training_dir = Path(training_dir).resolve()
        self.data_dir = Path(data_dir).resolve()
        self.initial = [Path(p).resolve() for p in initial_data]
        self.tracking_uri = tracking_uri
        self.process = None

    def command(self, trigger):
        return ["uv", "run", "--directory", str(self.training_dir), "python", "-m", "selector.train",
                *training_arguments(trigger, self.data_dir, self.initial)]

    def start(self, trigger):
        logs = self.data_dir / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        env = {k: v for k, v in os.environ.items() if k != "VIRTUAL_ENV"} | {"MLFLOW_TRACKING_URI": self.tracking_uri}
        with open(logs / f"{trigger}.log", "w") as log:
            self.process = subprocess.Popen(self.command(trigger), stdout=log, stderr=subprocess.STDOUT, env=env)

    def result(self):
        code = self.process.poll()
        return None if code is None else code == 0


class KubernetesLauncher:

    def __init__(self, template_file, data_dir, initial_data, batch=None, namespace=None):
        from kubernetes import client, config
        if batch is None:
            config.load_incluster_config()
            batch = client.BatchV1Api()
            namespace = Path("/var/run/secrets/kubernetes.io/serviceaccount/namespace").read_text().strip()
        self.batch, self.namespace, self.api_error = batch, namespace, client.ApiException
        self.template_file, self.data_dir = Path(template_file), Path(data_dir)
        self.initial = initial_data
        self.name = None

    def job(self, trigger):
        job = yaml.safe_load(self.template_file.read_text())
        job["metadata"]["name"] = f"train-{trigger}"
        job["spec"]["template"]["spec"]["containers"][0]["args"] = training_arguments(trigger, self.data_dir, self.initial)
        return job

    def start(self, trigger):
        job = self.job(trigger)
        self.name = job["metadata"]["name"]
        try:
            self.batch.create_namespaced_job(self.namespace, job)
        except self.api_error as error:
            if error.status != 409:
                raise

    def result(self):
        try:
            status = self.batch.read_namespaced_job(self.name, self.namespace).status
        except self.api_error as error:
            if error.status == 404:
                return False
            raise
        finished = {c.type for c in status.conditions or [] if c.status == "True"}
        return True if "Complete" in finished else False if "Failed" in finished else None
