"""
Data and statistics on the bench: fits, tests and distributions, every number two ways.

    from provebench.data import Data
    d = Data(bench, "yield", "Process yield")
    d.regression({"temperature": t, "pressure": p}, y, y_name="yield", claim={"temperature": 0.42})
    d.compare({"A": a, "B": b, "C": c}, y_name="strength (MPa)")
    d.histogram(values, name="roughness (µm)")
    d.build()

  regression     normal equations (XᵀX)⁻¹Xᵀy        · QR decomposition (NumPy lstsq)
  R², std. errors  from the residuals by hand       · statsmodels-free: SciPy linregress (one predictor)
  t-test (2)     Welch's t and its p by hand (SciPy t distribution) · scipy.stats.ttest_ind(equal_var=False)
  ANOVA (3+)     F from the sums of squares by hand · scipy.stats.f_oneway
  mean, sd       NumPy                               · Welford's one-pass recurrence
"""

from __future__ import annotations

import math

import numpy as np


class Data:
    def __init__(self, bench, id: str, title: str, description: str = ""):
        self.bench, self.id, self.title, self.description = bench, id, title, description
        self.views: list[dict] = []

    def regression(self, X: dict, y, *, y_name: str = "y", claim: dict | None = None, claim_r2: float | None = None) -> dict:
        b, pid = self.bench, self.id
        names = list(X)
        Xm = np.column_stack([np.ones(len(y))] + [np.asarray(X[n], float) for n in names])
        y = np.asarray(y, float)
        beta_ne = np.linalg.solve(Xm.T @ Xm, Xm.T @ y)
        beta_qr = np.linalg.lstsq(Xm, y, rcond=None)[0]
        res = y - Xm @ beta_ne
        n, p = Xm.shape
        s2 = float(res @ res) / (n - p)
        se = np.sqrt(np.diag(s2 * np.linalg.inv(Xm.T @ Xm)))
        k = len(self.views)
        coefs = []
        for j, nm in enumerate(["intercept"] + names):
            cid = f"{pid}_b{k}_{j}"
            v = b.twice(cid, f"{self.title}: coefficient of {nm}", beta_ne[j], beta_qr[j], method_a="normal equations",
                        method_b="QR decomposition (least squares)", unit="", claim=(claim or {}).get(nm), rel=1e-8, abs_tol=1e-10)
            coefs.append({"name": nm, "value": v, "se": float(se[j]), "check": cid})
        ss_res = float(res @ res)
        ss_tot = float(((y - y.mean()) ** 2).sum())
        r2_a = 1 - ss_res / ss_tot
        r2_b = float(np.corrcoef(Xm @ beta_qr, y)[0, 1] ** 2)
        b.twice(f"{pid}_r2_{k}", f"{self.title}: R²", r2_a, r2_b, method_a="1 − SS_res / SS_tot",
                method_b="squared correlation of fit and data", unit="", claim=claim_r2, rel=1e-9)
        if len(names) == 1:
            from scipy.stats import linregress

            lr = linregress(X[names[0]], y)
            b.twice(f"{pid}_se_{k}", f"{self.title}: standard error of the slope", float(se[1]), float(lr.stderr),
                    method_a="√(s² (XᵀX)⁻¹) by hand", method_b="scipy.stats.linregress", unit="", rel=1e-8)
        view = {"type": "regression", "names": names, "y_name": y_name, "x": {nm: np.asarray(X[nm], float).round(6).tolist() for nm in names},
                "y": y.round(6).tolist(), "coefs": coefs, "r2": r2_a, "r2_check": f"{pid}_r2_{k}", "n": n,
                "residuals": res.round(6).tolist()}
        self.views.append(view)
        return view

    def compare(self, groups: dict, *, y_name: str = "value", claim_p: float | None = None, alpha: float = 0.05) -> dict:
        from scipy import stats

        b, pid = self.bench, self.id
        names = list(groups)
        data = [np.asarray(groups[g], float) for g in names]
        k = len(self.views)
        if len(data) == 2:
            a, c = data
            va, vc = a.var(ddof=1) / len(a), c.var(ddof=1) / len(c)
            t = (a.mean() - c.mean()) / math.sqrt(va + vc)
            dof = (va + vc) ** 2 / (va ** 2 / (len(a) - 1) + vc ** 2 / (len(c) - 1))
            p_a = float(2 * stats.t.sf(abs(t), dof))
            ref = stats.ttest_ind(a, c, equal_var=False)
            p_b = float(ref.pvalue)
            test, stat = "Welch t-test", float(t)
            b.twice(f"{pid}_stat_{k}", f"{self.title}: Welch t", float(t), float(ref.statistic), method_a="by hand",
                    method_b="scipy.stats.ttest_ind", unit="", rel=1e-9)
        else:
            grand = np.concatenate(data).mean()
            ssb = sum(len(d) * (d.mean() - grand) ** 2 for d in data)
            ssw = sum(((d - d.mean()) ** 2).sum() for d in data)
            df1, df2 = len(data) - 1, sum(len(d) for d in data) - len(data)
            F = (ssb / df1) / (ssw / df2)
            p_a = float(stats.f.sf(F, df1, df2))
            ref = stats.f_oneway(*data)
            p_b = float(ref.pvalue)
            test, stat = "one-way ANOVA", float(F)
            b.twice(f"{pid}_stat_{k}", f"{self.title}: F statistic", float(F), float(ref.statistic),
                    method_a="sums of squares by hand", method_b="scipy.stats.f_oneway", unit="", rel=1e-9)
        pv = b.twice(f"{pid}_p_{k}", f"{self.title}: p-value ({test})", p_a, p_b, method_a="by hand", method_b="SciPy",
                     unit="", claim=claim_p, rel=1e-7, abs_tol=1e-15)
        summ = []
        all_ok = True
        for g, d in zip(names, data):
            m_w, s_w = _welford(d)
            ok = abs(m_w - d.mean()) < 1e-9 * max(1, abs(m_w)) and abs(s_w - d.std(ddof=1)) < 1e-9 * max(1, s_w)
            summ.append({"name": g, "n": len(d), "mean": float(d.mean()), "sd": float(d.std(ddof=1)), "values": d.round(6).tolist(),
                         "ci": float(stats.t.ppf(0.975, len(d) - 1) * d.std(ddof=1) / math.sqrt(len(d)))})
            all_ok = all_ok and ok
        b.note_check(f"{pid}_means_{k}", f"{self.title}: group means and deviations", all_ok,
                     "NumPy, and Welford's one-pass recurrence", ", ".join(f"{s['name']} {s['mean']:.4g} ± {s['sd']:.3g}" for s in summ))
        view = {"type": "compare", "test": test, "stat": stat, "p": pv, "p_check": f"{pid}_p_{k}", "alpha": alpha,
                "significant": pv < alpha, "groups": summ, "y_name": y_name}
        self.views.append(view)
        return view

    def histogram(self, values, *, name: str = "value", bins: int = 24) -> dict:
        b, pid = self.bench, self.id
        v = np.asarray(values, float)
        k = len(self.views)
        m_w, s_w = _welford(v)
        mean = b.twice(f"{pid}_mean_{k}", f"{self.title}: mean of {name}", float(v.mean()), m_w, method_a="NumPy",
                       method_b="Welford's recurrence", unit="", rel=1e-10)
        sd = b.twice(f"{pid}_sd_{k}", f"{self.title}: standard deviation of {name}", float(v.std(ddof=1)), s_w,
                     method_a="NumPy", method_b="Welford's recurrence", unit="", rel=1e-9)
        counts, edges = np.histogram(v, bins=bins)
        view = {"type": "histogram", "name": name, "counts": counts.tolist(), "edges": edges.round(6).tolist(), "mean": mean,
                "sd": sd, "n": len(v), "checks": [f"{pid}_mean_{k}", f"{pid}_sd_{k}"]}
        self.views.append(view)
        return view

    def build(self) -> None:
        self.bench.extras.setdefault("data", {"items": []})["items"].append(
            {"id": self.id, "title": self.title, "description": self.description, "views": self.views})
        self.bench.step(f"Ready: {self.title}", force=True)  # live: each result shows as it comes
        rows = []
        for v in self.views:
            if v["type"] == "regression":
                rows += [f"{v['y_name']},{','.join(v['names'])}"] + [
                    ",".join([str(v["y"][i])] + [str(v["x"][n][i]) for n in v["names"]]) for i in range(v["n"])]
        if rows:
            text = "\n".join(rows) + "\n"
            self.bench.write_file(f"{self.title} (data CSV)", f"{self.id}.csv", lambda p: open(p, "w").write(text))


def _welford(x) -> tuple[float, float]:
    n, mean, m2 = 0, 0.0, 0.0
    for v in x:
        n += 1
        d = float(v) - mean
        mean += d / n
        m2 += d * (float(v) - mean)
    return mean, math.sqrt(m2 / (n - 1)) if n > 1 else 0.0
