# Contact enrichment: results

Run `ce-d90dcbacee21`, 1-7 Dec 2026, issue [#171](https://github.com/VecterAI/reacher-x/issues/171). 120 people of the kind ReacherX finds, 30 from each source: LinkedIn B2B, LinkedIn founders / creators / candidates, X with a website, X handle only. 4 of them are anchors whose real contacts we know. Each person went to each provider once, one call at a time, in 3 stages: smoke (10 people), pilot (100), final (120).

Every returned contact is checked by neutral verifiers, never by the provider's own flags. A provider's hit rate leaves out people it cannot take at all (for example Apollo and Renidly cannot take people known only by an X handle, so those are N/A for them).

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
- Precision is verified contacts over contacts returned. Renidly is the most precise at 66%.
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

## 4. Spend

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
- Full tables (per source, work vs personal email, latency, errors) are in the run's private report, `benchmarks/.local/runs/ce-d90dcbacee21-lookups/report-main.md`; the run folder is git-ignored because it holds contact data.
