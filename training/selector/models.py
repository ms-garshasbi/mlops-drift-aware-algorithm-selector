import mlflow.pyfunc
import numpy as np
import pandas as pd
from sklearn.ensemble import ExtraTreesRegressor, RandomForestClassifier
from sklearn.linear_model import RidgeCV
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler


class AlphaRule:

    params = {}

    def fit(self, features, costs):
        alpha = features["alpha"].to_numpy()
        self.alphas = np.unique(alpha)
        self.means = np.array([costs[alpha == a].mean(axis=0) for a in self.alphas])
        return self

    def scores(self, features):
        nearest = np.abs(features["alpha"].to_numpy()[:, None] - self.alphas).argmin(axis=1)
        return self.means[nearest]


class BestAlgorithmClassifier:

    params = {"n_estimators": 200, "min_samples_leaf": 2, "class_weight": "balanced"}

    def fit(self, features, costs):
        self.size = costs.shape[1]
        self.model = RandomForestClassifier(**self.params, random_state=0, n_jobs=-1).fit(features.to_numpy(), costs.argmin(axis=1))
        self.model.n_jobs = 1
        return self

    def scores(self, features):
        out = np.ones((len(features), self.size))
        out[:, self.model.classes_] -= self.model.predict_proba(features.to_numpy())
        return out


class TwoPartCostModel:

    params = {"n_estimators": 50, "min_samples_leaf": 3, "max_features": 0.5}

    def fit(self, features, costs):
        alpha = features["alpha"].to_numpy()
        quality, runtime = alpha == 1, alpha == 0
        if not quality.any() or quality.sum() != runtime.sum():
            raise ValueError("Every scenario needs rows for alpha = 0 and alpha = 1")
        x = self._scenario(features[quality])
        if not np.array_equal(x, self._scenario(features[runtime])):
            raise ValueError("The alpha = 0 and alpha = 1 rows must list the scenarios in the same order")
        y = np.hstack([costs[quality], costs[runtime]])
        self.trees = ExtraTreesRegressor(**self.params, random_state=0, n_jobs=-1).fit(x, y)
        self.trees.n_jobs = 1
        self.linear = make_pipeline(StandardScaler(), RidgeCV(np.logspace(0, 4, 9))).fit(np.log1p(x), y)
        return self

    @staticmethod
    def _scenario(features):
        return features.drop(columns="alpha").to_numpy()

    def scores(self, features):
        x = self._scenario(features)
        quality, runtime = np.hsplit((self.trees.predict(x) + self.linear.predict(np.log1p(x))) / 2, 2)
        alpha = features["alpha"].to_numpy()[:, None]
        return alpha * quality + (1 - alpha) * runtime


CANDIDATES = {"alpha-rule": AlphaRule, "classifier": BestAlgorithmClassifier, "two-part": TwoPartCostModel}


class SelectorModel(mlflow.pyfunc.PythonModel):

    def __init__(self, selector, feature_names, pool):
        self.selector = selector
        self.feature_names = list(feature_names)
        self.pool = list(pool)

    def predict(self, context, model_input, params=None):
        scores = self.selector.scores(model_input[self.feature_names])
        out = pd.DataFrame(scores, columns=[f"score_{a}" for a in self.pool])
        out.insert(0, "algorithm", [self.pool[i] for i in scores.argmin(axis=1)])
        return out
