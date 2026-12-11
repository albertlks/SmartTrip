# SmartTrip: software design document

SmartTrip is a trip planner for one-sentence requests like "2 of us, Honolulu to Seattle Jan 14-18, $2,000". An LLM
agent reads the request, calls travel tools on an MCP server, and returns 1 to 5 complete flight and hotel packages
that fit the budget, best match first. This document is for a developer who needs to maintain, extend or integrate
it: how the parts fit together, which decisions the model makes and which the code enforces, each MCP tool, the
design choices, and how it was tested.

Companion documents: the [user guide](user-guide.md) (install, run, troubleshoot) and the
[demo script](demo-script.md).

## Versions and settings

| Item | Value |
|---|---|
| Model | `claude-haiku-4.5` on the course LLM gateway (OpenAI-compatible chat completions). Alternative: any OpenRouter model (`OPENROUTER_MODEL`, default `openai/gpt-4.1-nano`). |
| Model settings | `max_tokens` 4,000 per call; temperature left at the provider default; tool calling with parallel calls allowed. |
| Agent limits | 20 model steps per search; 120-second deadline (at most 150); 250,000 tokens per search; 8 turns and 80,000 characters per conversation; 12 SerpApi calls per search. All are environment variables (see the user guide). |
| MCP server | `smarttrip` version 0.2.0 (`mcp-server/createServer.ts`), on `@modelcontextprotocol/server` 2.3.1 |
| MCP client | `smarttrip-agent` version 0.2.0 (`agent/runAgent.ts`), on `@modelcontextprotocol/client` 2.3.1 |
| Skills | `over-budget-revision`, `activity-planning`, `hotel-choice` (`skills/<name>/SKILL.md`), versioned with the repository |
| App | Next.js 16.4.5, React 19.3.0, `openai` SDK 6.49.0, zod 4.6.7, Node.js 20 |
| Hosting | Vercel (Hobby plan), Upstash Redis for shared state. The course deployment serves saved searches with live search off: the course gateway can't be reached from Vercel (section 5). |
| External data | Google Flights, Google Hotels and Google Maps through SerpApi; Open-Meteo weather; OurAirports airport list |

## 1. Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Landing, results and trip pages"]
  end
  subgraph Server["Next.js server (one process per request on Vercel)"]
    API["/api/run<br/>access code + caps"]
    Agent["Agent loop<br/>agent/runAgent.ts"]
    RR["recordRequest<br/>(local tool)"]
    Client["MCP client"]
    subgraph MCP["MCP server: smarttrip 0.2.0"]
      Tools["lookupAirport, searchFlights, searchHotels,<br/>searchActivities, getWeather, validateItinerary,<br/>presentTrips, budgetGap, loadSkill<br/>(+ checkBudget, estimateTransport for the Inspector)"]
    end
    Skills["skills/*/SKILL.md"]
    Store["Storage: runs, cache, counters"]
  end
  LLM["LLM: claude-haiku-4.5<br/>course gateway or OpenRouter"]
  Serp["SerpApi<br/>Google Flights, Hotels, Maps"]
  Meteo["Open-Meteo"]
  Redis["Upstash Redis (deployed)<br/>or data/ files (local)"]

  UI -- "POST request, NDJSON progress" --> API --> Agent
  Agent <-- "chat completions with tools" --> LLM
  Agent --> RR
  Agent --> Client -- "in-memory transport" --> Tools
  Tools --> Skills
  Tools -- "24h cache, per-run, daily and monthly caps" --> Serp
  Tools --> Meteo
  Agent --> Store --> Redis
  UI -- "GET saved run" --> Store
```

**The parts:**

- **Browser.** One search box with seasonal idea cards; a results page (one row per package); a trip page (flights,
  return options, hotel, weather, activities, cost breakdown, assumptions, and the agent's steps). Progress streams in
  as newline-delimited JSON while the agent works.
- **Run route** (`app/api/run/route.ts`). Checks the access code, the input, then the caps (per IP per hour, per code
  session per day, per site per day, tokens per day), and only then starts the agent. Nothing is spent on a refused
  request.
- **Agent** (`agent/runAgent.ts`). A loop around chat completions. It sends the system prompt, the conversation and
  the tool list; runs the tool calls the model asks for; and sends the results back, until the model answers, asks
  its one question, or hits a limit.
- **MCP server** (`mcp-server/`). A real MCP server with 11 tools, built per search by `createServer(ctx)`, where `ctx`
  holds that search's state (results seen, SerpApi calls made, the recorded request, presented trips, revision
  rounds). The web app connects to it in-process over the SDK's in-memory transport; `npm run mcp` serves the same
  server over stdio for the MCP Inspector or another MCP client.
- **Skills** (`skills/`). Markdown instructions the agent loads on demand through the `loadSkill` tool.
- **Storage** (`mcp-server/lib/storage.ts`). One interface (`get`, `set` with expiry, atomic `increment`, `delete`)
  with three backends: files under `data/` locally, memory for tests, and Upstash Redis on Vercel. Saved runs, the
  SerpApi cache and every counter go through it, so all server instances share them.
- **Saved suggested trips** (`data/snapshots/`). Five real searches captured ahead of time (Cancún, San Diego,
  Phoenix, Salt Lake City, Los Angeles), opened from the landing page's idea cards without a model call or a search.

### One request, from input to output

A real search, captured with live Google data on 2026-12-11 (UTC) and shipped as the Cancún saved search
(`data/snapshots/CUN.json`, where the full trace can be read): "2 of us from Honolulu to Cancún, 6 nights, Jan 7 to
Jan 13, 2027, about $3,000 total." It took 4 model calls (33,078 prompt and 919 completion tokens) and 2 SerpApi
searches.

1. **Browser → run route.** `POST /api/run` with `{ message, timeZone }`. The route checks the access code (when the
   site has one), validates the body, reserves one slot in each cap, and opens a stream.
2. **Model call 1: interpret.** The model gets the system prompt (today's date in the visitor's time zone, the steps
   and rules, the skill names and descriptions, the popular destinations, the answer format) and the message. It
   calls `recordRequest` (origin Honolulu, destination Cancún, 2027-01-07 to 2027-01-13, 2 travelers, $3,000, no
   preferences) and, in the same turn, `lookupAirport "Honolulu"` (16 ms). The agent validates the request and saves
   it: the chips on the results page come from here.
3. **Model call 2: search.** Having read HNL from the lookup, and knowing CUN from its list of popular destinations,
   the model calls `searchFlights HNL→CUN` (6.1 s, live) and `searchHotels CUN` for 2 guests (1.8 s, live) in the same
   turn. Results come back with ids; flight prices are per person, hotel prices per room per night.
4. **Model call 3: choose.** The model picks three different packages and calls `presentTrips` with their ids and a
   reason each ("Cheapest option, red-eye with 1 stop, hotel with airport access in 26 min"; "Best hotel rating
   (4.3)…"; "Best balance…"). The server checks the plan (`validateItinerary`), looks up each flight and hotel by id,
   computes the totals ($1,917, $2,064 and $1,941.50 of $3,000), ranks within-budget trips first and adds the weather
   (1.2 s).
5. **Model call 4: answer.** The model writes the short answer ("The best match fits your $3,000 budget at $1,917
   total… I used HNL, Honolulu's main airport"). The run is saved with its request, trips, trace (each tool call with
   arguments, result and time) and usage; the stream ends with `done` and the browser opens the results page.
6. **Trip page.** Clicking a package shows the details. "Show return flights" makes one more SerpApi search for that
   outbound flight's return options (`/api/run/<id>/trips/<tripId>/return`). "Add to calendar" downloads an `.ics`
   file built from the saved trip (no search, no model).

This request needed no skill. Requests that mention the hotel, sights, or a budget that doesn't fit add `loadSkill`
calls and their tools (`searchActivities`, `budgetGap`); seeded runs 11 to 13 (`npm run seed:runs`) show each.

## 2. How the workflow is controlled

### What the LLM decides

- **What the user meant:** the fields of `recordRequest` (origin, destinations, dates from relative phrases like
  "next weekend", travelers, budget, preferences such as "nonstop" or "downtown").
- **Whether to ask:** one question when the origin, a destination, the dates or the budget is missing. It never
  guesses the origin or the budget.
- **Where to go** when no destination is named ("somewhere warm"): up to 3 from SmartTrip's list of in-season ideas,
  optionally comparing weather first.
- **Which tools to call, and in what order and combination**, including reusing earlier results on a follow-up
  ("cheaper hotel") instead of searching again.
- **Which packages to show and in what order**, with a one-sentence reason each, and which assumptions to state.
- **Whether a skill applies**, from the skill descriptions in its prompt, and following the loaded instructions.
- **How to read a tool error** and what to try next (another date, a fixed id, a relaxed preference).
- **The final text** of its answer.

### What the code enforces

| Rule | Where |
|---|---|
| `recordRequest` comes first in every turn; any other tool call before it returns "Not run: call recordRequest first". | `agent/runAgent.ts` |
| If `recordRequest` sets a question, every other tool call in that turn is refused and the run ends as `needs_input`. | `agent/runAgent.ts` |
| An answer without `recordRequest`, or with a request but no `presentTrips`, gets one reminder, so prose is never parsed for meaning and totals never come from the model. | `agent/runAgent.ts` |
| Every total is computed on the server from the saved results; the model passes only ids. Reasons and relaxed preferences that contain a price are rejected. | `presentTrips`, `budgetGap` |
| Every plan is checked against the request before it is shown (travelers, budget, dates, origin, destination, hotel guests, same city, no duplicates, preferences met or named as relaxed). | `validateItinerary`, run inside `presentTrips` |
| Within-budget trips are ranked before over-budget ones. | `presentTrips` |
| At most 2 over-budget revision rounds per search; a third `budgetGap` call is refused. Each round is saved (what the best match was, what it became, what changed). | `budgetGap`, `mcp-server/lib/revisions.ts` |
| At most 3 skills per search. | `loadSkill` |
| 20 model steps, a 120-second deadline, a 250,000-token budget per search; a run that hits one is saved as "stopped early" with whatever trips it had. | `agent/runAgent.ts`, `mcp-server/lib/limits.ts` |
| SerpApi: a 24-hour cache, 12 live calls per search, a daily cap (30 on the deployed site) and a monthly limit (200). No retries, no silent fallback to sample data. | `mcp-server/lib/serpapi.ts` |
| An access code for live search on the deployed site; per-IP, per-session, per-day and token caps counted in Redis; 5 wrong codes lock an address out for 15 minutes. | `lib/access.ts`, `agent/runCaps.ts`, `lib/accessAttempts.ts` |
| Saved suggested trips are read-only; refining one runs a new live search. | `agent/runStore.ts` |
| In production, errors shown to visitors never contain environment names, paths or stack traces. | `mcp-server/lib/publicText.ts` |

### How skills are selected and invoked

Each skill is a folder `skills/<name>/` with a `SKILL.md` file: a frontmatter `name` and `description`, then the
instructions. At start-up `loadSkills()` reads them; the system prompt lists **only the names and descriptions**. When a
description fits, the model calls `loadSkill` with the name and gets the full instructions as the tool result, which
stay in the conversation for the rest of the search. Loading on demand keeps the prompt short (about 8,000 tokens per model
call) and makes each use visible: every load is in the trace and on the trip page ("Skills used").

Selection is the model's choice, with three triggers stated in the prompt so it is predictable:

| Skill | Loaded when | What it tells the agent |
|---|---|---|
| `hotel-choice` | the user says anything about the hotel (area, walkable, rating, comfort, hostel) | read ratings with their review counts, weigh location against price, say when a location couldn't be checked |
| `activity-planning` | the user wants sights or things to do (after `searchActivities`) | 2 to 3 places a day, grouped by area, an indoor place for rainy days, never a ticket price |
| `over-budget-revision` | `presentTrips` shows no trip within budget (its result also carries a `nextStep` saying so) | ask `budgetGap` first, relax as little as possible, one preference at a time, at most 2 rounds, say what changed |

A skill never overrides the rules above: the server still computes every number and checks every plan.

### The MCP tools

The agent is given 8 of the 11 tools, plus the local `recordRequest`. `checkBudget` and `estimateTransport` stay on the
server for the MCP Inspector: given them, the model redid the same arithmetic several times per search, which
`presentTrips` now does once.

Every tool validates its input with a zod schema. A failure is returned as an MCP tool error (`isError: true`) whose
text says what was wrong and what to try, and the agent sends it back to the model as the tool result, so the model
can correct itself in the next step. Nothing is retried automatically.

| Tool | Purpose | Inputs | Output | Errors and how they are handled |
|---|---|---|---|---|
| `recordRequest` (local) | Record what the agent understood, or its one question | origin, destinations, departDate, returnDate, travelers (and whether defaulted), budget, preferences, question | `{ recorded, missing }` | Invalid dates or fields return an error to fix; a question ends the run as `needs_input`. |
| `lookupAirport` | City, alias or name to airport codes | `query` | up to 5 `{ code, name, city }`, main airport first | No match: an error suggesting the nearest major city. |
| `searchFlights` | Round-trip flights, cheapest first | `origin`, `destination`, `departDate`, `returnDate` | outbound flights with id, airline, times, stops, layovers, per-person price, red-eye flag, Google's price level | Same airport twice, return before departure, no flights, or a SerpApi refusal (cap, monthly limit, deadline, missing key, network): each a plain error saying what to try ("reuse an earlier search, or present what you have"). |
| `searchHotels` | Hotels for the dates | `destination`, `checkIn`, `checkOut`, `maxPricePerNight?`, `travelers?`, `sort?` | up to 8 hotels with id, nightly price, stay total, rating and reviews, straight-line miles to the airport | As for flights; listings with fewer than 10 reviews are skipped. |
| `searchActivities` | Well-reviewed places to visit (Google Maps) | `destination`, `query?` | up to 8 places with rating, reviews, area letter (places within about a mile share it) | As for flights; no ticket prices exist, so none are returned. |
| `getWeather` | Daily weather, when weather is the point of the request | `destination`, `startDate`, `endDate` | forecast up to 16 days ahead, otherwise last year's actuals, labelled | Open-Meteo down: an error; trips are still shown, marked "Weather not found". |
| `validateItinerary` | Check packages against the request | `budget`, `travelers`, `trips` (ids) | `{ ok, violations: [{ code, message, fixHint }] }` | Lists every problem at once, so the model can fix all of them in one retry. |
| `presentTrips` | Show 1 to 5 packages | `budget`, `travelers`, `trips` (ids, reason, relaxedPreference?, activityIds?), `assumptions?` | ranked trips with server totals and weather; `revision` when it ends a round; `nextStep` when nothing fits | Unknown or mismatched ids, failed validation, or a price in a reason: an error naming the problem. A later call replaces the trips. |
| `budgetGap` | How far over budget, and which packages from this search's results would fit | `tripId?` | gap, options with totals, what each saves and relaxes, rounds left | Refused after 2 rounds; no searches, so it can't suggest other dates. |
| `loadSkill` | Full instructions of one skill | `name` | the skill's markdown | Unknown name or a 4th skill: an error. |
| `checkBudget`, `estimateTransport` | Arithmetic helpers (Inspector only) | prices, travelers, nights; miles | totals; rideshare estimate | Input errors only. |

When a search fails during a run, the trips already presented stay saved. If a run ends without any trips, the
visitor sees "That search didn't work" with the reason in plain words, and saved suggested trips stay open.

## 3. Design choices

**The model.** `claude-haiku-4.5` on the course gateway: it follows long tool-use instructions reliably, handles
parallel tool calls, and costs about $0.04 a search (about 33,000 input and 1,000 output tokens over 3 to 4 calls).
A larger model wasn't needed once the totals and the checks moved into code, and the evaluation (section 5) was run
on this model.

**The model provider is configuration, not code.** The agent talks to the model through the OpenAI-compatible chat
completions API, so the provider is chosen by environment variables: the course gateway, OpenRouter (any model with
tool support), or any other OpenAI-compatible endpoint, such as a company's own model server. A team that takes over
the codebase uses its own keys and spending limits without changing code. The same holds for the data (each source
is `mock`, `fixture` or `serpapi` by a variable) and for storage (files or Redis). This was put to the test when the
course gateway turned out to be unreachable from Vercel: a working deployment needs only a reachable provider's key.
A change of model family should be followed by `npm run eval`, since the instructions were tuned on
`claude-haiku-4.5`.

**Numbers belong to the server.** The model chooses by id and writes reasons; it never adds up prices. This removed
the most common error from early versions (totals that didn't match the parts) and is why `checkBudget` is no longer
given to the agent.

**Check, then let the model fix.** `validateItinerary` returns every problem with a fix hint instead of failing on the
first, and runs inside `presentTrips` so it can't be skipped. Live testing showed the model fixes all problems in one
retry when it sees them together.

**Skills on demand.** Three situations needed long instructions (over budget, sights, hotel quality). Putting them
all in the system prompt made every call longer; loading them by name keeps the prompt short, shows in the trace
which one was used, and lets a skill be changed without touching code. The revision skill's "at most 2 rounds" is
also enforced in `budgetGap`, so the limit holds even when the model doesn't follow the skill.

**What is exposed through MCP.** Every travel capability is an MCP tool, so the same server works in the web app, the
command line (`npm run plan`) and the MCP Inspector. `recordRequest` is not: it sets the run's state (the request the
checks compare against) and decides whether the run stops for a question, which belongs to the agent loop.

**Human input and approval points.**
- The **one clarifying question**: when something essential is missing, the run stops and waits for the user's
  answer, which continues the same conversation.
- **Refine and chips**: every change ("cheaper hotel", a new budget) is a new search the user starts; nothing is
  re-run on its own.
- **The access code**: live searches on the deployed site spend real money, so a person must have the code.
- **Scripts that spend** (`npm run snapshot`, `npm run demo:check`) print what they will spend and ask before any
  paid search.

**Incomplete results and failed tools.** A tool error goes back to the model with what to try. A run that hits the
step, time or token limit keeps the trips it already presented, marked "stopped before it finished". Missing weather or
return flights are labelled, never invented. A preference that can't be met must be named in `relaxedPreference`, or
the check rejects the trip; the results row then shows "Relaxed: nonstop".

**Cost and abuse limits on the deployed site.** The caps are counted before any work starts and are shared in Redis,
so several server instances can't go past them. When the caps can't be counted (Redis down), nothing runs. The
gateway app key and the SerpApi plan have their own limits on the provider side.

## 4. Data and storage

| Data | Local | Deployed |
|---|---|---|
| Saved runs (30 days) | `data/runs/*.json` + memory | Redis |
| SerpApi cache (24 hours) | `data/cache/` | Redis |
| Counters (SerpApi month and day, caps, wrong codes) | `data/counters/` | Redis |
| Saved suggested trips | `data/snapshots/*.json` (in the repository) | the same files, read-only |
| Airports, ideas, sample flights and hotels, fixtures, skills, prompts | `data/`, `skills/`, `mcp-server/prompts/` | the same files, bundled |

## 5. Testing and limitations

**Automated tests.** `npm run check` runs 988 checks with no network and no model: a scripted fake LLM drives the real
agent loop and MCP server against saved SerpApi responses. They cover each tool, the checks and rankings, the revision
limit, the skills loader, storage on files, memory and a fake Redis, the access code and caps, the deploy bundle (no
private files shipped), and the pages' data. `npm run check:trace` fails the build if a private file would be shipped.

**End-to-end evaluation.** `npm run eval` sends 10 realistic requests (`data/eval/cases.json`) to the real model, with
sample flights and hotels so no searches are spent, and grades each saved run only on structured fields: status, the
recorded request, the presented trips and the trace. The model's prose is never graded. Results, same model:

| | Cases fully passed | Checks |
|---|---|---|
| Before the reasoning work (2026-12-08) | 8 of 10 | 39 of 43 |
| After (2026-12-10) | 9 of 10 | 47 of 48 (43 of 43 on the original checks) |

The two cases that improved were "a nonstop doesn't fit: relax to 1 stop, not 2" and "wants to see the sights". The
remaining failure is a revision round on an impossible budget, where nothing cheaper exists. Each case runs once, so
a single case can pass or fail by chance; the over-budget cases were rerun four extra times to check (details in
`docs/eval-results.md`).

**Judging quality across runs.** Besides the evaluation, every live search during development was read on the trip
page and in its trace (which tools, which arguments, what came back), and problems found that way became checks: the
wrong airport for "LA", hotels searched in the airport's town instead of the city, a 1-guest hotel price on a 4-person
trip, a flight from the wrong city.

**On the deployed site.** `npm run deploy:check` (21 checks: protection, headers, saved trips, access, errors, no
leaks) and `npm run caps:check` (11 checks: the code, its cookie, the per-IP cap shared in Redis, sign-out, the
lockout) passed against the production site with a fake model, so nothing was spent. A real search from the site
then **timed out reaching the course gateway** (`Can't reach course LLM gateway (Request timed out.)` in the Vercel
log; no tokens or searches spent), while the same gateway answered from a home network in 0.1 seconds: the gateway
accepts only some networks, and Vercel's is not one of them. The course deployment therefore runs with live search
off and serves the five saved searches; live searches run locally. Any deployment that can reach its model provider
(OpenRouter, or a company's own OpenAI-compatible endpoint) needs only the provider's variables and the access code
to turn live search on, with no code change.

**Conditions that still cause unreliable results.**
- The model's prose is not checked: it sometimes mentions an estimated price in its answer, or calls the wrong trip
  "the best match". The pages show only the server's numbers.
- Hotel prices are per room per night; rooms are not multiplied for 3 or more travelers (the trip page says so).
- Weather is fetched at the airport's coordinates; beyond 16 days it is last year's actual weather, labelled.
- Airport rides are a rideshare estimate from the straight-line distance.
- `budgetGap` only uses the search's own results, so it can't suggest other dates or a nearby airport.
- The saved suggested trips are fixed: two of them (Phoenix, Los Angeles) have a low-rated hotel as the best match,
  and one Salt Lake City reason describes the flight wrongly.
- SerpApi's free plan has 250 searches a month; heavy live use runs out (the deployed site stops at 200).
