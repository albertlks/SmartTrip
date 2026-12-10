---
name: over-budget-revision
description: Use when presentTrips shows no trip within the budget, to find a cheaper package step by step and decide what to relax.
---

# Over-budget revision

The user's budget is a requirement, and so are their preferences. When nothing fits, give up as little as possible,
one step at a time, and say exactly what changed. The server computes every total; never add up prices yourself.

## 1. Ask the server first

Call `budgetGap`. It shows how far the best match is over budget and lists cheaper packages from your searches, each
with its server-computed total, whether it `fits`, and which preferences it `relaxes`. Its `options` are already in the
order to try.

## 2. Go down the ladder; stop at the first rung that fits

1. **Fits and relaxes nothing.** Usually a cheaper hotel with the same flight. Take the first such option, or if
   several fit, the hotel the hotel-choice skill would choose.
2. **Relaxes one preference, by the smallest step.** Nonstop becomes 1 stop, never straight to 2 stops. "Downtown"
   becomes a hotel a little farther out, not one by the airport. Set `relaxedPreference` on that trip to the preference
   exactly as recorded and how the trip differs, for example { "preference": "nonstop", "how": "1 stop via SFO" }.
3. **Drop the activities** (their daily allowance comes off the total), but only if the user didn't ask for sights
   or things to do.
4. **Search again, once, only if nothing in your results fits.**
   - Another airport for the destination: one of the other results `lookupAirport` gave for the city.
   - Dates a day or two earlier or later, but only if the user's dates were flexible ("mid-February", "a long
     weekend in March"). Never move exact dates the user gave; suggest it in your answer instead.
   - Each search counts against the run's search limit, so make at most one round of new searches.

Never relax two preferences at once, and never change the travelers, the budget or the destination.

## 3. Present the result

Call `presentTrips` again with the fitting package first. Keep the user's preferred trip as a second option, even
though it is over budget, so they can see the trade-off; the server ranks it after the ones that fit. Each `reason`
says what changed in words ("1 stop instead of nonstop, same hotel"), with no prices.

## 4. Know when to stop

A revision round is one `budgetGap` call and the `presentTrips` call that follows it. The server counts them: each
`budgetGap` result has its `round` and `roundsLeft`, and a third round is refused. After two rounds, stop. If still
nothing fits, present the cheapest package `budgetGap` found (`cheapestPossible`) first and, in your answer, say that
nothing fits and how far over budget it is, using the gap from the tool result.

## Example

The user: 2 travelers, Honolulu to Seattle, nonstop flights, a tight budget.

1. `presentTrips` shows the nonstop trip over budget.
2. `budgetGap` lists: a cheaper hotel with the same nonstop (still over budget), then a 1-stop flight with the cheaper
   hotel that fits and relaxes "nonstop", then a 2-stop flight that fits and relaxes "nonstop".
3. No option fits without relaxing anything, so take the 1-stop package (rung 2), not the 2-stop one, and set
   `relaxedPreference` to { "preference": "nonstop", "how": "1 stop" }.
4. Call `presentTrips` with the 1-stop package first and the nonstop trip second.
5. Answer: the best match fits the budget with one stop instead of nonstop; the nonstop is shown second, over budget.
