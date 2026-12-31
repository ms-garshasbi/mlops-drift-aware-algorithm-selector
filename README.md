# MLOps Framework for Service Placement Algorithm Selection

<p align="center">
  <img src="docs/demo.gif" alt="Recorded run of the framework" width="680">
</p>

*A recorded run: a drift is detected, all algorithms are executed on recent scenarios, and a new model is trained. It outperforms the current model on unseen scenarios and is therefore deployed. An [interactive version](https://ms-garshasbi.github.io/mlops-drift-aware-algorithm-selector/) is available online.*

Service placement determines where the components of a service are executed in an edge–cloud environment. Many placement algorithms have been proposed, but no single algorithm performs best in all scenarios. The most suitable one depends on the scale of the system, the available resources, the network, the service demand and the Service Level Agreement (SLA) preferences.

This project implements a learning-based algorithm selector as a complete MLOps system. A Machine Learning (ML) model selects the placement algorithm that is expected to provide the best trade-off between solution quality and runtime for each scenario. Since the operating conditions change over time, the system monitors its input data, detects drift, retrains the model automatically, and deploys a new model only if it outperforms the current one. On unseen simulated scenarios, the initial selector reduced the average regret, i.e. the additional cost compared with the best algorithm for each scenario, from 0.044 for the best individual algorithm to 0.007.

The main idea is based on the paper "A Learning-based Algorithm Selection Framework for Edge-Cloud Service Placement" by M. Garshasbi Herabad, J. Taheri, C. Curescu and B. S. Ahmed (IEEE CloudCom 2026, pp. 84–91, doi: [10.1109/CloudCom71355.2026.00019](https://doi.org/10.1109/CloudCom71355.2026.00019)). However, there are three main differences. First, the selector in the paper is trained once on a fixed dataset, whereas here it is retrained automatically when a drift is detected. Second, the paper evaluates the selection method in experiments, while this project runs it as a continuous system with model serving, versioning, validation and monitoring. Third, the paper uses a pool of nine placement algorithms, whereas the pool here contains six, including LRC, which is not part of the paper, and TCA is used only as a backup.

## Framework

The diagram at the top of this page shows the workflow of the framework, which consists of four parts.

**Edge–cloud continuum.** A simulator generates scenarios with different users, services, computing nodes and network conditions. The conditions can change gradually over time, which creates an incremental drift.

**Algorithm selection.** For every scenario, the selector receives three groups of features: system features (computing nodes and network), service features (users, service components and their demand), and SLA requirements (the importance of solution quality relative to runtime). It then selects one algorithm from a pool of heuristics, metaheuristics and ML models. The algorithm is executed, and the scenario is saved with its result. If no feasible placement is found, the backup algorithm is used. The selector is provided as a REST API and loads a new model without a restart.

**Model adaptation.** The drift monitor compares the features of recent scenarios with the reference data of the current model, using a two-sample Kolmogorov–Smirnov test. When a drift is detected, all algorithms are executed on the most recent scenarios to determine the best one for each of them. A Kubernetes job then trains a new model on these labelled scenarios.

The new model is compared with the current one on unseen scenarios. It is deployed only if its improvement is statistically supported; otherwise, the current model remains in use. MLflow records every training run with its parameters, metrics and data, and stores all model versions, so that each decision can be traced and an earlier model can be restored.

**Monitoring.** Prometheus collects measurements from all services, such as the drift level, the number of requests and the model performance. The dashboard below shows the framework in real time and is also used to change the scenarios.

![Dashboard of the framework](docs/dashboard.jpg)

*The dashboard, with the scenario settings, the live plots and the framework.*

All parts run as separate containers on a local Kubernetes cluster. Automatic tests and image builds are defined with GitHub Actions.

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
