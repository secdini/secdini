# CLAUDE.md — SAM Monitor

## What this project is
A personal tool that watches SAM.gov for new federal contract solicitations in five categories. It does two things with what it finds:
1. Sends a **daily email digest**, split into sections by category, with a short Claude-written summary of each posting.
2. Serves a **phone-friendly dashboard** (Flask) for browsing and filtering saved postings by category.

It runs on a **Raspberry Pi** on the owner's home network. The owner is Nate, an armed security officer with about 10 years in physical security (residential, commercial and government sites) and an IT/security background (Security+, studying for CySA+). He's using this to find bid opportunities for **freelance federal proposal writing**, his first step toward remote work. Small-business set-asides and security-related contracts matter most.

## Owner and environment
- Builds and runs things himself and is comfortable with SSH, Python and cron. He prefers short, direct explanations.
- Hardware: a Raspberry Pi running Raspberry Pi OS. He also has a Jetson Orin Nano Super (local LLM inference with llama.cpp/Ollama) that could later replace cloud Claude for summaries.
- Timezone: America/New_York. The Pi should be set to it with `sudo timedatectl set-timezone America/New_York`.
- Remote access: **Tailscale** on the Pi and phone. Never open router ports.

## Categories (source of truth: `CATEGORIES` in `config.py`)
| Category | NAICS |
|---|---|
| Security guards and patrol | 561612 |
| Security systems and alarms | 561621 |
| Facilities support | 561210 |
| IT and cybersecurity | 541512, 541519 |
| Security consulting and assessments | 541690 |

## Layout (`~/sam` on the Pi)
```
~/sam/
├── config.py        # CATEGORIES and settings; reads no secrets
├── db.py            # SQLite helpers shared by monitor and dashboard
├── sam_monitor.py   # fetches, dedupes, summarizes, stores, emails
├── dashboard.py     # Flask app on port 5000, reads sam.db (read-only)
├── tests/           # offline tests + saved sample SAM response
├── env.sh           # secrets (chmod 600, NEVER commit)
├── sam.db           # SQLite (table: opps)
├── log.txt          # cron output for the monitor
├── dash.log         # dashboard output
└── venv/            # Python venv (requests, anthropic, flask)
```

## How it works
- `fetch()` calls `GET https://api.sam.gov/opportunities/v2/search` once per NAICS code with `api_key`, `ncode`, `postedFrom`/`postedTo` (MM/dd/yyyy, 2-day window; `--days N` to widen), `limit=100`, and pages with `offset` until `totalRecords` is reached.
- Every SAM request counts against `SAM_MAX_CALLS` (default 10) per run, retries included. 429/5xx/network errors back off (5s, 10s, 20s); a 429 with a long `Retry-After` means the daily quota is gone and the code is skipped. 401/403 = bad or expired key.
- Each NAICS fetch and each Claude call is isolated: failures are logged, listed at the top of the digest, and the run continues. Exit code is 1 if anything failed.
- Dedupe on `noticeId` (`INSERT OR IGNORE`). A posting matching two codes stays in the first category in `CATEGORIES` order.
- `summarize()` makes one Claude call per posting that has no summary yet (new ones plus earlier failures), capped by `MAX_SUMMARIES` (default 40). 3-line prompt: agency/what, deadline/set-aside, worth pursuing. Model from `CLAUDE_MODEL`, default `claude-opus-5-5`, effort `low`. On models that support it, server-side refusal fallbacks (`fallbacks="default"`) are on.
- The digest contains every row with `emailed = 0`, grouped by category. Rows are marked emailed only after Gmail accepts the message, so a failed send rolls them into tomorrow's digest. An email goes out even on quiet days (so you know it ran).
- `email()` uses Gmail SMTP_SSL on port 465 with an app password, sending to and from `DIGEST_EMAIL`.
- Dashboard: read-only SQLite connection, `sqlite3.Row`, inline Jinja template (autoescaped), `?cat=` filter, deadline countdown tags.

### DB schema
Original table plus one migrated column (added automatically; pre-existing rows are marked emailed so nothing is resent):
```sql
CREATE TABLE IF NOT EXISTS opps (
  id TEXT PRIMARY KEY,   -- SAM noticeId
  category TEXT, title TEXT, agency TEXT, set_aside TEXT,
  deadline TEXT, link TEXT, summary TEXT, found TEXT,  -- found = date first seen (YYYY-MM-DD)
  emailed INTEGER NOT NULL DEFAULT 0
);
```
Code reads columns by name (`sqlite3.Row`), not index.

### Env vars (in `env.sh`, template in `env.sh.example`)
Required: `SAM_API_KEY`, `ANTHROPIC_API_KEY`, `DIGEST_EMAIL`, `EMAIL_APP_PASSWORD`.
Optional: `CLAUDE_MODEL`, `SAM_MAX_CALLS`, `MAX_SUMMARIES`, `SAM_DB`, `DASH_HOST`, `DASH_PORT`.

### Scheduling (crontab)
```
0 7 * * * cd ~/sam && . ./env.sh && ./venv/bin/python sam_monitor.py >> log.txt 2>&1
@reboot   cd ~/sam && ./venv/bin/python dashboard.py >> dash.log 2>&1
```
(The dashboard no longer needs `env.sh`.)

### Commands
- Tests: `./venv/bin/python -m unittest discover -s tests -v`
- First live run: `. ./env.sh && ./venv/bin/python sam_monitor.py --dry-run --no-summary`

## Status and known issues (check these first)
Rewritten from this spec (the original chat-written code was not available). Covered by 18 offline tests; **still never run against the live SAM.gov API.**
- [ ] **Verify the API field names live** (`opportunitiesData`, `totalRecords`, `noticeId`, `title`, `fullParentPathName`, `typeOfSetAsideDescription`, `responseDeadLine`, `uiLink`). They match SAM's published docs; confirm with the first `--dry-run`.
- [ ] **Confirm `offset` semantics.** Code treats it as a record offset. If SAM treats it as a page index, page 2 comes back empty and the log prints `returned X of Y records`. Only matters on days with >100 postings for one code.
- [ ] **Multiple codes per call.** Still one call per NAICS (6/day). SAM documents `ncode` as a single code; test a comma list live before relying on it.
- [x] Rate limits: per-run call budget, backoff, 429 handling.
- [x] Pagination via `offset`.
- [x] Error isolation for fetches, summaries and email.
- [x] Import side effect: `CATEGORIES` moved to `config.py`; dashboard needs no secrets.
- [x] Model configurable; default updated to `claude-opus-5-5`.
- [ ] **Old version.** Delete `seen.db` on the Pi once the new setup works.
- [x] Tests with a saved sample JSON response (`tests/`).

## Roadmap (owner's direction)
1. Get the monitor and dashboard running reliably end to end.
2. **Relevance scoring.** Rank postings by fit: small-business set-aside, location in the DC/MD/VA region, security scope, and contract size. Sort the digest and dashboard by score.
3. **Pull attachments** for each solicitation (SOW/PWS) and generate a **compliance checklist** of requirements, page limits and deadlines.
4. **Proposal drafting.** Keep a library of Nate's best past sections and have Claude draft from it. **A human always reviews before anything is submitted**, because every claim in a federal proposal must be accurate.
5. Optionally switch summaries to the local Jetson model, for privacy and cost, when client bid data is involved.

## Conventions
- Python 3, standard library first. Current dependencies are only `requests`, `anthropic` and `flask`, so keep it Pi-light.
- Secrets live only in `env.sh`. Add `env.sh`, `*.db` and `*.log`/`log.txt` to `.gitignore`.
- Keep the dashboard mobile-first and dependency-free on the frontend (no JS build step).
- Prefer small, reviewable changes. Explain what changed in plain language.
