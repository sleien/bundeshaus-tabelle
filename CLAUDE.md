# Bundeshaus-Tabelle

Static German-language site comparing members of the Swiss National Council (NR) and Council of States (SR): who pays them, what they delivered. No build step.

- `scripts/crawl.mjs` writes `site/data/politicians.json` from the parliament's open data. About one minute, no key.
- `scripts/research.mjs` lets Claude search the web and writes `site/data/research.json`. Needs Anthropic API credentials and `npm ci`.
- `scripts/check.mjs` validates both files. `site/` is what gets hosted.

## When asked to update the data

1. `npm run crawl`, then `npm run check`.
2. Report notable changes: members who joined or left, newly passed motions.

Never edit `politicians.json` by hand. If a number looks wrong, fix the crawler.

## When asked to research politicians without an API key

Do the research yourself with web search and add entries to `site/data/research.json`, keyed by the member's `id`:

    "4053": { "updated": "2026-12-23", "model": "<your model id>", "findings": [
      { "kind": "mandate|promise|result", "title": "", "detail": "", "date": "2026-05|null", "source_name": "", "source_url": "https://..." } ] }

Follow the rules in the `SYSTEM` prompt of `scripts/research.mjs`. They matter because these are claims about real people: one source you actually opened per finding, only what that source says, the same standard for every party, no private life, no unproven allegations. Show the findings to the user before publishing.

Campaign money: `https://politikfinanzierung.efk.admin.ch/api/frontend/v1/de/campaign_candidates?group_by=alphabetical` lists declared campaigns by candidate, each with Excel download paths. Form 5 is the final account, form 6 the donations above 15 000 francs.

## Data traps

- `/$count` requests fail when sent with `Accept: application/json`.
- Status 209 means passed. 216 is only a request to close a motion, and councils can refuse it.
- Roll-call votes exist for the National Council only.
- Vote decision 6 is an official excuse, 5 an unexplained absence, 7 the presiding member.
- The source opens a new membership record every term, so `DateJoining` is not the start of someone's time in office.
- Motions filed before the term can pass during it. The crawler adds them, so "passed" can exceed what was filed this term.
