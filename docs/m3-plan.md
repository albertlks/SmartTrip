# SmartTrip M3: remaining issues (047 to 068)

Issues 036 to 046 are done (see `docs/shortDemo-issues.md`). The original issue-by-issue plan was never saved, so
these titles were rebuilt on 2026-12-08 from `docs/m3-planning-brief.md` and the numbers already fixed in
`docs/shortDemo-issues.md` (048 assumptions, 051 to 056 skills, 053 over-budget revision, 055 activity-planning,
058 to 068 deployment). Each issue still gets a detailed plan and approval before work starts.

"Serves" names the professor's ask from demo 2: tools, skills or reasoning.

## Tools, skills and reasoning

| Issue | Title | Serves |
|---|---|---|
| 047 | Export a trip as a calendar file (.ics) | tools |
| 048 | Record assumptions and relaxed preferences as fields on presentTrips | reasoning |
| 049 | Show assumptions and relaxed preferences on the trip page | reasoning |
| 050 | Add a budget-gap tool that works out which choices close the gap | tools, reasoning |
| 051 | Add the skills loader and the loadSkill tool | skills |
| 052 | Write the over-budget-revision skill | skills |
| 053 | Add the over-budget revision loop and record revisions | reasoning |
| 054 | Show "What changed" on the trip page and in the trace | reasoning |
| 055 | Write the activity-planning skill | skills |
| 056 | Write the hotel-choice skill | skills |
| 057 | Run the evaluation after the reasoning work and publish before/after | reasoning |

## Deployment

Order fixed by the brief: guardrails first (058 to 063), then saved trips (064, 065), then the first deploy with live
search off (066), and live search only after the caps are tested on the deployed site (067).

| Issue | Title | Before first deploy? |
|---|---|---|
| 058 | Put the cache, usage counter and run store behind one storage interface | yes |
| 059 | Enforce the monthly SerpApi limit, a run deadline and token limits | yes |
| 060 | Require an access code for live searches | yes |
| 061 | Add per-IP, per-session and daily caps | yes |
| 062 | Make the server safe to deploy (time zone, data files, project root, time limit) | yes |
| 063 | Add Redis storage for the deployed site | yes |
| 064 | Add the snapshot script for saved suggested trips | yes |
| 065 | Open saved suggested trips from the landing page | yes |
| 066 | Deploy to Vercel with live search off | (the deploy) |
| 067 | Test the caps on the deployed site, then turn on live search for code holders | after |
| 068 | Write the deployment runbook (`docs/deploy.md`) | after |

Provider-side limits are set by hand, not in code: a separate app key with its own spending cap from the gateway
portal's Apps page (to be made closer to 066), and the SerpApi plan limit.

## Cut line

The demo is Thursday 2026-12-10. If time is short, cut from the bottom of each table first. The smaller deployment
named in the brief (saved suggested trips plus the access code, live search off: 058, 060, 062, 064 to 066) is the
fallback for the deployment half.
