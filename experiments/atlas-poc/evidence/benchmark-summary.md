# ATLAS-01 offline benchmark summary

- generated: 2026-12-07T10:31:22.917Z
- baseline sha: 28675549e7da10f390269e888b690a6f5f4f56cc
- node: v24.22.3; sqlite: 3.54.1; sqlite-vec: v0.1.9
- embedding: deterministic hashing vectors (synthetic; not a real model quality claim)
- rerank: not configured; generation calls: 0

| engine | layout | mode | R@5 | R@10 | nDCG@5 | nDCG@10 | P50 ms | P95 ms |
|---|---|---|---|---|---|---|---|---|
| fts5 | shared | hybrid | 0.923 | 1.000 | 0.832 | 0.860 | 1.04 | 2.40 |
| fts5 | shared | lexical | 1.000 | 1.000 | 0.930 | 0.930 | 0.44 | 1.00 |
| fts5 | shared | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.68 | 1.56 |
| fts5 | per-collection | hybrid | 0.923 | 1.000 | 0.832 | 0.860 | 0.94 | 2.86 |
| fts5 | per-collection | lexical | 1.000 | 1.000 | 0.930 | 0.930 | 0.43 | 0.62 |
| fts5 | per-collection | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.69 | 1.64 |
| orama | shared | hybrid | 0.923 | 0.923 | 0.832 | 0.832 | 0.88 | 1.65 |
| orama | shared | lexical | 0.923 | 1.000 | 0.891 | 0.913 | 0.26 | 1.14 |
| orama | shared | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.70 | 1.55 |
| orama | per-collection | hybrid | 0.923 | 0.923 | 0.832 | 0.832 | 0.94 | 2.41 |
| orama | per-collection | lexical | 0.923 | 1.000 | 0.891 | 0.913 | 0.23 | 0.98 |
| orama | per-collection | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.61 | 1.58 |

| engine | layout | build ms | db bytes | wal bytes | orama snapshot bytes |
|---|---|---|---|---|---|
| fts5 | shared | 19.5 | 3428352 | 0 | 0 |
| fts5 | per-collection | 16.3 | 3485696 | 0 | 0 |
| orama | shared | 11.5 | 3428352 | 0 | 136318 |
| orama | per-collection | 13.9 | 3485696 | 0 | 136318 |

| engine | layout | filter timing | P50 ms | P95 ms |
|---|---|---|---|---|
| fts5 | shared | prefilter | 1.00 | 1.86 |
| fts5 | shared | postfilter | 1.88 | 2.07 |
| fts5 | per-collection | prefilter | 1.01 | 2.04 |
| fts5 | per-collection | postfilter | 1.06 | 5.64 |
| orama | shared | prefilter | 0.89 | 1.61 |
| orama | shared | postfilter | 1.66 | 4.81 |
| orama | per-collection | prefilter | 0.92 | 1.75 |
| orama | per-collection | postfilter | 0.91 | 1.63 |

Per-language hybrid results:
- fts5/shared/zh: R@5=1.000 R@10=1.000 nDCG@5=1.000 nDCG@10=1.000
- fts5/shared/en: R@5=0.750 R@10=1.000 nDCG@5=0.533 nDCG@10=0.622
- fts5/shared/mixed: R@5=1.000 R@10=1.000 nDCG@5=0.938 nDCG@10=0.938
- fts5/per-collection/zh: R@5=1.000 R@10=1.000 nDCG@5=1.000 nDCG@10=1.000
- fts5/per-collection/en: R@5=0.750 R@10=1.000 nDCG@5=0.533 nDCG@10=0.622
- fts5/per-collection/mixed: R@5=1.000 R@10=1.000 nDCG@5=0.938 nDCG@10=0.938
- orama/shared/zh: R@5=1.000 R@10=1.000 nDCG@5=1.000 nDCG@10=1.000
- orama/shared/en: R@5=0.750 R@10=0.750 nDCG@5=0.533 nDCG@10=0.533
- orama/shared/mixed: R@5=1.000 R@10=1.000 nDCG@5=0.938 nDCG@10=0.938
- orama/per-collection/zh: R@5=1.000 R@10=1.000 nDCG@5=1.000 nDCG@10=1.000
- orama/per-collection/en: R@5=0.750 R@10=0.750 nDCG@5=0.533 nDCG@10=0.533
- orama/per-collection/mixed: R@5=1.000 R@10=1.000 nDCG@5=0.938 nDCG@10=0.938
