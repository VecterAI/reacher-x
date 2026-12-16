# Cross-Platform Profile Discovery Benchmark (main)

- Run ID: `run-main`
- Dataset SHA-256: `60a254f63cf18c875a39fc486d283811ac0423cdf86439b10f26ac30f82aa3fe`
- Generated: `2026-12-16T17:41:13.222Z`
- Counts: 65 People + 20 Companies

## Track 1: People (65 entities)

```
People Track · Cross-Platform Target Recall (65 entities)

  Contender     Target recall         Recall  Hits    Units run  95% CI         Wrong           Depth   p50     Unit cost
  ────────────  ────────────────────  ──────  ──────  ─────────  ─────────────  ──────────────  ──────  ──────  ───────────────────────────
  happenstance  ████████████████░░░░   80.7%  96/119  65/65      72.7% - 86.8%  11.9% (13/109)  73.3%   88.4s   0.67 cr/hit
  sixtyfour     ████████████████░░░░   79.8%  95/119  65/65      71.7% - 86.1%  13.6% (15/110)  99.6%   152.8s  $0.2053/hit
  parallel      ████████████████░░░░   79.0%  94/119  65/65      70.8% - 85.3%  9.6% (10/104)   99.6%   202.4s  $0.0173/hit
  exa           ███████████████░░░░░   75.6%  90/119  65/65      67.2% - 82.5%  15.1% (16/106)  100.0%  4.7s    $0.0087/hit
  firecrawl     ████████████░░░░░░░░   58.8%  70/119  65/65      49.8% - 67.3%  5.4% (4/74)     100.0%  62.0s   1275 cr (partial, unpriced)
  context       █████████░░░░░░░░░░░   46.2%  55/119  65/65      37.5% - 55.2%  22.5% (16/71)   96.5%   5.8s    $0.0313/hit
  treg          ████████░░░░░░░░░░░░   39.5%  47/119  65/65      31.2% - 48.5%  31.9% (22/69)   69.5%   5.2s    $0.0186/hit
  monid         ███░░░░░░░░░░░░░░░░░   14.3%  17/119  65/65       9.1% - 21.7%  60.5% (26/43)   19.2%   115.1s  $0.0257/hit
```

### People: Category Rollup

| Category | Recall | Hits | Wrong-Entity Rate | Mean Depth |
| :--- | :--- | :--- | :--- | :--- |
| Purpose-Built Entity APIs | 68.9% (██████████████░░░░░░) | 246/357 | 15.2% | 88.7% |
| AI Web Search / Research APIs | 71.1% (██████████████░░░░░░) | 254/357 | 10.6% | 99.8% |
| Tool Routers / Wrappers | 26.9% (█████░░░░░░░░░░░░░░░) | 64/238 | 42.9% | 55.0% |

### People: Recall by Single-Seed Type

| Contender | x | linkedin | github | web | email |
| :--- | :--- | :--- | :--- | :--- | :--- |
| happenstance | 92.3% (24/26) | 84.0% (21/25) | 92.3% (24/26) | 86.4% (19/22) | 40.0% (8/20) |
| sixtyfour | 88.5% (23/26) | 84.0% (21/25) | 92.3% (24/26) | 81.8% (18/22) | 45.0% (9/20) |
| context | 61.5% (16/26) | 32.0% (8/25) | 69.2% (18/26) | 54.5% (12/22) | 5.0% (1/20) |
| exa | 92.3% (24/26) | 60.0% (15/25) | 88.5% (23/26) | 81.8% (18/22) | 50.0% (10/20) |
| firecrawl | 50.0% (13/26) | 80.0% (20/25) | 84.6% (22/26) | 68.2% (15/22) | 0.0% (0/20) |
| parallel | 84.6% (22/26) | 84.0% (21/25) | 88.5% (23/26) | 86.4% (19/22) | 45.0% (9/20) |
| treg | 57.7% (15/26) | 12.0% (3/25) | 88.5% (23/26) | 0.0% (0/22) | 30.0% (6/20) |
| monid | 30.8% (8/26) | 20.0% (5/25) | 0.0% (0/26) | 0.0% (0/22) | 20.0% (4/20) |

### People: Recall by Difficulty Tier

| Contender | easy | medium | hard |
| :--- | :--- | :--- | :--- |
| happenstance | 87.5% (42/48) | 73.7% (28/38) | 78.8% (26/33) |
| sixtyfour | 87.5% (42/48) | 73.7% (28/38) | 75.8% (25/33) |
| context | 66.7% (32/48) | 26.3% (10/38) | 39.4% (13/33) |
| exa | 91.7% (44/48) | 57.9% (22/38) | 72.7% (24/33) |
| firecrawl | 52.1% (25/48) | 60.5% (23/38) | 66.7% (22/33) |
| parallel | 85.4% (41/48) | 76.3% (29/38) | 72.7% (24/33) |
| treg | 35.4% (17/48) | 31.6% (12/38) | 54.5% (18/33) |
| monid | 14.6% (7/48) | 15.8% (6/38) | 12.1% (4/33) |

### People: Recall by Target Platform

| Contender | linkedin | x | github | website | blog | youtube | instagram | threads | bluesky |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| happenstance | 83.3% (35/42) | 83.3% (35/42) | 72.7% (8/11) | 73.9% (17/23) | n/a | 100.0% (1/1) | n/a | n/a | n/a |
| sixtyfour | 78.6% (33/42) | 85.7% (36/42) | 72.7% (8/11) | 73.9% (17/23) | n/a | 100.0% (1/1) | n/a | n/a | n/a |
| context | 50.0% (21/42) | 33.3% (14/42) | 36.4% (4/11) | 65.2% (15/23) | n/a | 100.0% (1/1) | n/a | n/a | n/a |
| exa | 81.0% (34/42) | 64.3% (27/42) | 72.7% (8/11) | 87.0% (20/23) | n/a | 100.0% (1/1) | n/a | n/a | n/a |
| firecrawl | 64.3% (27/42) | 69.0% (29/42) | 27.3% (3/11) | 47.8% (11/23) | n/a | 0.0% (0/1) | n/a | n/a | n/a |
| parallel | 81.0% (34/42) | 83.3% (35/42) | 72.7% (8/11) | 69.6% (16/23) | n/a | 100.0% (1/1) | n/a | n/a | n/a |
| treg | 59.5% (25/42) | 19.0% (8/42) | 63.6% (7/11) | 30.4% (7/23) | n/a | 0.0% (0/1) | n/a | n/a | n/a |
| monid | 16.7% (7/42) | 7.1% (3/42) | 36.4% (4/11) | 13.0% (3/23) | n/a | 0.0% (0/1) | n/a | n/a | n/a |

### People: Negatives, Errors, and Latency

| Contender | Category | Exact All-Found | Absent-Platform Fabrications | Unverified Extras | Errors / Timeouts / Ambiguous | Latency p50 / p95 | Total USD | Total Credits |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| happenstance | Purpose-Built Entity APIs | 75.0% (48/64) | 16.7% (1/6) | 166 | 0 / 0 / 0 | 88.4s / 127.0s | n/a | 64 |
| sixtyfour | Purpose-Built Entity APIs | 71.9% (46/64) | 0.0% (0/6) | 197 | 0 / 0 / 0 | 152.8s / 239.8s | $19.5000 | n/a |
| context | Purpose-Built Entity APIs | 31.3% (20/64) | 16.7% (1/6) | 82 | 0 / 0 / 0 | 5.8s / 10.8s | $1.7200 | 860 |
| exa | AI Web Search / Research APIs | 62.5% (40/64) | 16.7% (1/6) | 81 | 0 / 0 / 0 | 4.7s / 8.7s | $0.7800 | n/a |
| firecrawl | AI Web Search / Research APIs | 60.9% (39/64) | 16.7% (1/6) | 106 | 15 / 2 / 0 | 62.0s / 115.8s | n/a | 1275 (partial) |
| parallel | AI Web Search / Research APIs | 71.9% (46/64) | 16.7% (1/6) | 140 | 0 / 0 / 0 | 202.4s / 351.4s | $1.6250 | n/a |
| treg | Tool Routers / Wrappers | 26.6% (17/64) | 16.7% (1/6) | 72 | 0 / 1 / 0 | 5.2s / 18.1s | $0.8721 | n/a |
| monid | Tool Routers / Wrappers | 6.3% (4/64) | 66.7% (4/6) | 37 | 0 / 1 / 0 | 115.1s / 414.9s | $0.4375 | n/a |

## Track 2: Companies (20 entities)

```
Company Track · Cross-Platform Target Recall (20 entities)

  Contender     Target recall         Recall  Hits   Units run    95% CI         Wrong          Depth   p50     Unit cost
  ────────────  ────────────────────  ──────  ─────  ───────────  ─────────────  ─────────────  ──────  ──────  ──────────────────────────
  context       ████████████████░░░░   80.5%  33/41  20/20        66.0% - 89.8%  15.4% (6/39)   84.2%   5.8s    $0.0121/hit
  exa           ███████████████░░░░░   73.2%  30/41  20/20        58.1% - 84.3%  25.0% (10/40)  100.0%  3.3s    $0.0080/hit
  sixtyfour     ██████████████░░░░░░   68.3%  28/41  20/20        53.0% - 80.4%  26.3% (10/38)  100.0%  47.8s   $0.2143/hit
  parallel      █████████████░░░░░░░   65.9%  27/41  20/20        50.5% - 78.4%  30.8% (12/39)  100.0%  180.4s  $0.0185/hit
  firecrawl     ███████░░░░░░░░░░░░░   36.6%  15/41  20/20        23.6% - 51.9%  28.6% (6/21)   100.0%  51.7s   124 cr (partial, unpriced)
  treg          ███████░░░░░░░░░░░░░   34.1%  14/41  20/20        21.6% - 49.5%  50.0% (14/28)  75.0%   2.9s    $0.0209/hit
  monid         ██████░░░░░░░░░░░░░░   31.7%  13/41  20/20        19.6% - 47.0%  35.0% (7/20)   18.8%   9.5s    $0.0153/hit
  happenstance  ░░░░░░░░░░░░░░░░░░░░     n/a  0/0    people-only                                                n/a
```

### Companies: Category Rollup

| Category | Recall | Hits | Wrong-Entity Rate | Mean Depth |
| :--- | :--- | :--- | :--- | :--- |
| Purpose-Built Entity APIs | 74.4% (███████████████░░░░░) | 61/82 | 20.8% | 91.7% |
| AI Web Search / Research APIs | 58.5% (████████████░░░░░░░░) | 72/123 | 28.0% | 100.0% |
| Tool Routers / Wrappers | 32.9% (███████░░░░░░░░░░░░░) | 27/82 | 43.8% | 51.3% |

### Companies: Recall by Single-Seed Type

| Contender | x | linkedin |
| :--- | :--- | :--- |
| happenstance | n/a | n/a |
| sixtyfour | 76.2% (16/21) | 60.0% (12/20) |
| context | 76.2% (16/21) | 85.0% (17/20) |
| exa | 76.2% (16/21) | 70.0% (14/20) |
| firecrawl | 42.9% (9/21) | 30.0% (6/20) |
| parallel | 76.2% (16/21) | 55.0% (11/20) |
| treg | 47.6% (10/21) | 20.0% (4/20) |
| monid | 61.9% (13/21) | 0.0% (0/20) |

### Companies: Recall by Difficulty Tier

| Contender | easy | medium | hard |
| :--- | :--- | :--- | :--- |
| happenstance | n/a | n/a | n/a |
| sixtyfour | 68.4% (13/19) | 75.0% (12/16) | 50.0% (3/6) |
| context | 89.5% (17/19) | 68.8% (11/16) | 83.3% (5/6) |
| exa | 84.2% (16/19) | 68.8% (11/16) | 50.0% (3/6) |
| firecrawl | 42.1% (8/19) | 37.5% (6/16) | 16.7% (1/6) |
| parallel | 68.4% (13/19) | 68.8% (11/16) | 50.0% (3/6) |
| treg | 42.1% (8/19) | 18.8% (3/16) | 50.0% (3/6) |
| monid | 31.6% (6/19) | 37.5% (6/16) | 16.7% (1/6) |

### Companies: Recall by Target Platform

| Contender | linkedin | x | github | website | blog | youtube | instagram | threads | bluesky |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| happenstance | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a |
| sixtyfour | 50.0% (5/10) | 60.0% (6/10) | 100.0% (1/1) | 80.0% (16/20) | n/a | n/a | n/a | n/a | n/a |
| context | 50.0% (5/10) | 80.0% (8/10) | 100.0% (1/1) | 95.0% (19/20) | n/a | n/a | n/a | n/a | n/a |
| exa | 50.0% (5/10) | 60.0% (6/10) | 100.0% (1/1) | 90.0% (18/20) | n/a | n/a | n/a | n/a | n/a |
| firecrawl | 20.0% (2/10) | 30.0% (3/10) | 0.0% (0/1) | 50.0% (10/20) | n/a | n/a | n/a | n/a | n/a |
| parallel | 50.0% (5/10) | 60.0% (6/10) | 100.0% (1/1) | 75.0% (15/20) | n/a | n/a | n/a | n/a | n/a |
| treg | 30.0% (3/10) | 0.0% (0/10) | 0.0% (0/1) | 55.0% (11/20) | n/a | n/a | n/a | n/a | n/a |
| monid | 40.0% (4/10) | 0.0% (0/10) | 100.0% (1/1) | 40.0% (8/20) | n/a | n/a | n/a | n/a | n/a |

### Companies: Negatives, Errors, and Latency

| Contender | Category | Exact All-Found | Absent-Platform Fabrications | Unverified Extras | Errors / Timeouts / Ambiguous | Latency p50 / p95 | Total USD | Total Credits |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| happenstance | Purpose-Built Entity APIs | n/a | n/a | n/a | n/a | n/a | n/a | n/a |
| sixtyfour | Purpose-Built Entity APIs | 50.0% (10/20) | n/a | 62 | 0 / 0 / 0 | 47.8s / 69.7s | $6.0000 | n/a |
| context | Purpose-Built Entity APIs | 65.0% (13/20) | n/a | 73 | 0 / 0 / 0 | 5.8s / 18.3s | $0.4000 | 200 |
| exa | AI Web Search / Research APIs | 55.0% (11/20) | n/a | 43 | 0 / 0 / 0 | 3.3s / 4.6s | $0.2400 | n/a |
| firecrawl | AI Web Search / Research APIs | 25.0% (5/20) | n/a | 31 | 9 / 0 / 0 | 51.7s / 82.6s | n/a | 124 (partial) |
| parallel | AI Web Search / Research APIs | 50.0% (10/20) | n/a | 65 | 0 / 0 / 0 | 180.4s / 336.9s | $0.5000 | n/a |
| treg | Tool Routers / Wrappers | 15.0% (3/20) | n/a | 21 | 0 / 0 / 0 | 2.9s / 69.9s | $0.2923 | n/a |
| monid | Tool Routers / Wrappers | 20.0% (4/20) | n/a | 10 | 2 / 0 / 0 | 9.5s / 24.5s | $0.1994 | n/a |

