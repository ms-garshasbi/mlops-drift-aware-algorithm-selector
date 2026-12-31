## MLOps Framework for Service Placement Algorithm Selection

<p align="center">
  <img src="docs/demo.gif" alt="Recorded run of the framework" width="680">
</p>

<p align="center">
  <em>Recorded run: a drift is detected, and a better model is trained and deployed (<a href="https://ms-garshasbi.github.io/mlops-drift-aware-algorithm-selector/">interactive demo</a>).</em>
</p>

This project implements a learning-based algorithm selector for edge–cloud service placement as a complete MLOps system. For each scenario, a Machine Learning (ML) model selects the algorithm with the best expected trade-off between solution quality and runtime. The system detects drift, retrains the model automatically, and deploys a new model only if it outperforms the current one. On unseen simulated scenarios, the initial selector achieved an average regret (additional cost compared with the best algorithm for each scenario) of 0.007, compared with 0.044 for the best individual algorithm.

The main idea is based on our paper "A Learning-based Algorithm Selection Framework for Edge-Cloud Service Placement" (IEEE CloudCom 2026, doi: [10.1109/CloudCom71355.2026.00019](https://doi.org/10.1109/CloudCom71355.2026.00019)). In contrast to the paper, where the selector is trained once and evaluated in experiments, this project runs it as a continuous system with drift-triggered retraining, and uses a slightly different pool of six algorithms.

## Framework

The framework consists of four parts, as shown in the diagram above. All of them run as containers on a local Kubernetes cluster.

**Edge–cloud continuum.** A simulator generates scenarios with different users, services, computing nodes and network conditions, which can change gradually over time.

**Algorithm selection.** For every scenario, the selector receives system features, service features and Service Level Agreement (SLA) requirements. It then selects one algorithm from a pool of heuristics, metaheuristics and ML models, which is executed. The selector is provided as a REST API.

**Model adaptation.** The drift monitor compares recent scenarios with the reference data of the current model, using a Kolmogorov–Smirnov test. When a drift is detected, all algorithms are executed on recent scenarios to label them, and a Kubernetes job trains a new model. It is deployed only if it performs significantly better than the current one on unseen scenarios. MLflow tracks all training runs and model versions.

**Monitoring.** Prometheus collects measurements from all services, and the dashboard shows the framework in real time. The scenarios can also be changed there.

![Dashboard of the framework](docs/dashboard.jpg)

## Getting Started

**Requirements:** Docker Desktop with about 8 GB of memory, [kind](https://kind.sigs.k8s.io/), kubectl, Node.js 18 and [uv](https://docs.astral.sh/uv/).

**1. Download this project and the simulator** next to each other:

```bash
git clone https://github.com/ms-garshasbi/mlops-drift-aware-algorithm-selector.git
cd mlops-drift-aware-algorithm-selector
git clone https://github.com/ms-garshasbi/service-placement-simulator.git ../service-placement-simulator
git -C ../service-placement-simulator checkout 153010df99e076eae88d6bdc481e1087668df095
```

**2. Create the cluster, build the images and deploy the system.** The first model is trained automatically:

```bash
bin/ecsp-cluster create
bin/ecsp-build
bin/ecsp-kubectl apply -k k8s
```

**3. Check that all services are running**, then open the dashboard at http://localhost:3000:

```bash
bin/ecsp-kubectl -n ecsp get pods
```

**4. Introduce a drift**, for example a gradual change to a higher CPU demand:

```bash
curl -X POST localhost:8010/profile -d '{"profile": "cpu-heavy"}'
```

The adaptation can be followed on the dashboard. MLflow is available at http://localhost:5050, the documentation of the API at http://localhost:8000/docs, and Prometheus at http://localhost:9090.

**5. Run the tests, or remove the cluster** with all its data:

```bash
bin/ecsp-test
bin/ecsp-cluster delete
```

The `bin/ecsp-*` commands only access the cluster of this project and do not affect other Kubernetes clusters.

### Demo without the system

The folder `docs` contains an interactive recording of the dashboard. It does not require the cluster:

```bash
python3 -m http.server 8080 --directory docs
```

Then open http://localhost:8080.
