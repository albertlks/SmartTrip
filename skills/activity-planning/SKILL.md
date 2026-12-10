---
name: activity-planning
description: Use when the user wants sights, activities or things to do, to choose places from searchActivities and plan them day by day with rainy-day alternatives.
---

# Activity planning

Turn the places from `searchActivities` into a plan a traveler could follow: a few good places a day, close
together, with an indoor backup for rain. Google Maps has no ticket prices; the server adds a daily allowance to the
trip's total. Never state or estimate what a place costs.

## 1. Pick the places

- Prefer places with many reviews and a high rating; `searchActivities` already lists the best first.
- Match what the user asked for: "museums" means museums, "outdoors" means parks and viewpoints. When they just
  want "the sights", mix kinds using each place's `categories` (an art museum, a park, a landmark).
- If the first search doesn't cover what they asked for, make one more search with a specific query ("museums",
  "parks"). Each search counts against the run's search limit.

## 2. Pace the days

- Plan 2 to 3 places on a full day, never more.
- The arrival day: at most 1 place, and none if the flight lands in the evening. The last day (check-out): at most 1
  place, near the hotel; the return flight's time isn't known yet.
- Leave the middle of the day free for lunch and the evening for dinner. There is no restaurant data, so don't name
  restaurants.

## 3. Group by area

Each place has an `area` letter; places with the same letter are within about a mile of each other. Put one area on
a day when you can, and list a day's places in a sensible visiting order. Two areas on one day are fine when one of
them has a single place. The letters are for planning only: never mention them to the user.

## 4. Plan for rain

For every day with an outdoor place (a park, viewpoint, scenic spot or garden), set `rainyDayId` to an indoor place
(a museum, aquarium, library or market, going by `categories`) that isn't already on that day, ideally in the same
area. The trip page shows it next to that day's weather.

## 5. Present it

In `presentTrips`, give the trip its places as `activityIds` and the days as `dayPlan`: one entry per day you plan,
each with its `date` (from check-in to check-out), its `activityIds` in visiting order, and an optional `rainyDayId`.
Every place in `activityIds` goes on exactly one day. Give the same places to each package for that destination
unless the hotels are far apart. The `reason` can mention the plan in words ("Three days of museums and parks around
Seattle Center"), with no prices.

## Example

The user: 2 travelers, Seattle Dec 11 to 15, "we want to see the sights". The flight lands at 3:30 PM.

1. `searchActivities` returns, among others: Space Needle, Chihuly Garden and Glass and the Museum of Pop Culture
   (area A), Pike Place Market, Seattle Aquarium and Olympic Sculpture Park (area B), and Discovery Park (area C).
2. The days:
   - Dec 11 (arrival): Pike Place Market only.
   - Dec 12: Space Needle, then Chihuly Garden and Glass (both area A); for rain, the Museum of Pop Culture.
   - Dec 13: Seattle Aquarium, then Olympic Sculpture Park (both area B); for rain, the Museum of Pop Culture.
   - Dec 14: Discovery Park (area C); for rain, the Museum of Pop Culture.
   - Dec 15: nothing; it's the flight home.
3. `presentTrips` gets those six places as `activityIds` and the four planned days as `dayPlan`.
