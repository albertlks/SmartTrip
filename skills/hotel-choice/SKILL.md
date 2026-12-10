---
name: hotel-choice
description: Use when choosing hotels from searchHotels, especially when the user says where to stay or how good the hotel should be (area, walkable, near the airport, rating, comfort, a hostel).
---

# Hotel choice

`searchHotels` lists hotels cheapest first, so the first result is rarely the best one. Choose with the fields the
results have, say what you couldn't check, and let the server compute every total.

## 1. Read the fields as they are

- `rating` is the guests' score out of 5; `reviews` is how many guests gave it. `tier` is the hotel's star class
  (budget, mid, upscale, luxury). They are different things: never call a 4.5 rating "4.5 stars".
- `milesToAirport` is a straight line, not a drive. When `notes` gives a ride time ("Seattle-Tacoma International
  Airport: 23 min by taxi"), use that instead.
- `milesToDowntown` and `area` are the only location fields. Live hotels have neither. Without them, never call a
  hotel downtown, central or walkable, and never guess a neighborhood from its name or address.
- There is no room type. A hotel is a hostel, or has shared rooms, only if its name or `notes` says so.

## 2. Trust ratings that many guests gave

- **Good:** 4.0 or higher with 100 or more `reviews`.
- **Acceptable:** 3.5 to 3.9.
- **Avoid:** below 3.5. Choose one only when nothing better fits the budget, and say in its reason that it is the
  lowest rated.
- Under about 50 reviews the rating is uncertain: prefer a slightly lower one from many more guests.

## 3. Weigh location against price

- A location the user asked for ("downtown", "near the airport", "walkable") is a requirement. Take the closest hotel
  that meets it, even at a higher nightly price, unless the totals show it doesn't fit; then relax it as the rules
  say. If the results can't show location (no `milesToDowntown` or `area`), say so in your answer.
- With no location preference, a much better rated hotel beats a slightly cheaper one. Skip an "avoid" hotel when an
  acceptable one costs a little more per night.
- A hotel far from the airport has a longer, costlier airport ride, which `presentTrips` adds to the total. Never
  compare totals yourself: present the candidates and let the server's totals and ranking show the difference.

## 4. Fit the travelers

- Offer a hostel only when the user is cost-minded and didn't ask for comfort or privacy, and name it as a hostel in
  the reason.
- If the user asked for comfort ("nice", "upscale", "treat ourselves"), prefer the upscale or luxury `tier`, then the
  rating.
- Prices are per room; never say a room sleeps the whole group.

## 5. Make the choices different

Across the packages, pick hotels for different reasons: the lowest-priced acceptable hotel, the best location
for the stated preference, and the best rated. Each `reason` says why in words and may quote the rating and review
count as the results give them ("rated 4.6 by 2,824 guests, a hostel"). Never put a price in it.

## Example

2 travelers, Honolulu to Seattle, "good reviews, we don't mind a hostel". `searchHotels` returns, cheapest first:

1. Inn at Lake Washington: rated 2.7 by 389 guests (avoid)
2. FairBridge Inn Express: 2.6 by 1,899 (avoid)
3. Best Motel: 3.9 by 255, 32 min by taxi from the airport (acceptable)
4. Green Tortoise Hostel: 4.6 by 2,824, 23 min by taxi (good)

Present Green Tortoise first ("Best rated: 4.6 from 2,824 guests; a hostel, as you allowed") and Best Motel second
("Lowest-priced hotel rated above 3.5"). Skip the first two even though they are cheaper. There is no location field,
so the answer says neither hotel's location was checked against downtown.
