# Contact enrichment: results

Run `ce-d90dcbacee21`, 1-7 Dec 2026, issue [#171](https://github.com/VecterAI/reacher-x/issues/171). 120 people of the kind ReacherX finds, 30 from each source: LinkedIn B2B, LinkedIn founders / creators / candidates, X with a website, X handle only. 4 of them are anchors whose real contacts we know. Each person went to each provider once, one call at a time, in 3 stages: smoke (10 people), pilot (100), final (120).

Up to the first two distinct contacts returned per lookup are checked by neutral verifiers, never by the provider's own flags. A provider's hit rate leaves out people it cannot take at all (for example Apollo and Renidly cannot take people known only by an X handle, so those are N/A for them).

## Verdict

**No single provider gets past 30%. The win is a waterfall, not 1 vendor.**

1. **Email:** Renidly → Context.dev → Sixtyfour finds a verified email for 36% of people at $0.11 cash per hit. Renidly is already ReacherX's supplier, so it goes first.
2. **Phone:** Context.dev → Apollo → Sixtyfour finds a mobile for 30% at $0.99 per hit. Apollo alone is the best value (26%, $0.43 per hit).
3. **Where a person was found matters more than the vendor.** LinkedIn B2B people reach 47% email (Renidly) and 40% phone (Sixtyfour). People known only by an X handle are close to 0%: most providers cannot take them, Sixtyfour finds 0, Context.dev 10% of emails. X leads need a LinkedIn profile or a domain first ([#172](https://github.com/VecterAI/reacher-x/issues/172)).
4. **Clay and Crustdata do not earn their cost.** Clay's Work Email needs a company, so only 37 of 120 were eligible, with a 67s median. Crustdata costs $1.84 per email hit. Neither was tested on phones (both gate phones behind a paid plan or a sales call).

## 1. Email

```
Email · strict hit rate (verified deliverable, catch-all not counted)

  Provider     Hit rate                  95% CI     Hits  Precision      Cost/hit
  ───────────  ────────────────────────  ──────  ───────  ─────────  ────────────
→ Renidly      ██████░░░░░░░░░░░░░░ 30%  22-40%    27/90        66%  13.7 credits
  Apollo       ██████░░░░░░░░░░░░░░ 28%  20-38%    25/90        53%         $0.07
  Crustdata    █████░░░░░░░░░░░░░░░ 25%  16-37%    15/60        39%         $1.84
  Sixtyfour    █████░░░░░░░░░░░░░░░ 24%  17-33%   29/120        50%         $0.30
  Clay         ████░░░░░░░░░░░░░░░░ 22%  11-37%     8/37        47%   2.3 credits
  Context.dev  ██░░░░░░░░░░░░░░░░░░ 11%   6-18%   13/120        46%  92.3 credits
```

- Counting catch-all domains as hits, most providers land at 43-46% (Context.dev 12%). Catch-all means the server accepts any address, so the email may not reach the person.
- Precision is verified contacts over contacts graded (up to the first two distinct contacts returned per lookup). Renidly is the most precise at 66%.
- The confidence intervals overlap for the top 5, so they are close; the waterfall is where the real gain is.

## 2. Phone

```
Phone · mobile hit rate (live mobile line)

  Provider     Hit rate                  95% CI     Hits  Precision      Cost/hit
  ───────────  ────────────────────────  ──────  ───────  ─────────  ────────────
→ Apollo       █████░░░░░░░░░░░░░░░ 26%  18-35%    23/90        53%         $0.43
  Sixtyfour    █████░░░░░░░░░░░░░░░ 23%  16-31%   27/120        54%         $1.67
  Renidly      █░░░░░░░░░░░░░░░░░░░  7%   3-16%     4/60        56%  24.0 credits
  Context.dev  █░░░░░░░░░░░░░░░░░░░  3%    1-8%    4/120        24% 300.0 credits
```

- A carrier lookup shows that a line is live, not who owns it. Ownership is checked on the anchors: 1 wrong-person phone from Sixtyfour (1 of 1 verified on anchors), none from others. A small sample, worth watching.

## 3. Waterfall

Built offline from the same lookups, so it cost nothing extra. A step runs only when the earlier ones found nothing verified. Coverage is over all 120 people.

```
Waterfall · best chain of each length

  Kind   Chain                               Coverage                    Hits  Cash/hit
  ─────  ──────────────────────────────────  ────────────────────────  ──────  ────────
  email  Sixtyfour                           █████░░░░░░░░░░░░░░░ 24%  29/120     $0.30
  email  Context.dev → Sixtyfour             ██████░░░░░░░░░░░░░░ 31%  37/120     $0.21
→ email  Renidly → Context.dev → Sixtyfour   ███████░░░░░░░░░░░░░ 36%  43/120     $0.11
  phone  Sixtyfour                           █████░░░░░░░░░░░░░░░ 23%  27/120     $1.67
  phone  Apollo → Sixtyfour                  ██████░░░░░░░░░░░░░░ 28%  33/120     $1.12
→ phone  Context.dev → Apollo → Sixtyfour    ██████░░░░░░░░░░░░░░ 30%  36/120     $0.99
```

Credit-billed steps (Renidly, Context.dev) are not in the cash column; the email chain also uses 369 Renidly and 930 Context.dev credits over the 120 people.

## 4. By source

The same results split by where the person was found, 30 people each. Strict counts verified deliverable emails or live mobile lines. Catch-all also counts emails on catch-all domains; Any line counts any live line, not only mobiles. p50 and p95 are lookup times. N/A means the provider cannot take people from that source.

### Email

```
Email · LinkedIn B2B (30 people)

  Provider      Strict            Catch-all   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Renidly       █████░░░░░  47%        60%  14/30    5.2s   60.9s     10%
  Apollo        ███░░░░░░░  33%        60%  10/30    0.7s    2.9s      0%
  Sixtyfour     ███░░░░░░░  33%        77%  10/30   12.7s  114.7s      0%
  Crustdata     ███░░░░░░░  27%        40%   8/30    0.8s    1.8s      0%
  Context.dev   ░░░░░░░░░░   0%         3%   0/30    5.2s   12.6s      0%
  Clay          N/A
```

```
Email · LinkedIn founder / creator / candidate (30 people)

  Provider      Strict            Catch-all   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Sixtyfour     ████░░░░░░  43%        60%  13/30   16.8s  154.3s      3%
  Clay          ████░░░░░░  43%        86%    3/7   11.6s  212.7s      0%
  Renidly       ███░░░░░░░  30%        47%   9/30    5.1s   47.8s      0%
  Apollo        ███░░░░░░░  30%        50%   9/30    0.7s    2.0s      0%
  Crustdata     ██░░░░░░░░  23%        47%   7/30    0.8s    2.0s      0%
  Context.dev   ██░░░░░░░░  20%        20%   6/30    7.2s   11.0s      0%
```

```
Email · X with website (30 people)

  Provider      Strict            Catch-all   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Apollo        ██░░░░░░░░  20%        27%   6/30    0.7s    1.9s      0%
  Sixtyfour     ██░░░░░░░░  20%        37%   6/30   27.2s  176.5s      7%
  Clay          ██░░░░░░░░  17%        33%   5/30   74.8s  219.5s      3%
  Renidly       █░░░░░░░░░  13%        23%   4/30    7.9s   57.9s      7%
  Context.dev   █░░░░░░░░░  13%        13%   4/30    6.4s   11.7s      0%
  Crustdata     N/A
```

```
Email · X handle only (30 people)

  Provider      Strict            Catch-all   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Context.dev   █░░░░░░░░░  10%        10%   3/30    7.0s   14.6s      0%
  Sixtyfour     ░░░░░░░░░░   0%         3%   0/30    6.8s   28.0s      0%
  Renidly       N/A
  Apollo        N/A
  Crustdata     N/A
  Clay          N/A
```

### Phone

```
Phone · LinkedIn B2B (30 people)

  Provider      Strict             Any line   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Sixtyfour     ████░░░░░░  40%        40%  12/30   12.7s   69.2s      3%
  Apollo        ████░░░░░░  37%        47%  11/30   12.0s  459.9s      7%
  Renidly       █░░░░░░░░░  10%        10%   3/30    0.4s    0.6s      0%
  Context.dev   ░░░░░░░░░░   0%         0%   0/30    5.5s   10.9s      0%
```

```
Phone · LinkedIn founder / creator / candidate (30 people)

  Provider      Strict             Any line   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Apollo        ███░░░░░░░  30%        33%   9/30   12.0s  364.9s      7%
  Sixtyfour     ███░░░░░░░  30%        30%   9/30   10.9s  106.8s      3%
  Context.dev   █░░░░░░░░░   7%         7%   2/30    6.3s   19.0s      0%
  Renidly       ░░░░░░░░░░   3%         3%   1/30    0.3s    0.6s      0%
```

```
Phone · X with website (30 people)

  Provider      Strict             Any line   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Sixtyfour     ██░░░░░░░░  20%        20%   6/30   47.5s  138.3s      7%
  Apollo        █░░░░░░░░░  10%        17%   3/30    0.8s   12.0s      0%
  Context.dev   ░░░░░░░░░░   3%         7%   1/30    5.4s   10.3s      0%
  Renidly       N/A
```

```
Phone · X handle only (30 people)

  Provider      Strict             Any line   Hits     p50     p95  Errors
  ────────────  ────────────────  ─────────  ─────  ──────  ──────  ──────
  Context.dev   ░░░░░░░░░░   3%        13%   1/30    5.5s   15.0s      0%
  Sixtyfour     ░░░░░░░░░░   0%         0%   0/30    5.7s    7.6s      0%
  Renidly       N/A
  Apollo        N/A
```

- LinkedIn B2B is the strongest source for almost every provider: Renidly reaches 47% strict email and Sixtyfour 77% with catch-all.
- X handle only people are N/A for Renidly, Apollo, Crustdata and Clay. Of the 2 providers that can take them, Context.dev finds 10% of emails and Sixtyfour 0%.
- With small samples per source (30 people), a gap under about 15 points is within noise.

## 5. Spend

Pilot and final against the caps the project lead approved on 5 Dec 2026:

```
  Account      Used     Cap
  ───────────  ───────  ──────
  Treg         $84.88   $215
  Renidly      427      680
  Context.dev  2,400    2,400
  Clay         18.1     45
```

Treg pays for Apollo, Crustdata, Sixtyfour and the verifiers. Context.dev billed a flat 10 credits per call, so it used its cap exactly, as planned.

## Limits

- 120 people, about 30 per source: read the counts, not only the percentages.
- Clay and Crustdata ran emails only (phones need a paid plan or a sales call), agreed with the project lead on 5 Dec 2026.
- Clay got the website domain as the company name when a person had none (approved 5 Dec 2026), so it could take more people.
- Further tables (work vs personal email, overall latency and errors) are in the run's private report, `benchmarks/.local/runs/ce-d90dcbacee21-lookups/report-main.md`; the run folder is git-ignored because it holds contact data.
