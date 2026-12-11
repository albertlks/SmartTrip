# Short demo: completed issues

What was done for the short demo (M3, from Issue 036), why, and what was tricky. One section per issue, newest last.
Each issue is one branch (`issue-0NN`); the branches are stacked, each started from the previous one, so they merge
in order.

## Overall summary

The short demo covers Issues 036 to 055 (20 issues), plus fixes after 046, done between 2026-11-30 and
2026-12-08. It answers the professor's three asks from demo 2 as follows.

**New tools.**
- `priceInsights` (042, 043): Google Flights' verdict on fares for the trip's dates ("Typical price for these dates,
  usually $320–$580 per person, round trip"), kept from searches already made, so it costs no extra search.
- `validateItinerary` (044): a deterministic check of every plan against the request before any trip is shown. It
  lists every problem with a fix hint in one error, and catches what slipped through before: a hotel priced for 1
  guest on a 4-person trip, a flight from the wrong city, an activity from another city.
- `searchActivities` (045, 046): well-reviewed places to visit from Google Maps, ranked by review-weighted rating,
  shown on the trip page, with a stated daily allowance in the total instead of invented ticket prices.
- `exportCalendar` (047): "Add to calendar (.ics)" on the trip page downloads the flights at their real times (each
  airport's time zone looked up from its coordinates) and the hotel stay with the chosen places. No search, no model.
- `budgetGap` (050): for an over-budget trip, how far over it is and which packages from the run's own search results
  would fit, with server-computed totals and the preferences each would relax. No search; the agent calls it when
  nothing fits.

**Better reasoning.**
- The verifier (044) lets the agent fix all of a plan's problems in one retry.
- Relaxed preferences and assumptions are structured fields (048): a trip that gives up "nonstop" or "downtown" must
  say so in `relaxedPreference`, or the verifier rejects it; what the agent assumed is saved as `assumptions`, not
  only written in its answer. The results row shows a "Relaxed: nonstop" badge, and the trip page a note and the
  agent's assumptions first in its list (049).
- An evaluation set of 10 requests (041), graded only on structured fields, measures the agent before and after the
  reasoning work. **Baseline recorded 2026-12-08** (`docs/eval-results.md`, label `before`), on the `issue-043` code
  (before the verifier) with the evaluation files from `issue-046`: 8 of 10 cases fully passed, 39 of 43 checks, about
  $0.27 of tokens and no SerpApi searches. Two failures are expected (searchActivities did not exist yet). The real
  one: with a nonstop preference that doesn't fit, the agent kept the nonstop at $1,351 against a $1,150 budget
  instead of relaxing to 1 stop, which is what the over-budget revision work (053) targets. It was delayed a week
  because the gateway had moved to a new address (see "Fixes after Issue 046").

**Skills.** The loader is in (051): skills are `skills/<name>/SKILL.md` files; the prompt lists only their names and
descriptions, and the agent calls `loadSkill` for the full instructions when one fits (at most 3 per search). Each load
is in the agent steps and on the trip page ("Skills used"). The first skill, `over-budget-revision` (052), tells the
agent what to do when nothing fits: ask `budgetGap`, then relax as little as possible, one preference at a time, for
at most two rounds. The server enforces those two rounds and saves each one on the run (053: what the best match was,
what it became, what changed), and the trip page shows them in a "What changed" card (054). The second skill,
`activity-planning` (055), plans sights day by day: 2 to 3 places a day, grouped by area, with an indoor place for
rain, shown as "Day by day" on the trip page. The third, `hotel-choice` (056), weighs ratings by how many guests gave
them, location against price, and says when a hotel's location couldn't be checked.

**Fixes from the M2 adversarial review** (036 to 040): live search no longer breaks after one failed disk write; saved
runs can't be corrupted by two saves at once; "LA", "Seattle, WA" and "Washington DC" find the right airport; hotels
are searched in Washington, not Dulles; and trips from a run that ran out of steps are shown, marked unconfirmed.

**Before and after (057).** The same 10 evaluation cases on the same model (claude-haiku-4.5), before the reasoning
work (2026-12-08) and after it (2026-12-10): 39 of 43 checks before; 43 of 43 on the same checks after, and 47 of 48
with the checks later issues added. The two cases that failed before now pass: "relax to 1 stop" and "see the
sights". The one check still failing is a revision round on the impossible budget, where nothing cheaper exists.
`docs/eval-results.md` has the tables.

**By the numbers.** `npm run check` went from 384 to 988 passing checks. No live SerpApi searches were spent during
development; one Google Maps search (Seattle things to do) was captured as a fixture.

**What to show.** Seeded run `00000000-0000-4000-8000-000000000010` (`npm run seed:runs`) is the Seattle Dec 11-15 trip
from saved flights, hotels and activities: the price badge, the "Day by day" plan (three days of sights grouped by
neighborhood, with an indoor place on the days it rained last year), the activity allowance in the cost, and last year's weather all appear on one trip page, and "Add to calendar (.ics)" downloads it. Run `…0002`
("downtown hotel", $1,900) shows a relaxed preference: its best match is a hostel 1.5 mi out, with the badge, the
note and the agent's assumption. Run `…0011` ("nonstop", $1,150) shows the over-budget-revision skill: the nonstop is
$516 over, the agent loads the skill and asks `budgetGap`, and the 1-stop trip comes first, $19 under budget, with
"Skills used" on the trip page. Run `…0012` ("nonstop", $800) shows the revision limit: two rounds (a cheaper hostel,
then 2 stops), both still over budget, then a third `budgetGap` call refused: the best match's page has a "What
changed" card with both rounds, and the agent steps mark each round and the refusal. Run `…0013` shows the
hotel-choice skill skipping the two cheapest, low-rated hotels for well-reviewed ones. Run `…0009` shows
trips from a run that stopped early.

**Not done, or known limits.**
- Deployment (058 to 068) is next.
- The agent's prose is not graded and still sometimes makes up prices ("a 1-stop would total around $1,090") or
  calls the wrong trip "the best match". The pages show only the server's numbers.
- Weather is still fetched at the airport's coordinates, not the city centre (decided in 039).
- Seeded runs 1 and 3 have no weather (nothing saved for those places and dates).
- "Low" and "high" price levels, Google Maps price levels, and places with few reviews are only tested with made-up
  data; the saved searches don't contain them.

| Issue | What | Serves | Checks after |
|---|---|---|---|
| 036 | SerpApi keeps working after a failed usage or cache write | carry-over | 387 |
| 037 | Run and cache files saved atomically; unreadable runs logged | carry-over | 395 |
| 038 | Airport lookup finds the right airport ("LA", "Seattle, WA", main airports) | carry-over | 424 |
| 039 | Hotels searched in the city travelers mean, not the airport's town | carry-over | 429 |
| 040 | Trips from a run that stopped early are shown, marked unconfirmed | carry-over | 435 |
| 041 | Evaluation set and runner (`npm run eval`) | reasoning | 450 |
| 042 | Google Flights price insights kept on flight results | tools | 458 |
| 043 | Price-level badge on the results rows and the trip page | tools | 466 |
| 044 | validateItinerary checks every plan before trips are shown | tools, reasoning | 490 |
| 045 | searchActivities (Google Maps) and the daily activity allowance | tools | 516 |
| 046 | Activities on the trip page and the results rows | tools | 528 |
| fixes | Seeded Seattle weather; the evaluation stops when the model can't be reached; new gateway address | carry-over | 533 |
| 047 | Calendar export (.ics) of a trip, with flight times in the right time zones | tools | 574 |
| 048 | relaxedPreference and assumptions on presentTrips; the verifier checks preferences | reasoning | 596 |
| 049 | Relaxed preferences and the agent's assumptions on the results rows and trip page | reasoning | 606 |
| 050 | budgetGap: which packages from the run's results close the budget gap | tools, reasoning | 633 |
| 051 | Skills loader and the loadSkill tool | skills | 664 |
| 052 | The over-budget-revision skill | skills, reasoning | 670 |
| 053 | The over-budget revision loop and recorded revisions | reasoning | 689 |
| 054 | "What changed" on the trip page and in the trace | reasoning | 699 |
| 055 | The activity-planning skill and day-by-day plans | skills, tools | 732 |

"Checks after" is the number of PASS lines in `npm run check` once the issue was done (384 at the end of M2).

## Issue 036: Keep SerpApi searches working after a failed usage write

**What.** The monthly SerpApi counter (`data/cache/usage.json`) is updated through a chain of promises so parallel
searches don't lose a count. Each link now catches its own error: a failed write logs one line and the search goes
ahead. A failed cache write after a successful search is logged too, and the response is still returned.

**Why.** Adversarial review finding #1. One failed write (a full disk, a permissions hiccup) left the chain rejected
for good, so every later live flight, hotel and return-flight search failed until the server restarted. A failed cache
write also threw away a search that had already been paid for.

**Tricky.**
- The bug only shows after a failure, so the test points the cache at a path under a regular file (`ENOTDIR`, as in
  the review), then switches to a working folder and checks that later searches are still counted.
- The new test was run against the old code first to make sure it fails there, then against the fix.

Files: `mcp-server/lib/serpapi.ts`, `mcp-server/test-serpapi.ts`.

## Issue 037: Save run files atomically and log unreadable runs

**What.** A new `writeFileAtomic` writes to a uniquely named temporary file and renames it over the target, so a
reader never sees half a file. Saves to the same run wait their turn in a per-run queue, and a new `updateRun` applies
a change to the latest copy inside that queue. `getRun` logs a file that exists but can't be read. The SerpApi cache
and the usage counter use the atomic write too.

**Why.** Review finding #2. Two saves of one run at the same time (two trips' return flights arriving together) could
mix their bytes, and after a restart the search showed "could not be found" with nothing in the log. Two
read-then-save updates could also overwrite each other and lose one trip's return flights.

**Tricky.**
- The review's "3 of 20 runs corrupted" could not be reproduced through the return-flight path on this machine, even
  with random delays. The torn file was reproduced directly instead (10 saves of different sizes at once failed on
  every try with the old code), and the lost update with a throwaway script (the old pattern kept only one of two
  changes). The 20-runs test stays as an end-to-end check, and its comment says it doesn't reproduce the bug.
- The queue only works inside one server process. Deployment (shared storage) replaces it later.

Files: `mcp-server/lib/writeAtomic.ts` (new), `agent/runStore.ts`, `agent/runReturns.ts`, `mcp-server/lib/serpapi.ts`,
`agent/test-returns.ts`, `mcp-server/test-serpapi.ts`.

## Issue 038: Fix airport lookup for "LA", "Seattle, WA" and main airports

**What.** The lookup splits off a state or country ("Portland, Maine", "Washington DC", "Portland OR") and uses it to
narrow the results. Exact city names ignore text in parentheses ("Sydney (Mascot)"), dots don't matter ("L.A."),
partial matches need 3 or more letters and must start a word, and the "main airport" tiebreak only applies to exact
matches. New aliases (LA, SF, DC, Vegas, Kona, Dallas for DFW) and main airports (SYD, FCO, DFW, IAH, ICN, KIX).

**Why.** Review finding #3. The agent always takes the first result, and "LA" found Chicago O'Hare (its keyword
"Orchard P**la**ce" matched, and the main-airport flag lifted it), "Seattle, WA" found nothing, and Sydney and Rome
found their secondary airports.

**Tricky.**
- DFW's city in the data is "Dallas-Fort Worth", so an exact "Dallas" only found Love Field. The fix gives DFW the alias
  "Dallas" and ranks exact city names and exact aliases together, so the main airport wins.
- Two-letter state codes clash with other things: "CA" is read as California (so "Toronto, CA" finds nothing and the
  agent asks), and "IN" means Indiana, not India.
- A known state with no such city ("Paris, TX") returns nothing on purpose, so the agent asks instead of flying to
  France.
- Before regenerating `data/airports.json`, the build script was run unchanged to confirm it reproduces the file
  exactly; the final diff is only the 11 changed airports.

Files: `mcp-server/tools/lookupAirport.ts`, `scripts/build-airports.ts`, `data/airports.json`,
`mcp-server/test-client.ts`.

## Issue 039: Search hotels in the city travelers mean, not the airport's town

**What.** A server-side `hotelCity(airport)` decides the hotel search city: a short override table (IAD → Washington,
OGG → Maui, NRT → Tokyo, DFW → Dallas), otherwise the airport's city without parentheses or anything after a comma.
The live search, the hotels' `city` field, `demo:check` and the fixture capture script all use it.

**Why.** Review finding #6. A Washington DC trip searched "hotels in Dulles", Maui searched "hotels in Kahului".

**Tricky.**
- The city is decided by the server, not the model, so the same trip always sends the same query and hits the same
  cache entry. The Seattle cache key (`12053be3f524aaef`) was recorded before the change and checked after.
- `demo:check` builds its own copy of the query; if it differed, it would warm cache entries the app never uses.
- Weather stays at the airport's coordinates (agreed): the saved weather fixtures are matched by airport coordinates,
  and 5 to 25 miles barely changes a forecast.

Files: `mcp-server/lib/hotelProviders.ts`, `scripts/demo-check.ts`, `scripts/capture-flight-fixtures.ts`,
`mcp-server/test-hotels.ts`.

## Issue 040: Show trips from a run that stopped early

**What.** `shownTrips(run)` returns a finished run's trips, or the trips of a run that ran out of steps after
choosing them (marked unconfirmed). The results page and the trip page show them with a warning note, and the search
box goes to the results page instead of showing an error. A seeded run (`…0009`) shows the case.

**Why.** Review finding #8. The agent already saved the trips, but the pages only showed trips for `done` runs: the
user was told no trips were chosen, and the trip page returned 404.

**Tricky.**
- The bug was only in the display; the agent logic didn't change.
- With partial prerendering, a not-found trip page still answers HTTP 200, so the check looks for Next's 404 marker in
  the page instead of the status code.
- Firefox screenshots are taken before the page finishes streaming, so a not-found page shows only the skeleton.
- Found along the way: seeded Seattle runs (Dec 11-15) now show "Weather not found", because those dates are inside
  the 16-day forecast window and there is no saved forecast fixture. Not caused by this issue; still to fix.

Files: `lib/tripRow.ts`, `components/ui/States.tsx`, `app/results/[runId]/page.tsx`,
`app/results/[runId]/[tripId]/page.tsx`, `components/search/useRunner.ts`, `scripts/seed-runs.ts`,
`lib/test-results.ts`, `agent/test-runs.ts`.

## Issue 041: Add the evaluation set and its runner

**What.** Ten trip requests in `data/eval/cases.json`, each graded by checks on the saved run's fields (status, the
recorded request, the trips, the tool trace), never the agent's prose. `npm run eval -- --label before|after` runs
them through the real model, prints the expected cost and asks first, saves the raw runs (gitignored) and a summary,
and writes `docs/eval-results.md` with a before/after table once both exist.

**Why.** The professor asked to improve the reasoning. Showing an improvement needs a measurement before and after
the reasoning work (Issues 044, 048, 053), on the same requests.

**Tricky.**
- `.env.local` sets flights and hotels to `serpapi`, so the runner forces sample data and removes the SerpApi key from
  its own environment; an eval never spends a search.
- The budgets were chosen from the sample prices, for example $1,150 for 2 people to Seattle with "nonstop": no
  nonstop fits (about $1,260 plus rides), but a 1-stop does, so the case tests "relax one step, not two".
- The lint rule for React hooks treats any function named `use…` as a hook, so `useOfflineData` became
  `forceOfflineData`.
- **The baseline was recorded a week late (2026-12-08).** The first attempt (2026-12-01) could not reach the course LLM gateway
  (it had moved to a new address; see "Fixes after Issue 046"), so no tokens were spent and the invalid output was
  deleted. It also showed two runner flaws to
  fix: it doesn't stop when the gateway is unreachable, and it writes a summary even when no case reached the model.
  The baseline must run on code without Issue 044 (for example from the `issue-043` branch).

Files: `data/eval/cases.json`, `scripts/eval.ts`, `scripts/eval-checks.ts`, `scripts/test-eval.ts`, `package.json`,
`.gitignore`.

## Issue 042: Keep Google Flights price insights on flight results

**What.** `mapPriceInsights` reads the `price_insights` block of each Google Flights response and keeps only fields
that are exactly as expected (a lowest price, a level of low, typical or high, a [low, high] range). Every flight from
the search gets the same `priceInsights`; the model sees it once per search. Sample flights never have it, and return
options drop it.

**Why.** The brief's `priceInsights` tool: Google already says whether fares for the dates are low, typical or high,
and it costs no extra search. Before, the block was thrown away.

**Tricky.**
- The block describes the whole search (route and dates), not one fare, which drives the wording in Issue 043.
- Both saved fixtures say "typical" (617 / [300, 630] and 421 / [320, 580]), so "low" and "high" are only tested with
  made-up copies.
- A return search has its own block, which would describe a different search, so return options drop it.

Files: `mcp-server/lib/flightProviders.ts`, `mcp-server/lib/returnFlights.ts`, `mcp-server/tools/searchFlights.ts`,
`mcp-server/test-serpapi.ts`.

## Issue 043: Show the price-level badge with its source

**What.** `priceLevelView` turns the insights into a badge: "Low / Typical / High price for these dates" (green, grey,
amber), a detail line "Usually $320–$580 per person, round trip" when Google gave a range, and the source "Google
Flights". It shows on the results row next to the flight's source badge, and under the outbound flight on the trip
page.

**Why.** The visible half of the price insights tool, for the demo.

**Tricky.**
- The wording says "for these dates" and never compares the trip's own fare with the range, because the level
  describes the search; comparing would be inferring.
- The seeded runs had to be re-seeded so the saved Dec 11-15 search is mapped with insights.
- "Typical" is grey, the same as the "Saved search" badge beside it, so only "Low" and "High" stand out. Accent blue
  is a one-line change if it should stand out in the demo.

Files: `lib/tripRow.ts`, `components/results/TripRow.tsx`, `components/trip/PriceInsight.tsx` (new),
`app/results/[runId]/[tripId]/page.tsx`, `lib/test-results.ts`.

## Issue 044: Add validateItinerary and run it inside presentTrips

**What.** `validateItinerary(plan, request)` is a pure check of the packages the agent wants to present against what
the user asked for. It returns `{ ok, violations: [{ code, message, fixHint }] }` and lists every problem at once.
`presentTrips` runs it before computing any total; if anything is wrong it returns one error with one line per
problem and its fix, so the agent can correct them all in one retry. Codes: `TRAVELERS_MISMATCH`, `BUDGET_MISMATCH`,
`FLIGHT_DATES`, `HOTEL_DATES`, `DESTINATION_PAIRING`, `DUPLICATE_PACKAGE` (moved from `buildTrips`, same wording), and
new `HOTEL_GUESTS`, `ORIGIN_MISMATCH`, `DESTINATION_NOT_REQUESTED`. It is also an MCP tool for the Inspector, but not
offered to the agent (presentTrips already runs it, and a separate step would cost tokens and steps).

**Why.** The brief's verifier, and review finding #7: a hotel priced for 1 guest was accepted for a 4-person trip, and
after "change the starting city", the agent could reuse flights from the old city. Before, problems were reported
one at a time, so fixing three problems took three retries.

**Tricky.**
- The data to check didn't exist: hotel records didn't store the guest count they were searched for (now `guests`),
  and the recorded request had no airport codes (now `originCodes` and `destinationCodes`, from `lookupAirport`'s
  results, so "New York" accepts JFK, LGA or EWR).
- A first version compared the hotel's guests with the travelers passed to `presentTrips`. When those travelers were
  wrong (3 instead of the recorded 2), it also said "search hotels again with travelers: 3", which would send the
  agent the wrong way. It now compares with the recorded travelers. The unit test caught this.
- Checks whose data is missing are skipped, not failed: hotels saved before this issue have no guest count, and a
  place the airport lookup can't resolve can't be compared.
- Several scripted tests and seeds searched hotels without `travelers` and then presented trips for 2 people. The new
  check rightly rejected them, so `travelers` was added to those scripted searches (inputs only; no expected results
  changed).
- Not checked yet: whether preferences were respected or recorded as relaxed. That needs the `relaxedPreference`
  field (Issue 048); checking it now would forbid relaxing a preference at all.
- The evaluation baseline must be recorded on code without this issue (for example from the `issue-043` branch).

Files: `mcp-server/lib/validateItinerary.ts` (new), `mcp-server/tools/validateItinerary.ts` (new),
`mcp-server/lib/trips.ts`, `mcp-server/lib/data.ts`, `mcp-server/lib/hotelProviders.ts`,
`mcp-server/lib/runContext.ts`, `mcp-server/createServer.ts`, `agent/runAgent.ts`, `agent/systemPrompt.ts`,
`mcp-server/test-validate.ts` (new), `mcp-server/test-client.ts`, `agent/test-agent.ts`, `agent/test-runs.ts`,
`mcp-server/test-weather.ts`, `scripts/seed-runs.ts`, `package.json`.

## Issue 045: Add searchActivities and the daily activity allowance

**What.** A new `searchActivities` tool finds well-reviewed places to visit at a destination from Google Maps (SerpApi
`engine=google_maps`, `type=search`, `q="<query> in <city>"`, centred on the city). Places with fewer than 20 reviews
are dropped, the rest are ranked by a review-weighted rating (a Bayesian average, so a 4.9 from 30 reviews doesn't beat
a 4.7 from 25,000), and the best 8 are kept. The agent attaches 2 to 3 per day to a trip as `activityIds`; a trip with
activities gets a daily allowance of $40 per person per night of the stay (`ACTIVITY_ALLOWANCE` changes it) in its
total. A new `ACTIVITY_DESTINATION` check in validateItinerary catches an activity from another city. The saved
Seattle search is `data/fixtures/serpapi-maps-SEA-things-to-do.json`.

**Why.** The brief's `searchActivities` tool, needed before the activity-planning skill (Issue 055). Totals had an
`activityAllowance` field that was always $0.

**Tricky.**
- Google Maps gives no ticket prices, so no activity ever has a price: the total uses a stated allowance, and the
  agent is told never to state what an activity costs. Google's "$" to "$$$$" price level is kept only when it is
  exactly that; the Seattle search has none.
- The allowance is added only to trips that have activities, so every other total, and the evaluation budgets, stay
  the same.
- The first capture (`copiedSearch.json`) was SerpApi's documentation example: museums in New York. The second was
  "seattle things to do", but its `ll` was still the New York coordinates; the words decided the results (20 real
  Seattle places), so the data is fine, but it isn't exactly the search the app sends live. Fixture mode finds files by
  destination, so it doesn't matter there. A different query for the same destination uses its saved search and
  reports which search that was (`savedQuery`), so nothing claims to be a search that wasn't made.
- There are no sample activities. Sample mode returns a clear error instead of inventing places, and the evaluation
  uses the saved activity searches.
- Every saved place has at least 1,654 reviews, so the "fewer than 20 reviews" rule is only tested with made-up places.
- Evaluation case 10 ("see the sights") was moved from San Diego to Seattle, where a saved activity search exists, and
  gained a check that the best match has at least 2 activities. This was done before any baseline was recorded, so the
  before/after stays fair.

Files: `mcp-server/lib/activityProviders.ts` (new), `mcp-server/tools/searchActivities.ts` (new),
`data/fixtures/serpapi-maps-SEA-things-to-do.json` (new), `mcp-server/lib/trips.ts`, `mcp-server/lib/validateItinerary.ts`,
`mcp-server/lib/runContext.ts`, `mcp-server/createServer.ts`, `mcp-server/tools/presentTrips.ts`, `agent/runAgent.ts`,
`agent/systemPrompt.ts`, `data/eval/cases.json`, `scripts/eval.ts`, `scripts/eval-checks.ts`,
`mcp-server/test-activities.ts` (new), `mcp-server/test-client.ts`, `agent/test-agent.ts`, `scripts/test-eval.ts`,
`package.json`.

## Issue 046: Show activities on the trip page

**What.** A trip with activities shows a "Things to do" section on the trip page (each place with its type, rating,
review count, straight-line distance from downtown, and short description, plus the source badge), and a "Things to
do" line on its results row. The cost line explains the allowance ("$40 per person per day × 2 travelers × 4 nights"),
the assumptions say it is an allowance rather than ticket prices and that the places come from a saved Google Maps
search, and the agent steps summarize an activity search as "8 places found". A new seeded run (`…0010`) shows the
Dec 11-15 Seattle trip from saved flights, hotels and activities, so one page shows the price badge, the activities
and the allowance together.

**Why.** The visible half of Issue 045, for the demo.

**Tricky.**
- The daily amount isn't saved; it is worked out from the saved total (allowance ÷ travelers ÷ nights), so no new
  field was needed and older runs still render.
- `tripDetail.ts` imports from `tripRow.ts`, so the row's summary helper lives in `tripRow.ts` to avoid a circular
  import.
- The first seeded reason for trip 2 said "Nonstop morning flight", but that flight is a 10:15 AM 1-stop. The
  screenshot showed it and the seed's wording was fixed. Seeded reasons are written by hand, so they can be wrong in a
  way real runs can't (the agent reads the tool results).
- The seeded Seattle trips still show "Weather not found" (see Issue 040).

Files: `lib/tripDetail.ts`, `lib/tripRow.ts`, `components/trip/TripSections.tsx`, `components/results/TripRow.tsx`,
`app/results/[runId]/[tripId]/page.tsx`, `scripts/seed-runs.ts`, `lib/test-results.ts`.

## Fixes after Issue 046

**Seeded Seattle trips showed "Weather not found".** Weather uses the forecast for days up to 16 days ahead, and from
late November Dec 11-15 fell inside that window, where no forecast is saved. The five Seattle Dec 11-15 seeds (runs 2,
7, 8, 9, 10) now run with "today" pinned to 2026-11-20, so those dates use last year's actual weather, which is saved
and labelled "last year" on screen. Runs 1 and 3 never had weather (no saved weather for those places and dates) and
are unchanged. File: `scripts/seed-runs.ts`.

**The evaluation runner recorded a fake baseline when the gateway was unreachable.** It now stops the whole run on a
connection error or timeout (as it already did for 429, 402 and 401), doesn't count a case that never reached the
model, and saves no summary or document when no case did. A check with no run says "no run" instead of "no turn
undefined". Files: `scripts/eval.ts`, `scripts/eval-checks.ts`, `scripts/test-eval.ts` (533 checks after).

**The course LLM gateway moved.** From about 2026-12-01 every call timed out. It looked like the VPN or a campus
outage, but tests from three networks, with the VPN off, all showed the same thing: the server answered ping while
port 9443 dropped connections. The gateway's own documentation (`https://128.171.10.83:9443/llms.txt`) showed it had
moved from `128.171.10.80` to `128.171.10.83`. The default address in `agent/llm.ts` and the example in `.env.example`
now use `.83`; `.env.local` sets `LLM_BASE_URL` to it. Found 2026-12-08. Files: `agent/llm.ts`, `.env.example`.

## Issue 047: Export a trip as a calendar file (.ics)

**What.** An "Add to calendar (.ics)" button on the trip page downloads the trip as a calendar file from a new read-only
route (`GET /api/run/<runId>/trips/<tripId>/calendar`). It has the outbound flight at its real times, with each leg and
layover in the notes; the return flight, only once its options were fetched on the trip page (the option "Included in
your total", or an all-day "not chosen yet" reminder if none is); and the hotel stay as an all-day event from check-in
through check-out day, listing the chosen places to visit with addresses. The route reads only the saved run: no model
call, no SerpApi search, nothing saved.

**Why.** The brief's `exportCalendar` tool. It is a product feature, not an agent tool: nothing in a search needs the
model to make a calendar file.

**Tricky.**
- **Time zones.** Flight times are local clock times with no zone ("08:00" in Honolulu, "18:28" in Seattle), and
  `airports.json` has no zones. Written as they are, a calendar would put both in one zone and the 5h 52m flight would
  show as 7h 52m. Each airport's zone is now looked up offline from its coordinates (`@photostructure/tz-lookup`, a
  maintained fork of `tz-lookup`), and times are written in UTC, which every calendar app reads. A flight whose times
  or zones are unknown becomes an all-day event that says why, instead of a guess. Tested across a red-eye, the date
  line (Honolulu to Tokyo), a connection, daylight time in July and the hour after the March change.
- **Activities have no days or times.** Making up a schedule would be invented data, so they are listed on the hotel
  stay instead. The activity-planning skill (055) is what would pace them.
- The stay is marked free, not busy, so it doesn't block five days on the travelers' calendars; flights are busy.
- The file is parsed back with `ical.js` (a dev-only dependency) in the tests, so escaping (`;`, `,`, `\`, newlines)
  and line folding at 75 bytes (never splitting a character like "→") are checked by a real parser.
- After adding a route, `npx next typegen` must run before `tsc`, or the type check doesn't know the new route's params.
- `npm audit` reports `cross-spawn` and `minimatch` warnings; they were there before (MCP client and ESLint). Both new
  packages have no dependencies.

Files: `lib/calendar.ts`, `lib/airportZone.ts`, `app/api/run/[runId]/trips/[tripId]/calendar/route.ts`,
`app/results/[runId]/[tripId]/page.tsx`, `lib/test-calendar.ts`, `package.json`, `package-lock.json`.

## Issue 048: Record assumptions and relaxed preferences as fields on presentTrips

**What.** `presentTrips` takes two new optional fields. Per trip, `relaxedPreference: { preference, how }` names the one
recorded preference the trip gives up and how ("nonstop", "1 stop via SFO"). Per call, `assumptions` lists up to 4
things the agent decided that the user didn't say ("Picked Dec 11-15 for mid-December"). Neither may contain a price.
Both are saved on each trip of the run. The verifier now checks preferences: a trip that breaks one it can check
(nonstop or direct: 0 stops; anything "downtown": the hotel within 1 mi of downtown) without naming it in
`relaxedPreference` fails with `PREFERENCE_NOT_MET`, and naming a preference the user never gave fails with
`RELAXED_UNKNOWN_PREFERENCE`. The prompt tells the agent to set both fields; the standalone `validateItinerary` tool
takes `relaxedPreference` too.

**Why.** Review finding #4: assumptions and relaxed preferences lived only in the agent's prose, which the UI never
reads. And Issue 044 couldn't check preferences without a way to relax one on purpose.

**Tricky.**
- Preferences are free text ("downtown hotel", "walkable to downtown", "direct flights"), so only two patterns are
  checked; anything else ("no red-eyes", "nice hotel") is not checked but can still be named as relaxed. The recorded
  wording must be used, compared without case or surrounding spaces.
- Live hotels have no downtown distance, so the downtown check only applies to sample data, the same skip-if-missing
  rule as 044.
- Relaxing one preference doesn't excuse breaking another: each broken preference is checked separately.
- The new check caught two scripted plans that broke their own request: the agent test presented a 1-stop flight
  for "nonstop", and seed run 2 offered a hostel 1.5 mi from downtown for "downtown hotel". Both now name the
  relaxed preference; seed run 2's best match shows it, ready for Issue 049's display.
- Evaluation: `relax-one-step` gets a fifth check, "best match records "nonstop" as relaxed", marked "needs Issue
  048" like the 045 checks, so the `before` numbers stay as recorded. Older runs read as "nothing recorded".
- Not tested with the real model yet (no tokens spent). Whether the agent fills the fields is what the next eval run
  measures.

Files: `mcp-server/tools/presentTrips.ts`, `mcp-server/tools/validateItinerary.ts`, `mcp-server/lib/validateItinerary.ts`,
`mcp-server/lib/trips.ts`, `mcp-server/lib/runContext.ts`, `agent/runAgent.ts`, `agent/systemPrompt.ts`,
`scripts/eval-checks.ts`, `data/eval/cases.json`, `scripts/seed-runs.ts`, `mcp-server/test-validate.ts`,
`mcp-server/test-client.ts`, `agent/test-agent.ts`, `scripts/test-eval.ts`.

## Issue 049: Show assumptions and relaxed preferences on the trip page

**What.** A trip with a relaxed preference shows a "Relaxed: downtown hotel" warning badge on its results row (how it
differs in the tooltip) and, on the trip page, a note under its reason: 'You asked for "downtown hotel". This trip
relaxes it: hostel 1.5 mi from downtown.' The Assumptions section lists the agent's assumptions first, then the relaxed
preference, then the standard ones; an agent assumption that repeats a standard one is shown once. The agent steps
summarize presentTrips as "3 trips ranked and totaled, 1 relaxes a preference". Seed runs 2 and 10 now have an agent
assumption, and run 2's best match is the relaxed hostel trip from Issue 048.

**Why.** The visible half of Issue 048, for the demo: the reasoning ask needs the relaxed preference and the
assumptions on screen, from saved fields rather than the agent's prose.

**Tricky.**
- The note says only what the fields say. The prompt asks the agent to relax a preference only when nothing that
  meets it fits the budget, but the server can't verify that, so the page doesn't claim it.
- Assumptions are the same for every trip of a search, so they appear on the trip page only, not repeated on each row.
- Older runs have neither field; their rows and pages are unchanged (tested).
- Checked in the running app: seed run 2's results page and trip page in light and dark themes and at phone width.

Files: `lib/tripDetail.ts`, `lib/tripRow.ts`, `components/results/TripRow.tsx`, `app/results/[runId]/[tripId]/page.tsx`,
`scripts/seed-runs.ts`, `lib/test-results.ts`.

## Issue 050: Add a budget-gap tool that works out which choices close the gap

**What.** A new read-only tool, `budgetGap`. For a trip the last `presentTrips` call showed (the best match by
default), it returns the trip's total, the budget and the gap, and up to 5 cheaper packages from flights and hotels
already found in the run: each with its total, how much it saves, whether it fits, which recorded preferences it
relaxes, and what changes in words ("flight: nonstop → 1 stop (Delta); hotel: Pike Place Inn → Capitol Hill
Hostel"). Options that fit come first: relaxing the fewest preferences, adding the fewest stops, then keeping the most
of the trip (the highest total under budget). The cheapest single changes (hotel only, flight only, dropping the
activities) are listed too, and `cheapestPossible` gives the lowest total the results allow. The agent is offered the
tool, and step 6 of the prompt tells it to call `budgetGap` when nothing fits and present the first option that fits.
The agent steps read "Over budget by $486; 2 options fit".

**Why.** The brief's server-side gap tool for the over-budget revision: the model used to hunt for a cheaper package
itself, and in the baseline it kept a nonstop $201 over budget instead of relaxing to 1 stop. Now the server works
out the numbers and the model only chooses.

**Tricky.**
- **The same numbers as presentTrips.** The total calculation moved out of `buildTrips` into `tripTotals()`, which
  both use; a test builds every option with `presentTrips` and compares the totals.
- **Only packages presentTrips would accept.** Each candidate pair goes through `validateItinerary`, so a hotel searched
  for the wrong number of guests or a flight for other dates is never suggested; a broken preference is allowed but
  listed in `relaxes`, with the same rules as the validator (`brokenPreferences()`, shared).
- **"Keep the most of the trip".** Among fitting options, the one closest to the budget wins. In the agent test this
  picked the $105 Lakeside Motel over the Pike Place Inn I had expected, because the inn didn't fit. The test was
  wrong, not the tool.
- Changes that need a new search (other dates, a nearby airport) can't be listed; the over-budget-revision skill (052)
  covers when to search again. Recording what changed (`revisions[]`) and a round limit come in 053.
- Not tested with the real model yet (no tokens spent).

Files: `mcp-server/lib/budgetGap.ts`, `mcp-server/tools/budgetGap.ts`, `mcp-server/lib/trips.ts`,
`mcp-server/lib/validateItinerary.ts`, `mcp-server/createServer.ts`, `agent/runAgent.ts`, `agent/systemPrompt.ts`,
`lib/tripDetail.ts`, `mcp-server/test-budget-gap.ts`, `mcp-server/test-client.ts`, `agent/test-agent.ts`,
`lib/test-results.ts`, `package.json`.

## Issue 051: Add the skills loader and the loadSkill tool

**What.** Skills are instruction files the agent reads only when they apply: `skills/<name>/SKILL.md`, with a
frontmatter `name` and one-line `description`, then the instructions. The system prompt gets a "Skills" section with
just the names and descriptions (left out when there are none). A new tool, `loadSkill(name)`, returns the
instructions as plain text. Rules: an unknown name is an error listing the skills; loading the same skill again says
"already loaded above" and doesn't count; at most 3 different skills per search. The agent steps read "Loaded skill
over-budget-revision", and the trip page lists "Skills used", read from the run's saved steps.

**Why.** The professor's second ask (integrate new skills), as the brief designed it: guidance for specific
situations (over budget, planning activities, choosing a hotel) without sending all of it on every step.

**Tricky.**
- **Skills are data, not code.** The loader rejects a skill whose name doesn't match its folder, whose description is
  missing or long, whose instructions are over 600 words, or that contains a price (the same pattern that keeps prices
  out of `reason`), so a skill can't tell the model to compute or invent one. A test runs every real skill in
  `skills/` through it, so 052, 055 and 056 are checked when they land.
- **Why a limit.** A loaded skill stays in the conversation and is re-sent on every later step, so each costs tokens
  for the rest of the run. Three covers the three planned skills.
- **`itinerary-format` stays in the system prompt.** The answer format is needed on every run; as a skill, a run that
  skipped loading it would answer in the wrong format.
- A frontmatter parser of a few lines instead of a YAML dependency: two fields are all a skill has.
- No real skill ships in this issue, so nothing on screen changes yet; the loader is tested with temporary skill
  folders and a stand-in model that loads one. The `skills/` folder must be bundled in the deployed build (Issue 062).

Files: `mcp-server/lib/skills.ts`, `mcp-server/tools/loadSkill.ts`, `mcp-server/lib/results.ts`,
`mcp-server/lib/runContext.ts`, `mcp-server/createServer.ts`, `mcp-server/tools/presentTrips.ts`, `agent/runAgent.ts`,
`agent/systemPrompt.ts`, `lib/tripDetail.ts`, `app/results/[runId]/[tripId]/page.tsx`, `mcp-server/test-skills.ts`,
`mcp-server/test-client.ts`, `agent/test-agent.ts`, `lib/test-results.ts`, `package.json`.

## Issue 052: Write the over-budget-revision skill

**What.** The first real skill, `skills/over-budget-revision/SKILL.md` (543 words, no prices). When `presentTrips`
shows no trip within budget, it tells the agent to call `budgetGap` first, then go down a ladder and stop at the first
rung that fits: an option that relaxes nothing; one that relaxes a single preference by the smallest step (nonstop to
1 stop, never straight to 2) with `relaxedPreference` set; dropping the activities only if the user didn't ask for
sights; and at most one round of new searches (another airport for the city, or dates a day or two off only when the
user's dates were flexible). It never relaxes two preferences at once or changes the travelers, budget or
destination; it keeps the preferred trip as a second option; and it stops after two rounds, presenting
`cheapestPossible` and the gap. It ends with a worked example. The prompt's step 6 shrank to "load the
over-budget-revision skill and follow it", so the guidance is sent only on over-budget runs. A new seed run (`…0011`)
shows it end to end.

**Why.** The baseline's one real failure: with "nonstop" and a tight budget, the agent kept the nonstop over budget
instead of relaxing to 1 stop. The skill turns the brief's ladder into instructions, and `budgetGap` (050) supplies
the numbers.

**Tricky.**
- **Names in a skill can go stale.** A new check reads every name a skill puts in backticks and fails unless it is a
  tool the agent has or a field of `presentTrips` or `budgetGap` (`GAP_FIELDS`, typed against the result, so renaming a
  field breaks the build). A rename can't silently leave a skill pointing at nothing.
- **Seed 11 follows the tool, not my guess.** The scripted run first used placeholder ids; running it showed
  `budgetGap`'s first option was the 1-stop Delta with the Airport Express Inn (the fitting package that keeps the
  most of the budget), and the seed takes exactly that, as the skill says.
- **Possible tuning.** "Keep the most of the trip" prefers the highest total that fits, which here picks an inn by the
  airport over a hostel in Capitol Hill that's cheaper. Good for "keep the trip close to what was asked", less good
  for location. Worth revisiting with `hotel-choice` (056).
- **Not tested with the real model** (this network can't reach the gateway). Whether the agent loads the skill on its
  own is what the `relax-one-step` evaluation case measures; the two-round limit is only text until Issue 053
  enforces it.

Files: `skills/over-budget-revision/SKILL.md`, `agent/systemPrompt.ts`, `agent/runAgent.ts`,
`mcp-server/lib/budgetGap.ts`, `mcp-server/test-skills.ts`, `agent/test-agent.ts`, `scripts/seed-runs.ts`.

## Issue 053: Add the over-budget revision loop and record revisions

**What.** The two-round limit that 052 wrote into the skill is now enforced by the server, and every round is saved.
A round starts when `budgetGap` runs on a trip that is over budget and ends at the next `presentTrips` call that
succeeds. `budgetGap`'s result now says which `round` it is and how many are left (`roundsLeft`); a third round is
refused with an error naming the cheapest package, its total and how far over budget it is, so the agent can still
finish properly. When `presentTrips` ends a round, the server records a revision: the trip before and after (ids,
total, within budget, how far over), the saving, what changed in words ("flight: nonstop → 1 stop (Delta); hotel: Pike
Place Inn → Airport Express Inn") and the preference relaxed, if any. The model also gets `revision: { round, changes }`
back. Revisions are returned by the agent, saved on the run (`revisions`), and passed to the pages for 054. New seed
run `…0012` ($800, "nonstop") uses both rounds and has its third refused; seed `…0011` now carries its one revision.

**Why.** The brief asks for a revision loop that stops: an agent left to itself could keep calling `budgetGap` and
`presentTrips` and spend steps without getting closer. Saving the rounds as data means "What changed" on the trip page
(054) reads the server's record, not the model's prose.

**Tricky.**
- **What counts as a round.** Asking `budgetGap` twice before presenting is one round; asking about a trip that
  already fits starts none; a `presentTrips` that fails (a mistyped id) leaves the round open so the agent can fix the
  call. Rounds are per run, so a follow-up message ("make it cheaper") starts at zero.
- **The before and after come from the server.** The "before" is the trip `budgetGap` was asked about, kept from
  that call; the "after" is the best match `presentTrips` ranked first. Every number is a server total, and the change
  text reuses `budgetGap`'s wording, which has no prices.
- **Eval check, only where it means something.** A new `revisionRounds` check (1 to 2 rounds) is on
  `impossible-budget` only, marked as needing Issue 053. In `relax-one-step`, presenting the 1-stop trip straight away,
  without any round, is good reasoning, so requiring a round there would penalize it.
- **When nothing can fit,** `budgetGap` lists the cheapest package rather than the smallest step, so seed 12's second
  round goes from nonstop straight to 2 stops. That matches the skill ("present `cheapestPossible`"), but the 1-stop
  middle ground isn't offered in that case. Worth a look if the after-eval (057) shows it.
- **Still not tested with the real model** (the gateway can't be reached from this network).

Files: `mcp-server/lib/revisions.ts` (new), `mcp-server/lib/budgetGap.ts`, `mcp-server/lib/runContext.ts`,
`mcp-server/tools/budgetGap.ts`, `mcp-server/tools/presentTrips.ts`, `agent/runAgent.ts`, `agent/runStore.ts`,
`agent/runService.ts`, `skills/over-budget-revision/SKILL.md`, `scripts/eval-checks.ts`, `data/eval/cases.json`,
`scripts/seed-runs.ts`, tests in `mcp-server/test-revisions.ts` (new), `agent/test-agent.ts`, `scripts/test-eval.ts`,
and `package.json` (the new test in `npm run check`).

## Issue 054: Show "What changed" on the trip page and in the trace

**What.** The revisions 053 saves are now visible. The trip the last round led to gets a "What changed" card under the
relaxed-preference note: one step per round with what changed ("Hotel: Pike Place Inn → Capitol Hill Hostel", "Same
flight"), a "Relaxed: nonstop" badge when the round gave up a preference, the total before and after with how far over
budget each was, the saving, and where the trip ends up ("$19 under budget after 1 round", "Still $131 over budget
after 2 rounds"). The trip the rounds started from (shown again second, so the user sees the trade-off) gets one line:
"SmartTrip started from this trip and revised it to lower the total", linking to the revised trip. In the agent
steps, the `budgetGap` call that starts a round and the `presentTrips` call that ends it get a "Round 1" badge;
`budgetGap` reads "Round 1 of 2: over budget by $866; no option fits", the closing `presentTrips` adds "ends round 1:
…" with the change, and a refused third round reads "Revision limit reached (2 rounds): stopped revising".

**Why.** The professor asked to see the agent's reasoning, not just its answer. The card shows the over-budget
loop as steps a user can follow, and every amount in it is a saved server total, never the model's text.

**Tricky.**
- **Which trip gets the card.** Trip ids are reassigned each time `presentTrips` ranks, so the card is matched by the
  flight and hotel ids of the last round's "after", not by trip id. The same goes for the "started from" line.
- **Client-safe imports.** `lib/tripDetail.ts` is also used by a client component (return flights), so it imports
  only the revision *type* from the server code; importing the module would have pulled the server's search code into
  the browser bundle.
- **Older runs** have no `revisions` and no `round` in their tool results, so their pages and steps look exactly as
  before (checked on run `…0002`).

Files: `lib/tripDetail.ts` (`whatChanged`, `revisedInto`, `traceRound`, summaries), `components/trip/TripSections.tsx`
(`WhatChanged`, the round badge), `app/results/[runId]/[tripId]/page.tsx`, tests in `lib/test-results.ts`.

## Issue 055: Write the activity-planning skill

**What.** The second skill, `skills/activity-planning/SKILL.md` (569 words, no prices), and what it needs to work:
- **The skill.** Pick well-reviewed places that match what the user asked for; 2 to 3 places on a full day, at most 1
  on the arrival day (none after an evening landing) and on check-out day; leave midday and evening free for meals
  (there is no restaurant data, so no restaurant names); one area per day where possible; and an indoor place for
  rain on any day with a park or viewpoint. It ends with a worked Seattle example. The prompt's activities bullet now
  says to search, then load the skill.
- **Areas and categories.** `searchActivities` results now carry Google's own `categories` ("Art museum", "Park"),
  without the generic "Tourist attraction", and an `area` letter: places within about a mile of each other share one,
  worked out from the coordinates the model never sees. Letters are kept per destination for the whole run, so a
  second search labels nearby places the same way. In the saved Seattle search, Kerry Park and Chihuly Garden and
  Glass share an area, and the three downtown places share another.
- **`dayPlan` on `presentTrips`.** Optional per trip: `[{ date, activityIds (1 to 3, in visiting order),
  rainyDayId? }]`. The server checks it with the other plan checks (new code `DAY_PLAN`): dates inside the hotel stay,
  each date once, only the trip's own activities, each on exactly one day, at most 3 a day, and a rainy-day place from
  the same destination that isn't already on that day. Every problem comes back with a fix.
- **"Day by day" on the trip page.** When a trip has a plan, "Things to do" becomes "Day by day": each date with that
  day's weather (forecast or last year's), the places in order with their categories, and "If it rains: …", in bold
  with a "Rained last year" or "Rain likely" badge on wet days. Trips without a plan keep the plain list.
- **Seed `…0010`** now loads the skill and plans Dec 12 to 14 (both flights land in the evening): Kerry Park and
  Chihuly on Dec 12, the waterfront and the observatory on Dec 13, two parks on Dec 14 (it rained that day last year)
  with the Klondike Gold Rush museum for rain.
- **Eval:** a `bestMatchDayPlan` check on `see-the-sights` (a plan, at most 3 places a day), marked as needing 055.

**Why.** The brief asks for pacing, grouping by area, rainy-day alternatives and meal breaks. Grouping only works if
the model can tell which places are close, so the server works it out; and a plan shown on the page has to come from
saved fields, so it is a checked field on `presentTrips`, not prose.

**Real-model check (claude-haiku-4.5, about $0.10, 2026-12-10).** Both cases passed every check (10/10) under a
separate label, so the "before" baseline is untouched:
- `see-the-sights`: the model loaded `activity-planning` on its own and planned 4 days (1, 2, 2 and 1 places). Its
  first `presentTrips` had 7 day-plan problems (rainy-day places already on that day); it fixed them all on the retry.
  The plan isn't perfect: one day mixes two areas, and an outdoor day has no rainy-day place.
- `relax-one-step`, which failed in the baseline: the model loaded `over-budget-revision`, used `budgetGap`, chose the
  1-stop flight with `relaxedPreference` set, and the server recorded one revision round. This was its first real run.
- **Two problems found in the answer text.** It mentioned "area A" to the user, so the skill now says the letters are
  for planning only. And it called the cheapest trip ($1,251) "the best match", but the server's best match was the
  $1,986 nonstop. The pages show the server's numbers, but the answer's prose is wrong. Worth fixing before the
  after-eval (057).

**Tricky.**
- **Area letters across searches.** Letters are kept for the whole run, not per search, so two searches can't give
  two different places the same letter. A place near one already labeled joins its area; a far one gets the next
  unused letter.
- **Every activity on a day.** The server requires each of a trip's activities to be on exactly one day of its plan,
  so the "Day by day" list and the allowance never disagree about which places the trip includes.
- **Client-safe again.** The day view reuses the weather helpers already used by the weather strip, and imports only
  types from the server code.

Files: `skills/activity-planning/SKILL.md` (new), `mcp-server/lib/activityAreas.ts` (new),
`mcp-server/lib/activityProviders.ts`, `mcp-server/tools/searchActivities.ts`, `mcp-server/tools/presentTrips.ts`,
`mcp-server/lib/trips.ts`, `mcp-server/lib/validateItinerary.ts`, `agent/systemPrompt.ts`, `lib/tripDetail.ts`,
`components/trip/TripSections.tsx`, `app/results/[runId]/[tripId]/page.tsx`, `scripts/eval-checks.ts`,
`data/eval/cases.json`, `scripts/seed-runs.ts`, and tests in `mcp-server/test-activities.ts`,
`mcp-server/test-skills.ts`, `mcp-server/test-client.ts`, `agent/test-agent.ts`, `lib/test-results.ts`,
`scripts/test-eval.ts`.

## Issue 056: Write the hotel-choice skill

**What.** The third skill, `skills/hotel-choice/SKILL.md` (592 words, no prices), for choosing hotels from
`searchHotels`, which lists them cheapest first:
- **Read the fields as they are.** `rating` is the guests' score and `reviews` how many gave it; `tier` is the star
  class, and the two must not be mixed up. `milesToAirport` is a straight line, so the ride time in `notes` wins when
  Google gives one.
- **Trust ratings that many guests gave.** Good is 4.0 or more with 100 or more reviews; 3.5 to 3.9 is acceptable;
  below 3.5 only when nothing better fits, and the reason says so. Under about 50 reviews, the rating is uncertain.
- **Location versus price.** A location the user asked for is a requirement. With no preference, a much better rated
  hotel beats a slightly cheaper one. A hotel far from the airport has a longer ride, which the server adds to the
  total, so the agent lets `presentTrips` compare totals.
- **Fit the travelers.** A hostel only for cost-minded travelers who didn't ask for comfort, named as a hostel; the
  upscale tiers when they ask for comfort.
- **Different hotels for different reasons:** lowest-priced acceptable, best location, best rated. Reasons may quote
  the rating and review count, never a price. It ends with a worked example from the saved live Seattle search.
- **Wiring.** The prompt says to load it in the same turn as the searches whenever the user says anything about the
  hotel, so it costs no extra model turn and simple requests don't load it. `over-budget-revision` now says: when
  several cheaper hotels fit, choose between them as hotel-choice would, not just the first.
- **The skill check covers hotel fields.** `searchHotels` exports its field names (typed against the record), so every
  field the skill names in backticks is checked to exist.
- **Seed `…0013`** ("good reviews; we don't mind a hostel", 2 travelers, $1,500) uses the saved live hotels. It loads
  the skill with the searches, skips the two cheapest hotels (rated 2.7 and 2.6), and presents Green Tortoise Hostel
  (4.6 from 2,824 guests) and Best Motel (3.9 from 255). Best Motel has the cheaper room but the higher total: it is
  farther from the airport and the server adds the longer ride, which is exactly why the skill leaves totals to the
  server.
- **Eval:** two checks on `downtown-hotel`, marked as needing 056: the best match is rated at least 4.0, and the agent
  loaded hotel-choice.

**Fields the hotel results don't have** (the brief asked to name them, not invent them). Live hotels have no
`milesToDowntown` and no `area` (only the sample data has them), and no result says whether a room is private or a
dorm. The skill tells the agent to say a location wasn't checked rather than guess it from a name.

**Real-model check (claude-haiku-4.5, about $0.08, 2026-12-10).** Both cases passed every check (12/12) under a
separate label, so the "before" baseline is untouched:
- `downtown-hotel` (5/5): the model loaded hotel-choice on its own, right after the searches, and presented Pike Place
  Inn (4.2, 0.5 mi) and Downtown Grand (4.4, 0.2 mi), with reasons that quote rating and distance.
- `basic` (7/7): no hotel preference, so the skill wasn't loaded, as designed. But its best match was Capitol Hill
  Hostel ("shared dorm rooms") for two travelers who didn't ask for one, which is what the skill would have avoided.
  Loading the skill on every run would fix it, at the cost of about 800 extra prompt tokens per later step.

**Tricky.**
- **Left `budgetGap`'s ordering alone** (the note from 052). Ranking fitting options by rating would push a
  shared-dorm hostel ahead of an inn for a couple; the skill makes the agent choose between fitting hotels instead.
- **No location for live hotels, yet.** `data/ideas.json` already has city-centre coordinates for the popular
  destinations (`searchActivities` uses them for `milesFromCenter`), so live hotels could get a computed distance the
  same way. Not done here, because the approved plan added no fields; a small follow-up if wanted.

Files: `skills/hotel-choice/SKILL.md` (new), `skills/over-budget-revision/SKILL.md`, `agent/systemPrompt.ts`,
`mcp-server/tools/searchHotels.ts`, `scripts/eval-checks.ts`, `data/eval/cases.json`, `scripts/seed-runs.ts`, and
tests in `mcp-server/test-skills.ts`, `agent/test-agent.ts`, `scripts/test-eval.ts`.

## Issue 057: Run the evaluation after the reasoning work and publish before/after

**What.** The full evaluation (10 cases, claude-haiku-4.5, sample data, no SerpApi searches) was run again under the
label `after`, and `docs/eval-results.md` now opens with a before/after table:

| | Before (2026-12-08) | After, same checks | After, all checks |
|---|---|---|---|
| Cases fully passed | 8 of 10 | 10 of 10 | 9 of 10 |
| Checks | 39 of 43 | 43 of 43 | 47 of 48 |

- **Fixed since the baseline:** "relax to 1 stop" (it presented the over-budget nonstop and stopped) and "see the
  sights" (no activities searched). Both pass every check now, including the newer ones: the relaxed preference is
  recorded, one revision round is saved, and the sights come with a day plan.
- **Still failing:** "1 to 2 revision rounds recorded" on the impossible budget (New York, $1,200 for two).
- **Fair comparison.** Issues 053, 055 and 056 added 5 checks that the baseline never had, so the table scores the
  after run twice: on the baseline's own checks, and on all of them. Each summary can also carry a hand-written
  `note`, shown under its heading, which says what that run was.

**The first after run failed, so this issue includes a fix.** The first run (kept as `after-first`, 44 of 48)
failed "relax to 1 stop" and the impossible budget the same way. `presentTrips` showed nothing within the budget,
and the model answered at once, without loading `over-budget-revision` or calling `budgetGap`. It also made up
prices in its answer ("a 1-stop would total around $1,090 to $1,150", "cut hotel costs by $300"). The prompt's step
6 was the only thing pointing at the skill. Now the server says it too:
- **`nextStep` on `presentTrips`.** When no trip shown is within the budget, the result carries a `nextStep`: load
  the skill (or follow it, if loaded) and start with `budgetGap`, round N of 2, and never estimate prices. After both
  rounds it says to answer with the server's totals instead. It has no prices in it, and it is tested in
  `mcp-server/test-revisions.ts`.
- **After the fix** (the `after` run, 47 of 48), plus four extra runs of the two over-budget cases (kept out of the
  table, about 180k prompt tokens): "relax to 1 stop" passed 3 of 3. It loaded the skill, took `budgetGap`'s
  1-stop option, recorded "nonstop" as relaxed, and ended one round. The impossible budget missed the round check
  all 3 times. Twice the model followed `nextStep`, but `budgetGap` found nothing cheaper than the trip shown, so
  there was no revised trip to present and no round to close. Once it ignored `nextStep`.

**Left as found, on purpose.**
- **The impossible-budget check.** One could argue it's too strict when nothing cheaper exists. But changing a check
  after seeing the results would make the comparison worthless, so it stays, and this entry explains the failure.
- **The prose.** The evaluation never grades the agent's prose, and the prose still sometimes makes up a price or
  calls the wrong trip "the best match". The pages show only server numbers, so the user-visible damage is the
  answer text. Grading it, or checking dollar amounts in the answer against the server's totals, would be the next
  step.
- **`basic` picks a shared-dorm hostel for two travelers** who said nothing about hotels, because hotel-choice loads
  only on a hotel preference (056).

**Cost.** The after runs use more tokens: 396k prompt tokens against 224k before, because skills add their text
and over-budget runs take more steps. All of 057's model use (two full runs and four single cases) was about 920k
prompt and 35k completion tokens. That is roughly $1 at Haiku 4.5 list prices.

Files: `mcp-server/lib/revisions.ts` (`overBudgetNextStep`), `mcp-server/tools/presentTrips.ts`, `scripts/eval.ts`
(same-checks column, notes), `data/eval/summary-after.json`, `data/eval/summary-after-first.json`,
`docs/eval-results.md`, and tests in `mcp-server/test-revisions.ts`, `scripts/test-eval.ts`.

## Issue 058: Put the cache, usage counter and run store behind one storage interface

**What.** This is the first deployment guardrail. The three things the server keeps (the SerpApi cache, the monthly
SerpApi counter and the saved runs) now go through one small interface, `mcp-server/lib/storage.ts`, so Issue 063
can add Redis without touching their callers.
- **The interface.** `get` (null when missing or expired), `set` with an optional expiry in seconds, `increment`
  (atomic; the expiry is set when the counter is created, not moved by each increment) and `delete`. Keys are short
  names (letters, digits, `.`, `-`, `_`), so a key can never point outside its folder.
- **Two stores.** The file store, the default, keeps one readable JSON file per key: `data/cache` for the cache and
  counter, `data/runs` for runs, with the same file names as before. Each file holds the value with its expiry, and
  files written before this issue (bare values) still read and never expire. The memory store is for tests and is
  selected with `SMARTTRIP_STORAGE=memory`.
- **Cache.** Same keys, same 24-hour window, now also stored as an expiry. Identical searches made at the same time
  share one fetch and one count; before, three parallel identical searches made three paid calls.
- **Counter.** One key per month (`serpapi-usage-2026-12`), so a new month starts at zero by itself, and
  `monthlyUsage()` reads it without spending anything. Issue 059 will enforce the limit with it. The old `usage.json`
  held November's 15 calls and is no longer read; no live calls were made in December.
- **Runs.** A saved run expires 30 days after its last save (`SMARTTRIP_RUN_TTL_DAYS`; 0 keeps runs forever). Seeded
  runs are saved without an expiry. The run store no longer keeps its own in-memory copy: with several server
  instances, a copy could be stale. `deleteRun` replaces the seed script's direct file delete.

**Why.** The brief puts shared storage before the first deploy: on Vercel, each instance has its own temporary disk,
so the cache, the counter and the runs would be different on every instance. A small interface keeps the Redis issue
to one new store.

**Tricky.**
- **"Atomic" depends on the store.** The file store serializes increments within one process, and that holds across
  every store object made for the same folder. Two processes sharing a folder could still lose a count, which is fine
  locally. Redis `INCR` (063) is atomic across instances.
- **One fetch for identical searches is per process.** Two instances could still each make the same search once.
  Doing better needs a lock in Redis; noted for 063.
- **The brief also asks to cache mapped flight and hotel records rather than raw SerpApi responses** (to keep Redis
  entries small). Not done here: the cache is unchanged apart from its storage. It belongs with 063, where entry size
  matters.
- **Found on the way:** a type error in the 057 eval test (`npm run check` runs no type check), fixed here. `tsc` and
  `eslint` are clean.
- **Checked in the app:** seeded run `…0013` and its trip page, and `…0012`'s trip page, load from the new store, and
  so does `/api/run/<id>`.

Files: `mcp-server/lib/storage.ts` (new), `mcp-server/lib/serpapi.ts`, `agent/runStore.ts`, `scripts/seed-runs.ts`,
`package.json`, and tests in `mcp-server/test-storage.ts` (new: the same contract against both stores),
`mcp-server/test-serpapi.ts`, `agent/test-runs.ts`, `agent/test-returns.ts`, `scripts/test-eval.ts`.

## Issue 059: Enforce the monthly SerpApi limit, a run deadline and token limits

**What.** These are the limits on what one search can spend. They live in one file, `mcp-server/lib/limits.ts`;
each has an environment variable and a default:

| Variable | Default | Limits |
|---|---|---|
| `SERPAPI_MONTHLY_LIMIT` | 250 | Live SerpApi searches per calendar month (the free plan's quota) |
| `AGENT_DEADLINE_SECONDS` | 120 | Wall-clock time for one run |
| `AGENT_MAX_COMPLETION_TOKENS` | 4000 | Tokens the model may write in one call (`max_tokens`) |
| `AGENT_MAX_RUN_TOKENS` | 250000 | Prompt plus completion tokens for one run |
| `AGENT_MAX_CONVERSATION_TURNS` | 8 | User messages in one conversation (7 refines) |
| `AGENT_MAX_CONVERSATION_CHARS` | 80000 | Size of the conversation a refine continues |

The defaults come from the "after" evaluation. The longest run there took 31 seconds and 90k prompt tokens, wrote
at most about 1k tokens in one call, and kept at most 18k characters of conversation. A value that isn't a whole
number above 0 is a configuration error, not a silent fallback.
- **Monthly SerpApi limit (review finding #5).** Each live search first reserves a slot on the month's counter
  (Issue 058), and a slot over the limit is refused before any request is made. So five parallel searches with 3
  slots left make exactly 3 requests. Cached searches still work past the limit. If the counter itself can't be
  saved, the search still goes ahead and the failure is logged, as before. The SerpApi plan's own quota is the
  backstop.
- **Run deadline.** One `AbortController` per run. When the deadline passes, a model call in progress is aborted, a
  live search in progress stops waiting, no new search starts, and the run ends as "stopped early". Trips it had
  already chosen are shown, marked unconfirmed.
- **Token limits.** Every model call sends `max_tokens`. Before each call, the run checks its token budget, so it can
  go over by at most one call.
- **Conversation length (review finding #9).** Every refine re-sends the whole conversation, so a refine past 7, or
  past 80,000 characters, is refused before any model call with "Start a new search to keep going". SmartTrip's own
  reminders to the model don't count as turns.
- **Why a run stopped.** Runs now save a `stopReason` (`steps`, `deadline` or `tokens`), and a run that stopped
  without trips says which limit it hit ("It ran out of time before choosing trips"). Older runs read as `steps`.

**Real-model check (about $0.03).** One evaluation case (`airport-alias`, 3/3) confirms the course gateway accepts
`max_tokens` with claude-haiku-4.5. Without it, every live run would fail. It ran under a separate label.

**Tricky.**
- **The counter can pass the limit; the plan can't.** A refused search has already reserved its slot, so after the
  limit the counter counts attempts, not searches made. That is the price of refusing before the request rather
  than after.
- **The deadline doesn't interrupt a tool mid-way.** Local tools are fast, and live searches listen to the deadline.
  The agent loop checks it before each model call. The platform's own time limit (`maxDuration`, Issue 062) must be
  set above `AGENT_DEADLINE_SECONDS`, so the run can still save itself.
- **The per-run SerpApi cap (12) is unchanged.** It already existed, and a search the monthly limit refuses doesn't
  count against it.

Files: `mcp-server/lib/limits.ts` (new), `mcp-server/lib/serpapi.ts`, `mcp-server/lib/runContext.ts`,
`agent/runAgent.ts`, `agent/runService.ts`, `agent/runStore.ts`, `components/results/RunStatusView.tsx`, and tests
in `mcp-server/test-serpapi.ts`, `agent/test-agent.ts`, `agent/test-runs.ts`.

## Issue 060: Require an access code for live searches

**What.** Anything that spends money now needs a shared access code: starting a search or a refine (model tokens
and SerpApi searches), and a live return-flight lookup (a SerpApi search). Opening a saved search, a trip page, the
calendar export, and saved or sample return flights stay open to everyone.
- **The code and the cookie.** The code is `SMARTTRIP_ACCESS_CODE`. A correct code sets a signed, httpOnly cookie
  (`SameSite=Lax`, `Secure` in production, 7 days) with a random session id, which 061's per-session caps will use.
  The signing key comes from `SMARTTRIP_SESSION_SECRET` (at least 32 characters) and the code together, so changing
  the code signs every browser out.
- **Fails closed.** With no code set, `next dev` stays open, so development, tests, seeds and the evaluation work as
  before. A production server with no code, or with a short secret, has live search off and logs why. A missing
  setting on Vercel can't leave searches open.
- **Two checks, one function.** `proxy.ts` (Next 16's new name for Middleware) refuses `POST /api/run` without a
  valid session, and the route checks again itself, since the Next docs call Proxy an optimistic check. The
  return-flight route checks inside, after loading the run, because only a lookup for a live (SerpApi) flight with
  nothing saved spends anything. The run route also accepts only `Content-Type: application/json`, so a form on
  another site can't start a search.
- **`/api/access`.** `GET` tells the page this browser's state (open, locked, unlocked or off). `POST { code }`
  checks the code in constant time and sets the cookie. `DELETE` signs out. Wrong codes are limited to 5 per
  address per 15 minutes; the address is stored only as a hash, in a new `counters` storage area (`data/counters`
  locally) that 061 will reuse.
- **On the page.** A locked landing page shows an "Access code" form above the search box, with Search disabled. The
  server reads the cookie when it renders the page, so the form is there from the first paint, not after a fetch. If
  a session ends mid-visit, a refused search, refine or return-flight lookup shows the same form in place of the
  error, and unlocking retries the action. Once unlocked, the header shows "Live search on" with a Lock button.

**Checked.**
- **Tests:** `lib/test-access.ts` (37 checks) signs and verifies sessions: edited, expired and wrongly signed
  cookies are refused, and a new code signs old cookies out. It covers the open, off and locked settings, and calls
  the proxy and all three routes as functions. Every request that gets through the gate is one that stops before
  any model call.
- **Live:** a dev server with a throwaway code. `/api/run` without the cookie gave 401. A wrong code gave "4 tries
  left". The right code set the cookie, after which the run route went on to check the request (415 for text, 400
  for an empty message). The landing page showed the form without the cookie and not with it. Screenshots were
  taken light, dark and phone.
- No model calls or SerpApi searches were spent.

**Tricky.**
- **Return flights aren't locked across the board.** Locking the whole route would put the code form on every shared
  trip page whose return flights are saved or come from sample data, though those cost nothing. So the proxy covers
  only `/api/run`, and the return route decides from the run.
- **`Date.now()` during prerendering.** Next 16 refuses it, and checking the session's expiry needs it, so the
  landing page's search box now renders per request, behind a skeleton of the same height (the idea cards already
  did).
- **Not covered by the screenshots:** the header chip and the "refused" form appear only after the page hydrates,
  which headless screenshots don't capture. Their logic is tested, and the routes were checked with curl.

**For the deploy (066):** set `SMARTTRIP_ACCESS_CODE` and `SMARTTRIP_SESSION_SECRET` (for example from
`openssl rand -base64 32`) in Vercel. To try it locally, put both in `.env.local`.

Files: `lib/access.ts`, `lib/accessAttempts.ts`, `app/api/access/route.ts`, `proxy.ts`,
`components/access/AccessProvider.tsx`, `components/access/AccessCodeForm.tsx`, `components/access/AccessChip.tsx`
(all new), `app/api/run/route.ts`, `app/api/run/[runId]/trips/[tripId]/return/route.ts`, `app/layout.tsx`,
`app/page.tsx`, `components/SiteHeader.tsx`, `components/search/SearchBox.tsx`, `components/search/useRunner.ts`,
`components/results/RefineControls.tsx`, `components/trip/ReturnFlights.tsx`, `lib/runClient.ts`,
`mcp-server/lib/storage.ts`, `.gitignore`, `package.json`, and tests in `lib/test-access.ts` (new).

## Issue 061: Add per-IP, per-session and daily caps

**What.** These are site-wide caps, so the worst day is small and known. A cap that's reached answers "Demo limit
reached: …", says when to try again, and makes no paid call. Every cap is an environment variable, so 067 can test
them on the deployed site with a cap of 2.

| Variable | Default | Caps |
|---|---|---|
| `CAP_RUNS_PER_IP_HOUR` | 10 | Searches, refines and answers from one IP address per clock hour |
| `CAP_RUNS_PER_SESSION_DAY` | 30 | The same, per access-code session (the cookie's random id from 060) |
| `CAP_RUNS_PER_DAY` | 100 | All searches on the site per day |
| `CAP_SERPAPI_PER_DAY` | 40 | Live SerpApi searches per day, from runs and return-flight lookups alike |
| `CAP_TOKENS_PER_DAY` | 4,000,000 | Model tokens per day, roughly $4–5 at Haiku 4.5 prices |

Days are UTC days, so they reset at 2 pm Hawaii time.
- **Run caps** (`agent/runCaps.ts`) are checked by the run route after the access code and the cheap input checks,
  so a mistyped request doesn't use one up. Each count is reserved first and then compared, so parallel requests
  can't slip past: 20 at once against a cap of 5 lets exactly 5 through. The narrowest cap is reserved first (the
  address, then the session, then the site), so one busy address fills its own hourly cap without using up the
  site's searches. Addresses and session ids are stored only as hashes, in the `counters` storage area.
- **The day's tokens** are read before a run starts, and each finished run adds what it used (`increment` now takes
  an amount, ready for Redis `INCRBY`). A run already going finishes, so the budget can be passed by at most the
  runs in progress, each limited to 250k tokens by 059.
- **The daily SerpApi cap** sits next to the monthly limit in the SerpApi helper. It is checked first, so a refused
  search doesn't also use a monthly slot.
- **Failed return-flight lookups are remembered for 10 minutes.** Before, a failure wasn't saved, so pressing "Show
  return flights" again, or a script repeating the POST, spent another search. Now the same answer comes back with
  no request, and a retry works after 10 minutes.
- **If the counters can't be read, nothing is spent.** The run route answers 503 "Live search is unavailable right
  now" and logs why. The SerpApi counters still let a search through if they fail, as before (058). If storage is
  down, the run route has already refused.

**Checked.**
- **Tests:** `lib/test-caps.ts` (19 checks) runs on a fixed clock with temporary counters: each cap refuses past its
  limit and resets with its hour or day, nothing overshoots in parallel, addresses are hashed, and the run route
  answers 429 when full and 503 when the counters fail, both before any model call. A scripted run's tokens are
  added. The SerpApi tests now cover the daily cap, the return-flight tests cover the remembered failure, and the
  storage tests cover increment amounts.
- **Live:** a dev server with `CAP_RUNS_PER_IP_HOUR=2` and the model pointed at a closed local port, so nothing was
  spent. Two searches went through (and failed to reach the model), the third got 429 with "Try again in 48
  minutes", and a second address still got through.

**Tricky.**
- **A refused request keeps its reserved slot**, so the counters count attempts, not searches made. Hammering a cap
  keeps it closed until it resets; it never lets more through.
- **The address comes from `x-forwarded-for`.** Vercel sets it, so it's reliable there; locally anyone could fake
  it. The session and site caps don't depend on it.
- **The concurrency test made 60 return lookups at once**, more than the new daily SerpApi cap. It now raises that
  cap for itself; the cap was right to refuse them.

Files: `agent/runCaps.ts` (new), `app/api/run/route.ts`, `agent/runService.ts`, `agent/runReturns.ts`,
`mcp-server/lib/limits.ts`, `mcp-server/lib/serpapi.ts`, `mcp-server/lib/storage.ts`, `package.json`, and tests in
`lib/test-caps.ts` (new), `mcp-server/test-serpapi.ts`, `mcp-server/test-storage.ts`, `agent/test-returns.ts`.

## Issue 062: Make the server safe to deploy (time zone, data files, project root, time limit)

**What.** This fixes the things that work on a laptop but break, or leak, on a host.
- **Today is the visitor's today** (review finding #10). The browser sends its time zone with every search and
  refine, and the server works out "today" in it, for the model's dates ("next weekend") and for weather's forecast
  or last-year split. A missing or unknown time zone falls back to `SMARTTRIP_TIME_ZONE`, then the server's own.
  Before, a UTC host planned a Honolulu evening search as if it were already tomorrow.
- **The build ships the data it needs and nothing private.** The old build put everything in `data/` into the run
  route: the local cache, eval results and saved runs with people's conversations. Turbopack also warned that the
  skills loader, which reads a folder it works out at run time, made it trace the whole project (docs, scripts,
  tests). Now `next.config.ts` lists what
  ships (airports, ideas, sample flights and hotels, fixtures, skills, the answer format) and what never does
  (`data/cache`, `runs`, `counters`, `eval`, `raw`, `.env*`), and the skills loader is left out of tracing. The run
  route went from the whole project to 135 files. `npm run check:trace` checks a build: no private files, no docs,
  scripts or tests, and every data file present.
- **The project folder is found wherever the server starts.** In the server bundle `import.meta.dirname` is empty,
  so a server started from another folder couldn't find `data/`. It now uses `import.meta.url`, which the bundle
  sets to the real source path, then `process.cwd()`. `SMARTTRIP_ROOT` overrides both. If none has
  `data/ideas.json`, the error names every place tried.
- **The time limit fits the host.** The run route sets `maxDuration = 180`, and `AGENT_DEADLINE_SECONDS` (default
  120) may be at most 150, leaving 30 seconds to save the run.
- **No raw errors on the deployed site.** In production, a model failure shows "The trip planner isn't available
  right now" and the detail (key names, `.env.local`, gateway budget) goes to the server log. Failed steps in "How
  SmartTrip planned this" and `/api/run/<id>`, run errors, and return-flight errors that name an environment
  variable, an env file, a server path or a stack frame show a plain message instead. Development still shows
  everything.
- **Live providers stay off unless set:** flights, hotels and activities default to sample data, now with a test.

**Checked.**
- **Tests:** `agent/test-deploy.ts` (34 checks). It covers:
  - the same moment is Dec 10 in Honolulu and Dec 11 in UTC;
  - two runs from time zones 25 hours apart tell the model different dates;
  - junk time zones fall back;
  - `SMARTTRIP_ROOT` wins;
  - the route's `maxDuration` matches the limit, and a 151-second deadline is refused;
  - every shipped data file exists and none is private;
  - internal messages are hidden in production and kept in development, for run errors, saved traces and a model
    failure's stream.
- **Build:** `npm run build` has no warnings, and `npm run check:trace` passes for all 13 traces.
- **Live:** `next start` run from a scratch folder, not the project, with a throwaway access code and the model
  pointed at a closed local port, so nothing was spent. The search reached the model step, and the browser got only
  "The trip planner isn't available right now". The server log had "Can't reach course LLM gateway". The saved run
  at `/api/run/<id>` showed the plain message.

**Tricky.**
- **Turbopack drops `import.meta.dirname`** but keeps `import.meta.url`, which it builds at run time from wherever
  the build sits. That is why the old fallback to `process.cwd()` existed, and why it failed from another folder.
- **`package.json`, `package-lock.json` and `tsconfig.json`** still ship with routes that use storage. They are
  public, so the trace check allows them.
- **Where things are stored on the host is 063.** Vercel can only write to `/tmp`, so until Redis the caps fail closed
  (503) there.

Files: `mcp-server/lib/today.ts` (new), `mcp-server/lib/publicText.ts` (new), `scripts/check-trace.ts` (new),
`next.config.ts`, `mcp-server/lib/projectRoot.ts`, `mcp-server/lib/limits.ts`, `mcp-server/lib/skills.ts`,
`app/api/run/route.ts`, `agent/runService.ts`, `agent/runStore.ts`, `agent/runReturns.ts`, `agent/systemPrompt.ts`,
`lib/runClient.ts`, `mcp-server/tools/getWeather.ts`, `mcp-server/tools/presentTrips.ts`, `package.json`, and
`agent/test-deploy.ts` (new).

## Issue 063: Add Redis storage for the deployed site

**What.** This is the third kind of storage, behind the same four calls as files and memory (`get`, `set` with an
expiry, `increment`, `delete`). Vercel can only write to `/tmp`, and each request may land on a different server, so
the deployed site keeps the cache, saved runs and counters in one shared Upstash Redis database.
- **Plain `fetch` to Upstash's REST API**, with no new package. Each call is one HTTPS request, which suits
  serverless functions that can't keep a connection open. Keys are `smarttrip:<area>:<key>`, values are JSON text,
  and expiry is Redis's own. `SMARTTRIP_REDIS_PREFIX` lets two setups share one database.
- **Counts are atomic across servers.** One small Lua script adds to the count and, when the counter is new, sets
  its expiry, both in one step on the Redis server. The file store could only promise this within one process.
- **Choosing the storage.** `SMARTTRIP_STORAGE` can be `file`, `memory` or `redis`. When it's unset, Redis is used
  on Vercel when its credentials are there (Vercel's `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or Upstash's own
  names), and files everywhere else. Redis credentials in `.env.local` never move local development or tests onto the
  real database unless `SMARTTRIP_STORAGE=redis` says so. On Vercel without Redis, the log says to connect the
  database.
- **Failures are safe and never show the token.** Each request has a 5-second limit. If Redis is down:
  - searches are refused (503), as 061 set up;
  - the access-code route now also refuses (503) instead of crashing, so wrong guesses can't go uncounted;
  - SerpApi counters still let a search through, as before;
  - a run that can't be read shows "not found".
- **`npm run storage:check`** does a write, a read, counts (20 at once) and a delete against the configured
  storage (`-- --redis` for Redis), under throwaway keys that expire within a minute. It reports only which kind it
  used. It's the first check after a deploy.

**Checked.**
- **Tests:** the storage contract (expiry, copies, 25 parallel increments, amounts, bad keys) now also runs against
  Redis, through a fake Upstash endpoint on the test's clock. Redis-only checks cover:
  - the key layout and prefix;
  - `SET … EX` and the one-step increment;
  - a non-JSON value, a refused token, an unreachable server, a hang and a 502, none of which shows the token;
  - which storage is chosen in seven situations.

  The cap and access tests check the 503s with Redis unreachable. That's 87 storage checks, up from 50.
- **Live:** you created a free Upstash database through Vercel's Storage tab, without a project. `npm run
  storage:check -- --redis` against it worked: write, read, count, 20 counts at once (exactly 1 to 20) and delete,
  each 150–900 ms from Hawaii to US East.

**Tricky.**
- **`AbortSignal.timeout` doesn't keep Node running.** In the hang test nothing else did, so the test process
  quit mid-await (exit code 13). A real request's socket keeps it alive. The test now holds the process open for
  that one check.
- **Credentials alone don't choose Redis locally.** This was a change from the plan: `next dev` loads `.env.local`,
  so "Redis when credentials exist" would have pointed development, and maybe tests, at the real database.

Files: `mcp-server/lib/storage.ts`, `app/api/access/route.ts`, `scripts/storage-check.ts` (new), `package.json`, and
tests in `mcp-server/test-storage.ts`, `lib/test-caps.ts`, `lib/test-access.ts`.

## Issue 064: Add the snapshot script for saved suggested trips

**What.** `npm run snapshot` runs idea cards' searches once, live, and saves each finished run as
`data/snapshots/<airport>.json`. That folder is in the repo and ships with the build, so anyone can open a snapshot at
`/results/<id>` with no live calls and no shared storage. 065 links the landing-page cards to them.
- **Dates four weeks out.** Each card's sentence keeps its travelers, length and budget. Its vague dates ("6 nights
  in mid-February", "next month") become concrete ones 28 days ahead ("6 nights, Jan 7 to Jan 13, 2027"), from
  Honolulu, on Honolulu's "today".
- **Which cards.** By default, the cards the landing page shows this month that are in season when the trip leaves.
  In December that's Cancún, San Diego, Phoenix, Salt Lake City and Los Angeles. New York is skipped because it's
  only in season in December. `--only CUN,SAN` picks cards by hand.
- **Asks before spending.** The script prints each card's sentence, the estimated SerpApi searches (3 a card:
  flights, hotels, the best match's return flights; 5 at most), this month's and today's usage so far, and the model.
  Then it asks, or needs `--yes`. Live flights and hotels are on only inside the script, at most 4 searches a run.
- **What's saved.** The card, when, from where, the sentence searched and the dates, plus the run as `publicRun`
  gives it: no conversation, no stored results, no departure tokens. Tokens are also removed from the steps' results.
  The best match's return flights are saved with it. Before writing, the file is scanned, and refused if it holds a
  departure or booking token, `api_key`, a SerpApi URL, or the SerpApi or model key.
- **Read-only.** `getRun` checks the bundled snapshots before storage. Saving, updating and deleting a snapshot is
  refused or does nothing.
  - Return flights: the best match's saved ones are served. Other trips answer "Run a live search to see them",
    with no lookup and no code needed.
  - Refining a snapshot answers 400 for now; 065 decides how it works.

**Checked.**
- **Tests:** `agent/test-snapshots.ts` (25 checks). It covers:
  - the date rewrite for every card, including "next month" and a trip across New Year;
  - December's choice of cards;
  - the secret scan;
  - a full capture with a scripted model and the saved Seattle searches;
  - a run that asks a question is not saved, and neither is one that would publish a key;
  - tokens in a step's result are removed;
  - a broken file is skipped;
  - the read-only rules;
  - the return route's two answers, with no fetch and no code.
- **Build:** `check:trace` confirms `data/snapshots` ships.
- **Dry run:** `npm run snapshot` printed the 5 cards and "about 15 live searches, at most 25; used so far: 0 of 250
  this month", then stopped without spending.
- **Live capture (Dec 10):** all 5 were saved, using exactly 15 SerpApi searches (15 of 250 this month) and about 155k
  tokens on claude-haiku-4.5 via the course gateway. Each has 3 trips, all within budget, and the best match's return
  flights. Each answer's total matches the best match's computed total. The secret scan found nothing in any file
  (18–22 KB each). The Cancún results and trip pages render from the snapshot with the dev server, return flights
  included.

  | Card | Search | Best match |
  |---|---|---|
  | CUN | 2 people, Jan 7–13, $3,000 | $1,917, 1 stop via YVR, Hotel Santa María (3.9) |
  | SAN | 1 person, Jan 7–11, $1,400 | $579, nonstop, California Dreams Hostel (4.6) |
  | PHX | 2 people, Jan 7–12, $2,200 | $1,299, nonstop, Super 8 Phoenix West (2.9) |
  | SLC | 2 people, Jan 7–12, $2,600 | $1,387.50, 2 stops, Clarion Inn Airport (3.1) |
  | LAX | 2 people, Jan 7–11, $1,800 | $972.50, 1 stop via SLC, Modern HomeStay (2.8) |

**Tricky.**
- **A snapshot keeps no conversation,** as the brief asks, so refining one can't simply continue it. That's why it
  waits for 065.
- **Snapshots go stale.** The capture date is in each file for 065's "Saved search from …" label, and rerunning the
  script replaces them (068's runbook). Until 065, the badges say "Live", then "Cached … ago", from each search's
  fetch time.
- **What the model wrote.** The best matches for Phoenix and Los Angeles are the cheapest, low-rated hotels (2.9 and
  2.8): no card mentions hotels, so the hotel-choice skill didn't load. That's the open "load hotel-choice on every
  run?" question. One reason is wrong: Salt Lake City's second trip says "nonstop through LAX" for a 1-stop flight.
  The trip card shows the real stops, but the sentence is the model's.

Files: `agent/snapshots.ts` (new), `agent/snapshotStore.ts` (new), `scripts/snapshot.ts` (new),
`data/snapshots/README.md` (new), `agent/runStore.ts`, `agent/runReturns.ts`, `agent/runService.ts`,
`app/api/run/[runId]/trips/[tripId]/return/route.ts`, `next.config.ts`, `package.json`, and `agent/test-snapshots.ts`
(new).

## Issue 065: Open saved suggested trips from the landing page

**What.** The landing page's idea cards now open the saved suggested trips from 064, and those pages say plainly
that they're saved searches.
- **Cards.** A card with a snapshot links to its results page and adds a line such as "Saved search · Jan 7–13 from
  Honolulu · best match $1,917". A smaller "Use as my search" fills the search box as before. A card without a
  snapshot, or whose saved trip has already left, works as it always did. This month that's New York.
- **"Saved search from Dec 10, 2026".** A note at the top of a snapshot's results and trip pages says when it was
  searched and for which dates, that prices may have changed, and that changing it runs a live search, which needs an
  access code. The date is Honolulu's.
- **Badges.** Every flight, hotel and return-flight badge on a snapshot reads "Saved search", with the capture date in
  its tooltip, instead of "Live" or "Cached 3d ago". A snapshot never claims to be current.
- **Changing a snapshot.** A snapshot has no conversation, so a refine or chip edit starts a new live search. Its
  message is the snapshot's sentence plus "Change from that search: …", and it links back to the snapshot with
  "← Previous results". The refine box says "(runs a live search)". Without a code, the code form appears (060), and
  with live search off it says so. This replaces 064's temporary 400.
- **Return flights.** A snapshot trip whose returns weren't saved shows the "run a live search" note straight away,
  with no button.

**Checked.**
- **Tests:** `lib/test-saved.ts` (13 checks) and 3 new checks in `agent/test-snapshots.ts`. They cover:
  - which cards link (not a past trip, a card without a snapshot, or a card that isn't shown);
  - the card line, with cents kept;
  - the capture date in Honolulu's time zone;
  - the note's wording;
  - "Saved search" badges only for snapshots, while sample data still says so;
  - the committed snapshots load with their date;
  - a refine from a snapshot builds the combined message and links back.
- **Screenshots:** the landing page in light and dark, the Cancún snapshot's results page, and its second trip's page
  in dark mode (banner, "Saved search" badges, the return-flight note).
- **No spend:** a refine from a snapshot was tested with the scripted model only.

**Tricky.**
- **"Live" was wrong for a snapshot from minutes ago, and so was "Cached".** The data is a search's real result,
  but not today's, so snapshots get their own badge rule ahead of the cache and age rules.
- **A card can't be both a link and a button.** A snapshot card is a link with a separate small button beside it,
  never nested, so keyboard and screen-reader users get two clear actions.

Files: `lib/savedSearch.ts` (new), `components/results/SavedSearchNote.tsx` (new), `components/search/IdeaCards.tsx`,
`app/page.tsx`, `app/results/[runId]/page.tsx`, `app/results/[runId]/[tripId]/page.tsx`,
`components/results/RefineControls.tsx`, `components/trip/ReturnFlights.tsx`, `lib/freshness.ts`, `lib/tripRow.ts`,
`agent/runService.ts`, `agent/runStore.ts`, `agent/snapshotStore.ts`, `package.json`, and tests in `lib/test-saved.ts`
(new) and `agent/test-snapshots.ts`.

## Issue 066: Deploy to Vercel with live search off

**What.** Everything up to 065 goes to `main` and from there to Vercel. There is no access code, model key or
SerpApi key, so live search is off and nothing on the site can spend. Visitors get the landing page and the saved
suggested trips. The code part is small:
- **`npm run deploy:check -- <url>`** checks a deployed site without spending anything. Every request is a page
  load or one the server refuses. It checks:
  - Vercel's protection turns away a visit without the bypass secret;
  - the landing page's cards link to saved searches, and every snapshot opens as one;
  - a snapshot's saved return flights are served;
  - live search is off (`/api/access` says "off", a search gets 401, a code gets 403);
  - unknown ids show not found;
  - no response names a key, a secret or `.env.local`, and API errors show no paths or stack frames;
  - the security headers are sent.

  The bypass secret (`VERCEL_AUTOMATION_BYPASS_SECRET` in `.env.local`) is sent as a header and never printed.
  `--live` switches the expectations for 067.
- **Headers.** `X-Powered-By: Next.js` is no longer sent. Every response has `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY` and `Referrer-Policy: strict-origin-when-cross-origin`.

**Checked.**
- `npm run deploy:check` passed against a local production server set up like the deploy: no code, no keys, and
  sample providers. The protection check was skipped there.
- **Deployed (Dec 10):** `main` (`a628afa`) was imported into Vercel as one Next.js project at the repo root. All 21
  checks passed against the deployment, including the protection check, with the bypass secret.
  `storage:check -- --redis` passed against the Upstash database.

**Tricky.**
- **Vercel saw two apps.** `mcp-server/package.json` (only `{"type": "module"}`) looked like a second project. Only
  the root Next.js app was imported.
- **Vercel's protection redirects, not 401.** A visit without the secret gets a 302 to `vercel.com/sso-api`, so the
  check accepts a redirect there as refused.
- **Redis can't be seen from outside yet.** With live search off, nothing a visitor does touches storage, so 067's
  first live search is what shows the deployed site is using Redis.
- **An unknown results page answers 200, not 404.** The page shell streams before the run is looked up, so Next.js
  sends its not-found page inside a 200 with a `noindex` tag. The check accepts either.

## Issue 067: Test the caps on the deployed site, then turn on live search for code holders

**What.** Two phases on the production site. Phase A sets the access code, the session secret and a per-IP cap of 2,
with the model pointed at an address that can't answer, so the caps are tested with real requests but nothing is
spent. Phase B sets the real model, SerpApi and the demo's caps, then runs one real search.
- **`npm run caps:check -- <url>`** (11 checks): before the code live search is locked; the right code unlocks and
  sets an httpOnly, SameSite=Lax, Secure cookie; with it, searches 1 and 2 pass the caps and stop at the model with
  the plain "unavailable" message; search 3 is refused with 429 "Demo limit reached" (counted in Redis, so every
  server instance shares it); signing out locks again; wrong codes count down "N tries left" and then lock the
  address out, and while it's locked out even the right code is refused. It stops at once if a search doesn't start
  or reaches a real model. The code and the bypass secret come from `.env.local` and are never printed.
- **`deploy:check --live`** accepts a 429 for a wrong code while the address is locked out.
- **The final-demo documents** (in `docs/finalDemo/`): the user guide (now `README.md`, and including the
  deployment runbook planned as 068) and the software design document. The demo script stays
  local and is not committed.

**Checked (Dec 10, production site).**
- Phase A: `deploy:check --live` 21 of 21, `caps:check` 11 of 11.
- Phase B: `deploy:check --live` 21 of 21. The real search **timed out reaching the course gateway** (`Can't reach
  course LLM gateway (Request timed out.)` in the Vercel log; 0 model calls, no tokens or searches spent), while the
  gateway answered from home in 0.1 seconds. The gateway only accepts some networks, and Vercel's isn't one.
- Decision: the course deployment stays on saved searches with live search off; live searches for the demo run on the
  laptop with the gateway. A deployment with a reachable provider (OpenRouter, or a company's OpenAI-compatible
  endpoint) needs only its variables, no code change.

**Tricky.**
- **A cap variable that doesn't parse stops every search.** The first Phase A search got 503 "Live search is
  unavailable right now": `CAP_RUNS_PER_IP_HOUR` had a bad value, and the caps refuse to run on a setting they can't
  read. The Vercel log named it; caps:check now prints the status and message when a search doesn't start.
- **Earlier wrong guesses still count.** deploy:check's one wrong code was still in the 15-minute window, so the
  lockout came a guess early. The check now follows the server's own "tries left" count instead of assuming 5.
- **The lockout and the hourly cap block the next test run.** After caps:check, the address can't enter codes for 15
  minutes, and the hour's searches are used up, so a rerun waits for both.
- **Vercel can't reach the course gateway.** Nothing in the code or keys was wrong; the gateway drops connections from
  networks it doesn't accept, as it does on some Wi-Fi.
