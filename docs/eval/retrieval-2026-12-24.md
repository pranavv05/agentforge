# Retrieval ablation

Deterministic retrieval ablation. For each feature commit mined from git history, every arm ranks the repository files given the commit subject as the query. Recall is scored against the source files that commit changed. No model is involved in any arm, so the figures are exactly reproducible and cost nothing.

Reproduced on 24 Dec 2026 with `npm run eval -- execa requests --commits 15` against `execa` `6f856d5` and `requests` `76dfda3d`. No model key, $0.

**Leakage control.** Retrieval runs against the commit's parent, in a detached worktree, so the files the feature added do not exist yet. The query is the commit subject only; the diff is never shown to any arm.

**Scoring.** Recall is scored only against files that existed in the parent commit and were modified by the feature — not against files the feature created, which cannot be retrieved from a tree where they do not exist. Commits that only added files are excluded entirely. Scoring against created files was the first version of this harness and it drove every arm below 0.05, measuring nothing.

## execa

- feature commits evaluated: 15
- source files touched per commit: 3.5 ± 1.9 (n=15)
- of those, pre-existing and therefore scorable: 2.7 ± 1.3 (n=15)

| arm | recall@1 | recall@5 | recall@10 | recall@20 | precision@10 | MRR |
|---|---|---|---|---|---|---|
| `grep` | 0.000 ± 0.000 | 0.000 ± 0.000 | 0.022 ± 0.086 | 0.156 ± 0.299 | 0.007 | 0.025 |
| `repomap` | 0.000 ± 0.000 | 0.033 ± 0.129 | 0.117 ± 0.208 | 0.278 ± 0.378 | 0.040 | 0.064 |
| `fts` | 0.022 ± 0.086 | 0.206 ± 0.304 | 0.344 ± 0.290 | 0.556 ± 0.370 | 0.080 | 0.219 |
| `fts_repomap` | 0.033 ± 0.129 | 0.172 ± 0.281 | 0.233 ± 0.286 | 0.478 ± 0.261 | 0.067 | 0.203 |

Cells are mean ± sample standard deviation across the evaluated commits.

## requests

- feature commits evaluated: 15
- source files touched per commit: 2.7 ± 1.8 (n=15)
- of those, pre-existing and therefore scorable: 2.7 ± 1.8 (n=15)

| arm | recall@1 | recall@5 | recall@10 | recall@20 | precision@10 | MRR |
|---|---|---|---|---|---|---|
| `grep` | 0.056 ± 0.150 | 0.328 ± 0.316 | 0.556 ± 0.402 | 0.674 ± 0.361 | 0.153 | 0.337 |
| `repomap` | 0.122 ± 0.213 | 0.376 ± 0.347 | 0.565 ± 0.331 | 0.639 ± 0.243 | 0.153 | 0.435 |
| `fts` | 0.191 ± 0.236 | 0.407 ± 0.336 | 0.474 ± 0.396 | 0.474 ± 0.396 | 0.230 | 0.578 |
| `fts_repomap` | 0.178 ± 0.231 | 0.406 ± 0.329 | 0.598 ± 0.373 | 0.746 ± 0.233 | 0.167 | 0.545 |

Cells are mean ± sample standard deviation across the evaluated commits.
