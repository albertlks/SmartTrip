# Saved suggested trips

One file per idea card (`<airport>.json`), written by `npm run snapshot` (Issue 064). Each holds a finished live
search for the card's sentence, from Honolulu, about four weeks after the day it ran, as the browser may see it: no
conversation, no stored search results, no SerpApi tokens. They ship with the build and open at `/results/<runId>`
with no live calls. They are read-only.

Run the script again to refresh them; it prints the cards, dates and estimated searches and asks before spending.
