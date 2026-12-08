# ATLAS-01 offline benchmark summary

- generated: 2026-12-08T03:08:39.877Z
- baseline sha: f2044825435e24ffedebfaca19ba0d1bf94adce7
- node: v26.13.1; sqlite: 3.54.1; sqlite-vec: v0.1.9
- embedding: deterministic/hash-token-v1 (synthetic; NOT a real model quality claim)
- external embedding requests: 0; texts: 0
- rerank: not configured; generation calls: 0

| engine | layout | mode | R@5 | R@10 | nDCG@5 | nDCG@10 | P50 ms | P95 ms |
|---|---|---|---|---|---|---|---|---|
| fts5 | shared | hybrid | 0.923 | 1.000 | 0.832 | 0.860 | 0.69 | 1.31 |
| fts5 | shared | lexical | 1.000 | 1.000 | 0.930 | 0.930 | 0.34 | 0.53 |
| fts5 | shared | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.37 | 1.23 |
| fts5 | per-collection | hybrid | 0.923 | 1.000 | 0.832 | 0.860 | 0.97 | 2.71 |
| fts5 | per-collection | lexical | 1.000 | 1.000 | 0.930 | 0.930 | 0.36 | 0.48 |
| fts5 | per-collection | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.51 | 2.91 |
| orama | shared | hybrid | 0.923 | 0.923 | 0.832 | 0.832 | 0.58 | 2.32 |
| orama | shared | lexical | 0.923 | 1.000 | 0.891 | 0.913 | 0.21 | 0.30 |
| orama | shared | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.46 | 0.98 |
| orama | per-collection | hybrid | 0.923 | 0.923 | 0.832 | 0.832 | 0.71 | 6.96 |
| orama | per-collection | lexical | 0.923 | 1.000 | 0.891 | 0.913 | 0.21 | 0.60 |
| orama | per-collection | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.88 | 1.85 |

| engine | layout | build ms | db bytes | wal bytes | orama snapshot bytes |
|---|---|---|---|---|---|
| fts5 | shared | 16.6 | 3428352 | 0 | 0 |
| fts5 | per-collection | 18.9 | 3485696 | 0 | 0 |
| orama | shared | 11.2 | 3428352 | 0 | 136370 |
| orama | per-collection | 14.8 | 3485696 | 0 | 136370 |

| engine | layout | filter timing | P50 ms | P95 ms |
|---|---|---|---|---|
| fts5 | shared | prefilter | 0.74 | 2.72 |
| fts5 | shared | postfilter | 1.24 | 3.16 |
| fts5 | per-collection | prefilter | 0.81 | 1.77 |
| fts5 | per-collection | postfilter | 1.08 | 3.42 |
| orama | shared | prefilter | 0.53 | 5.38 |
| orama | shared | postfilter | 1.00 | 1.16 |
| orama | per-collection | prefilter | 0.78 | 2.14 |
| orama | per-collection | postfilter | 0.83 | 6.59 |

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
