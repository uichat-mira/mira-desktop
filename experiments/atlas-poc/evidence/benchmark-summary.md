# ATLAS-01 offline benchmark summary

- generated: 2026-12-08T06:54:42.399Z
- baseline sha: b6b3f70d976d1829da44dd9b24455c6690001daa
- node: v26.13.1; sqlite: 3.54.1; sqlite-vec: v0.1.9
- embedding: deterministic/hash-token-v1 (synthetic; NOT a real model quality claim)
- external embedding requests during benchmark: 0; texts: 0
- rerank: not configured; generation calls: 0

| engine | layout | mode | R@5 | R@10 | nDCG@5 | nDCG@10 | P50 ms | P95 ms |
|---|---|---|---|---|---|---|---|---|
| fts5 | shared | hybrid | 0.923 | 1.000 | 0.832 | 0.860 | 0.67 | 1.46 |
| fts5 | shared | lexical | 1.000 | 1.000 | 0.930 | 0.930 | 0.34 | 0.48 |
| fts5 | shared | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.38 | 1.42 |
| fts5 | per-collection | hybrid | 0.923 | 1.000 | 0.832 | 0.860 | 0.64 | 3.10 |
| fts5 | per-collection | lexical | 1.000 | 1.000 | 0.930 | 0.930 | 0.35 | 0.53 |
| fts5 | per-collection | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.67 | 2.88 |
| orama | shared | hybrid | 0.923 | 0.923 | 0.832 | 0.832 | 0.57 | 2.22 |
| orama | shared | lexical | 0.923 | 1.000 | 0.891 | 0.913 | 0.19 | 0.36 |
| orama | shared | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.61 | 2.34 |
| orama | per-collection | hybrid | 0.923 | 0.923 | 0.832 | 0.832 | 0.59 | 1.66 |
| orama | per-collection | lexical | 0.923 | 1.000 | 0.891 | 0.913 | 0.20 | 0.36 |
| orama | per-collection | vector | 0.808 | 0.885 | 0.718 | 0.741 | 0.56 | 0.98 |

| engine | layout | build ms | db bytes | wal bytes | orama snapshot bytes |
|---|---|---|---|---|---|
| fts5 | shared | 18.6 | 3428352 | 0 | 0 |
| fts5 | per-collection | 12.3 | 3485696 | 0 | 0 |
| orama | shared | 12.9 | 3428352 | 0 | 136370 |
| orama | per-collection | 18.4 | 3485696 | 0 | 136370 |

| engine | layout | filter timing | P50 ms | P95 ms |
|---|---|---|---|---|
| fts5 | shared | prefilter | 0.78 | 3.22 |
| fts5 | shared | postfilter | 1.09 | 1.56 |
| fts5 | per-collection | prefilter | 1.33 | 7.00 |
| fts5 | per-collection | postfilter | 0.80 | 3.34 |
| orama | shared | prefilter | 0.60 | 3.54 |
| orama | shared | postfilter | 1.60 | 5.41 |
| orama | per-collection | prefilter | 1.04 | 2.49 |
| orama | per-collection | postfilter | 1.23 | 10.89 |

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
