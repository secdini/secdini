# SamScout

Search SAM.gov contract opportunities and look up registered entities, from a
fast, readable web app.

- **Opportunities**: filter by keyword, NAICS, set-aside, notice type, state,
  agency and posted date. Each result shows how many days are left to respond.
  Expand a result for the full description, contacts, award details and
  attachments.
- **Saved**: star opportunities to keep them, sorted by deadline.
- **Saved searches**: save a filter set and run it again with one click. It
  always looks at the last 30 days.
- **Export CSV**: export the current page of results.
- **Entities**: look up a vendor by business name, UEI or CAGE code. See its
  registration status, its expiry (flagged within 30 days), any active
  exclusion, its business types and its NAICS codes.

Without an API key, the app runs on built-in **sample data**. Every sample
record is invented, and a banner says so.

## Run it

Requires Node 20.12 or later. There are no dependencies to install.

```bash
cd SamScout
cp .env.example .env      # then paste your key into SAM_API_KEY
npm start                 # http://localhost:3000
```

### Getting a SAM.gov API key

1. Sign in at sam.gov (create a free account if you need one).
2. Open **Account Details** and request a **Public API Key**.
3. Put it in `.env` as `SAM_API_KEY=...` and restart.

The key expires every 90 days. Public keys also have a **small daily request
quota**, so SamScout caches identical requests for 15 minutes
(`CACHE_MINUTES`). If you hit the limit, the app tells you so.

## How it works

```
browser ──▶ SamScout server (server.js) ──▶ api.sam.gov
            • validates every query        /opportunities/v2/search
            • adds the API key             /prod/opportunities/v1/noticedesc
            • caches responses             /entity-information/v3/entities
            • normalises the JSON
```

The browser never sees the API key. SAM.gov returns notice descriptions as
links that need the key, so the server fetches them and returns plain text.
The UI inserts all SAM.gov content as text, never as HTML, and the server sends
a strict Content-Security-Policy.

| Path | What |
| --- | --- |
| `server.js` | HTTP server, routes, static files |
| `lib/sam.js` | Query validation, SAM.gov client, response normalisation |
| `lib/sample.js` | Sample data and filtering for demo mode |
| `public/` | The web UI (plain HTML/CSS/JS) |
| `test/` | `npm test` (Node's built-in test runner) |

### API

| Endpoint | Parameters |
| --- | --- |
| `GET /api/opportunities` | `q`, `naics`, `setAside`, `type`, `state`, `agency`, `solnum`, `postedFrom`, `postedTo` (YYYY-MM-DD, at most 365 days apart), `openOnly`, `limit` (1–100), `offset` |
| `GET /api/opportunities/:noticeId/description` | — |
| `GET /api/entities` | exactly one of `uei`, `cage`, `name` |
| `GET /api/config` | — |

## Ideas for next steps

- Email or push alerts when a saved search finds new notices (run it on a
  schedule).
- Follow-up tracking for saved opportunities: notes, a bid/no-bid decision,
  and amendment watching.
- Exclusions search (`/entity-information/v4/exclusions`) for teaming-partner
  checks.
