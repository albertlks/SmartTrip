# SmartTrip

Describe a trip in one sentence, for example "2 of us, Honolulu to Seattle Jan 14-18, $2,000", and SmartTrip returns
complete flight and hotel packages that fit the budget, best match first. An AI agent reads the request, asks one
question if something essential is missing, searches real Google Flights, Google Hotels and Google Maps data through
MCP tools, and shows every step it took. Every total is computed by the server, never by the model.

This guide is for someone who has never used SmartTrip and wants to run it and reproduce the demo. How it is built is
in the [software design document](docs/finalDemo/software-design.md).

Repository: https://github.com/albertlks/smarttrip

![Results page](docs/screenshots/results-desktop-light.png)

| Trip page: day-by-day plan, cost, skills used, the agent's steps | Landing page on a phone, dark |
|---|---|
| ![Trip page](docs/screenshots/trip-desktop-dark.png) | ![Landing page on a phone](docs/screenshots/landing-phone-dark.png) |

All 12 screenshots (landing, results and trip pages; desktop and phone; light and dark) are in
[docs/screenshots/](docs/screenshots/). They show seeded run 10 (`npm run seed:runs`): Seattle, Dec 11-15, with sights.

## Contents

1. [Try the deployed site](#1-try-the-deployed-site)
2. [Get started on your own computer](#2-get-started-on-your-own-computer)
3. [Run the workflow](#3-run-the-workflow)
4. [Reading the results](#4-reading-the-results)
5. [Sample inputs](#5-sample-inputs)
6. [Troubleshooting](#6-troubleshooting)
7. [Known limitations](#7-known-limitations)
8. [Deploying your own copy](#8-deploying-your-own-copy)
9. [Data sources](#data-sources)

## 1. Try the deployed site

The site's address is sent to you separately; it is not in the repository.

1. Open the address. The landing page has a search box and idea cards.
2. Click any card marked as a saved search (Cancún, San Diego, Phoenix, Salt Lake City, Los Angeles). It opens real
   results captured earlier with the live agent: flights, hotels, weather, the cost breakdown, and every step the
   agent took. Nothing runs while you browse, so it's instant and free.

**Live search is off on the course deployment.** The course LLM gateway only accepts connections from some networks,
and Vercel's servers are not one of them (a search from the deployed site timed out reaching it). Live search works
on your own computer with a gateway key (section 2), and on any deployment configured with a model provider the
server can reach, such as OpenRouter or a company's own OpenAI-compatible endpoint (section 8).

On a deployment with live search on, visitors unlock it with an access code (the field at the top of the page, then
**Unlock**), and limits keep a shared link from running up costs: by default 10 searches an hour from one connection,
30 a day per code, 100 a day for the whole site. A refused search says "Demo limit reached" and when to try again;
saved searches always stay open. Five wrong codes block that connection from entering codes for 15 minutes.

## 2. Get started on your own computer

### Prerequisites

| Need | Details |
|---|---|
| Node.js 20 or later, and npm | `node -v` should print v20 or higher. |
| git | To clone the repository. |
| An LLM key (for live searches) | The course LLM gateway (an OpenAI-compatible endpoint) or an [OpenRouter](https://openrouter.ai) key. Without one you can still browse saved and seeded runs. |
| A SerpApi key (optional) | For live Google Flights, Hotels and Maps data. Without one, SmartTrip uses sample data or saved real searches. Free plan: 250 searches a month. |

**Supported LLMs.** Any chat model with tool calling behind an OpenAI-compatible API, chosen entirely by
environment variables (no code changes):

| Provider | Set | Notes |
|---|---|---|
| Course LLM gateway | `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_DEFAULT_MODEL=claude-haiku-4.5` | Tested and recommended model. Reachable only from some networks. |
| OpenRouter | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` (e.g. `anthropic/claude-haiku-4.5`) | Any model with tool support; used whenever its key is set. The code's default model there is `openai/gpt-4.1-nano`. |
| Any other OpenAI-compatible endpoint (OpenAI, a company's own model server) | `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_DEFAULT_MODEL` | Point `LLM_BASE_URL` at its `/v1` address. Error messages will call it "course LLM gateway". |

The model must support tool (function) calling. Results were measured on `claude-haiku-4.5`; with another model, run
`npm run eval` to compare (section 5).

**Skills** (included, nothing to install): `over-budget-revision`, `activity-planning` and `hotel-choice`, in
`skills/<name>/SKILL.md`. The agent loads them by name when they fit.

**MCP server** (included): `smarttrip` 0.2.0 in `mcp-server/`, on the official MCP TypeScript SDK 2.3.1. The web app
starts it in-process for every search, so there is nothing separate to run. To use it from another MCP client or the
MCP Inspector, run `npm run mcp` (stdio).

### Install

```
git clone https://github.com/albertlks/smarttrip.git
cd smarttrip
npm install
cp .env.example .env.local
```

### Configure and supply credentials

Edit `.env.local` (it is ignored by git; never commit it). The settings that matter:

| Variable | What to put | Needed for |
|---|---|---|
| `LLM_API_KEY` | Your course gateway key | Live searches (gateway) |
| `LLM_BASE_URL` | The gateway address, e.g. `https://128.171.10.83:9443/v1` | Gateway |
| `LLM_DEFAULT_MODEL` | `claude-haiku-4.5` | Gateway |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Instead of the three above: an OpenRouter key and model. When set, OpenRouter is used. | OpenRouter |
| `FLIGHT_PROVIDER`, `HOTEL_PROVIDER`, `ACTIVITY_PROVIDER` | `mock` (sample data, the default), `fixture` (saved real searches) or `serpapi` (live) | Data source |
| `SERPAPI_API_KEY` | Your SerpApi key | Any `serpapi` provider |
| `DEMO_FALLBACK` | `offline` to turn off every live SerpApi call (saved searches and sample data only) | Emergencies |

Optional limits (defaults in brackets): `AGENT_MAX_STEPS` [20], `AGENT_DEADLINE_SECONDS` [120, at most 150],
`AGENT_MAX_RUN_TOKENS` [250000], `SERPAPI_MAX_CALLS_PER_RUN` [12], `SERPAPI_MONTHLY_LIMIT` [250]. The search caps
apply on your computer too: `CAP_RUNS_PER_IP_HOUR` [10], `CAP_RUNS_PER_SESSION_DAY` [30], `CAP_RUNS_PER_DAY` [100],
`CAP_SERPAPI_PER_DAY` [40], `CAP_TOKENS_PER_DAY` [4000000]; raise `CAP_RUNS_PER_IP_HOUR` if you are testing a lot.
Restart the server after changing `.env.local`.

To check the credentials for free (no tokens, no searches): `npm run demo:check`. It tests the gateway, SerpApi
(searches left this month), Open-Meteo and disk space, and asks before spending anything.

## 3. Run the workflow

### Start the app

```
npm run dev
```

Open http://localhost:3000. In development no access code is needed.

For the faster production server: `npm run build && npm run start`. In production mode live search is **off** unless
you also set `SMARTTRIP_ACCESS_CODE` (a code of your choice) and `SMARTTRIP_SESSION_SECRET` (at least 32 random
characters, e.g. from `openssl rand -base64 36`); then unlock with the code as on the deployed site.

### Example request

Type this into the search box and press Enter:

```
2 of us, Honolulu to Seattle Jan 14-18, $2,000
```

**Expected output** (about 20 to 60 seconds, 3 to 4 model calls, about 3 SerpApi searches with live providers):

- The progress steps tick off, then the results page opens.
- Chips at the top show what the agent understood: From Honolulu, To Seattle, Jan 14-18, 2 travelers, $2,000.
- 3 to 5 package rows, within-budget ones first. Each shows the outbound flight (times, stops, airline), the hotel,
  the total for both travelers against the budget, the agent's one-sentence reason, and a source badge.
- Click a row for the trip page: flight legs and layovers, **Show return flights**, the hotel, daily weather, a cost
  breakdown that adds up to the total, the assumptions, and **How SmartTrip planned this** with every tool call.

### Continue the conversation

- **Refine:** on the results page, type `cheaper hotel` in the refine box. A new search continues the same
  conversation, reuses the flights it already found, and links back with "Previous results".
- **Edit a chip:** click the Budget chip, change it, press Enter: a new search with the new budget.
- **Answer a question:** `Honolulu to Portland Jan 14-17 for one person` has no budget, so the agent asks one
  question and stops. Answer `$900 total` and the same search continues.
- **Things to do:** add "we want to see the sights" to a request; the trip page then has a **Day by day** plan.

### Without a web browser

- `npm run plan -- "2 of us, Honolulu to Seattle Jan 14-18, \$2,000"` runs the agent in the terminal and prints each
  step and the trips.
- `npm run mcp` serves the MCP tools over stdio; connect the MCP Inspector
  (`npx @modelcontextprotocol/inspector npm run mcp`) to call each tool by hand.

## 4. Reading the results

| On screen | Meaning |
|---|---|
| **Best match** | The agent's first choice among within-budget trips. |
| **$1,640 of $2,000** | The server's total for all travelers: flights × travelers + hotel stay + airport rideshare estimate (+ $40 per person per day for activities, when the trip has them). |
| **Over budget** | No cheaper package was found; these come after within-budget ones. |
| **Live / Cached 3h ago / Saved search / Sample data** | Where the flight or hotel data came from: a search just now, one from the last 24 hours, a captured search, or SmartTrip's sample data. |
| **Typical price for these dates** | Google Flights' own verdict on the fare. |
| **Relaxed: nonstop** | The trip gives up a preference you gave, because nothing that kept it fit the budget. The trip page says how. |
| **Assumptions** | What the agent decided that you didn't say ("Used SEA, Seattle's main airport"). |
| **What changed** | Over-budget revision rounds: what the best match was, what it became, and what was given up. |
| **Skills used** | Which skills the agent loaded for this search. |
| **How SmartTrip planned this** | The trace: each tool call in order, with its arguments, result, and time. Tool errors are marked. |
| **Weather: forecast / last year's actuals** | Open-Meteo's forecast up to 16 days ahead; after that, last year's actual weather for the same dates. |

**Checking a result yourself.** On any trip page, the cost breakdown must add up to the total, and each part can be
matched to the trace: the flight price in the `searchFlights` result times the travelers, the hotel's stay total in the
`searchHotels` result, and the `presentTrips` result's total. The chips must match your request, and every trip must
leave from your origin on your dates.

## 5. Sample inputs

| Where | What |
|---|---|
| The idea cards on the landing page | Five saved real searches (`data/snapshots/`), no key needed |
| `data/demo-requests.json` | The demo 2 requests and what each should produce. Their dates are Dec 11-15, 2026: change them to future dates to run them. |
| `data/eval/cases.json` | The 10 evaluation requests with their pass criteria (`npm run eval -- --label <name>`; real model, sample data, no searches) |
| `npm run seed:runs` | Saves 13 example runs (no model, no searches) to open at http://localhost:3000/results/00000000-0000-4000-8000-0000000000NN, `01` to `13`. Good ones: `10` (Seattle with sights and weather), `11` (a nonstop that doesn't fit, revised), `12` (two revision rounds), `13` (hotel choice), `04` (asks for the budget), `06` (the LLM gateway unreachable). |

## 6. Troubleshooting

### Where to find logs

- **Locally:** the terminal running `npm run dev`. Lines start with `[serpapi]` (each live search, cache hit and
  refusal, with the month's count), `[run <id>]` (a failed search), `[caps]` and `[storage]`.
- **Deployed:** Vercel → the project → **Logs**, filtered by `/api/run`.
- **Each search:** the trip page's **How SmartTrip planned this**, and locally the saved run in `data/runs/<id>.json`.

### Common problems

| What you see | Cause and fix |
|---|---|
| "Can't reach course LLM gateway" | Some networks block the gateway. Turn off any VPN, or try another network or a phone hotspot. `npm run demo:check` tells you whether it answers. |
| On a deployment: "The trip planner isn't available right now", and the host's log says "Can't reach course LLM gateway (Request timed out.)" | The server's network can't reach the gateway (Vercel can't). Use OpenRouter or another reachable endpoint for that deployment (section 8). |
| A search ends with a 401 or "key" message | `LLM_API_KEY` is wrong or was regenerated. Fix `.env.local` and restart. |
| "Live search is off on this site" | Production mode without `SMARTTRIP_ACCESS_CODE` and `SMARTTRIP_SESSION_SECRET`. Set both, or use `npm run dev`. |
| "Demo limit reached" | One of the caps is used up; the message says which and when it resets. Saved searches still work. |
| "That code isn't right. 3 tries left." / codes refused for 15 minutes | Wrong access code. After 5 wrong tries, wait 15 minutes. |
| SerpApi errors, "limit for this run" or "This month's limit" | The SerpApi quota is used up. Searches from the last 24 hours still work. Set `DEMO_FALLBACK=offline` and restart for saved searches and sample data only. |
| "A provider is set to serpapi but SERPAPI_API_KEY is not set" | Add the key, or set the providers to `mock` or `fixture`. |
| "Weather not found" | Open-Meteo didn't answer. Everything else works. |
| "Return flight details unavailable" | Normal for sample data; for live data, SerpApi failed or a cap was hit. The fare in the total already covers a round trip. |
| "The search stopped before it finished" | The step, time or token limit was hit. The trips already chosen are shown, marked unconfirmed. Try a simpler request (one destination). |
| The agent asks an unexpected question or picks odd trips | Answer it, or use the refine box. Every search is saved, so nothing is lost. |
| `npm run dev` says the port is in use | Another server is running: `lsof -ti tcp:3000 \| xargs kill`, or use `npx next dev -p 3001`. |
| Commands fail with ENOSPC | The disk is full. Free at least 2 GB. |

### Steps that need your input or approval

- **The agent's one question** when your request is missing the origin, a destination, the dates or the budget.
  Nothing is searched until you answer.
- **The access code** on the deployed site, or on a local production server.
- **Scripts that spend money** (`npm run demo:check` warming the cache, `npm run snapshot`, `npm run eval`) show what
  they will spend and ask `y/n` first.

## 7. Known limitations

- Hotel prices are per room per night; rooms are not multiplied for 3 or more travelers (the trip page says so).
- The airport ride is a rideshare estimate from the straight-line distance, not a quote.
- Weather beyond 16 days is last year's actual weather for the same dates, and is taken at the airport.
- Activities have no ticket prices; a stated daily allowance is added instead.
- The agent's written answer is not checked and can mention an estimated price; the numbers on the cards and pages
  always come from the server.
- When nothing fits the budget, alternatives come only from the search's own results: no other dates or airports.
- The saved suggested trips are fixed captures; Phoenix and Los Angeles have a low-rated hotel as the best match.
- With live data, each search uses about 3 of SerpApi's 250 free monthly searches.

## 8. Deploying your own copy

SmartTrip runs on Vercel with Upstash Redis. These steps were used for the course deployment.

1. **Import the repository** in Vercel: framework Next.js, root directory `./`. (Vercel may offer "Services" because
   `mcp-server/` has its own `package.json`; import it as one Next.js app.)
2. **Add Redis:** Vercel → Storage → Upstash for Redis, connected to the project. It adds `KV_REST_API_URL` and
   `KV_REST_API_TOKEN`; runs, the cache and every counter are kept there.
3. **Set the environment variables** for Production. Numbers must be plain digits, no quotes:

   | Variable | Value |
   |---|---|
   | `SMARTTRIP_ACCESS_CODE` | the code visitors type, at least 12 characters |
   | `SMARTTRIP_SESSION_SECRET` | `openssl rand -base64 36` |
   | `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | an OpenRouter key with a credit limit set on OpenRouter (e.g. $5); or `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_DEFAULT_MODEL` for another OpenAI-compatible endpoint with its own spending cap. The course gateway can't be reached from Vercel. |
   | `SERPAPI_API_KEY`, `FLIGHT_PROVIDER=serpapi`, `HOTEL_PROVIDER=serpapi` | live flights and hotels |
   | `CAP_RUNS_PER_IP_HOUR` 10, `CAP_RUNS_PER_SESSION_DAY` 30, `CAP_RUNS_PER_DAY` 50, `CAP_SERPAPI_PER_DAY` 30, `CAP_TOKENS_PER_DAY` 2000000, `SERPAPI_MONTHLY_LIMIT` 200 | the limits used for the demo |

   Without `SMARTTRIP_ACCESS_CODE`, the site deploys with live search off: saved searches only.
4. **Deploy** (or Deployments → the latest → Redeploy after changing variables).
5. **Check it** from your computer, with `DEPLOY_ACCESS_CODE` (the same code) and, if Deployment Protection is on,
   `VERCEL_AUTOMATION_BYPASS_SECRET` in `.env.local`:
   - `npm run deploy:check -- <site address> --live`: protection, headers, saved searches, access, no leaks (spends
     nothing). Leave out `--live` for a site with live search off, and add `--public` when production is meant to be
     open to visitors (Vercel's Standard Protection).
   - `npm run caps:check -- <site address>`: the code, the caps and the lockout. Run it only with the model pointed at
     an address that can't answer (`LLM_BASE_URL=http://127.0.0.1:9/v1`, no `OPENROUTER_API_KEY`) and
     `CAP_RUNS_PER_IP_HOUR=2`, so nothing is spent; then set the real values and redeploy.
   - Then one real search from the site, to confirm the server can reach the model and SerpApi.

**The course deployment** ran steps 1 to 5 with the course gateway: deploy:check (21 checks) and caps:check (11
checks) passed, and the real search timed out reaching the gateway. It now runs with live search off (no
`SMARTTRIP_ACCESS_CODE`), serving the saved searches. Adding an OpenRouter key and the access code turns live search
on.

**Turning live search off quickly:** delete `SMARTTRIP_ACCESS_CODE` in Vercel and redeploy. Saved searches stay up.

**Rolling back:** Vercel → Deployments → an earlier deployment → **Instant Rollback** (or **Promote to Production**).

**Checking usage:** the gateway's and SerpApi's dashboards show spending; the deployed site's counts are in Redis
(keys `smarttrip:counters:cap-runs-<date>` and `cap-tokens-<date>`, browsable in the Upstash console).

## Data sources

- **Flights, hotels and places to visit:** Google Flights, Google Hotels and Google Maps via [SerpApi](https://serpapi.com),
  or saved real searches in `data/fixtures/` and `data/snapshots/`, or sample data in `data/flights.json` and
  `data/hotels.json`.
- **Weather:** [Open-Meteo](https://open-meteo.com) (free, no key).
- **Airports:** [OurAirports](https://ourairports.com) (public domain), built into `data/airports.json` by
  `scripts/build-airports.ts`.
