# Home Assistant Integration Prompt (StaticGroot Weekly Schedule)

Copy and paste the prompt below into your Home Assistant project session to wire up the lifecycle feed, Thursday weekly email digest, and seasonal auto-T3 filler.

---

```markdown
We are integrating our Home Assistant media-automation scripts (watchlist, downloads, pruning, and auto-T3 filler) with the StaticGroot shared schedule service (HTTP JSON on port 8787).

There are three integration points to build in Home Assistant:

### 1. Push the Lifecycle Feed to StaticGroot
Whenever the watchlist, download queue, or prune list updates (and at least once daily before Thursday morning), POST the current lifecycle state to:

`POST <STATICGROOT_URL>/v1/stations/<STATION_ID>/lifecycle`
Headers:
- `Content-Type: application/json`
- `Authorization: Bearer <STATICGROOT_TOKEN>` (if token auth is enabled)

JSON body:
{
  "updatedAt": "2026-11-29T12:00:00Z",
  "comingSoon": [
    {
      "title": "Show or Movie Title",
      "type": "movie",            // "movie" or "series"
      "tmdbId": "12345",          // optional, helps match Jellyfin items
      "expectedDate": "2026-12-05" // optional YYYY-MM-DD
    }
  ],
  "leavingSoon": [
    {
      "title": "Show or Movie Title",
      "type": "movie",            // "movie" or "series"
      "tmdbId": "67890",          // optional
      "jellyfinId": "abc123",     // optional
      "pruneDate": "2026-12-14"   // YYYY-MM-DD; StaticGroot stops scheduling <= 7 days before pruneDate, and advertises "LEAVING SOON" at 7-21 days
    }
  ],
  "doNotSchedule": [
    {
      "title": "Title to exclude immediately",
      "tmdbId": "11111",          // optional
      "jellyfinId": "def456"      // optional
    }
  ]
}

Matching rules on StaticGroot:
- Matches by `jellyfinId`, then `tmdbId`, then case-insensitive `title`.
- Anything in `doNotSchedule` or with `pruneDate` <= 7 days from the Broadcast Week start is excluded from the schedule.
- Anything in `leavingSoon` with `pruneDate` 7-21 days away is advertised on TV bumpers and in the Thursday email digest as "LEAVING SOON".
- Anything in `comingSoon` is advertised on TV bumpers and in the Thursday email digest as "COMING SOON".

### 2. Thursday Weekly Highlights Email Digest
StaticGroot builds next week's Broadcast Week (Monday 03:00 to Monday 03:00) on Thursday morning. Add a Thursday automation in Home Assistant that fetches:

`GET <STATICGROOT_URL>/v1/stations/<STATION_ID>/digest?format=json`

Response fields:
- `weekStart`: `"YYYY-MM-DD"` (upcoming Monday)
- `subject`: ready-to-use email subject line
- `text`: plain-text weekly highlights & recurring Strip times
- `html`: styled HTML weekly highlights & TV guide link
- `guideUrl`: link to the hosted `/guide` page

Send the `html` / `text` body to the family email distribution list via Home Assistant's SMTP / mail notification service.

### 3. Seasonal Auto-T3 Filler (Pre-Stocking Oct & Dec)
StaticGroot has two seasonal channels that automatically appear in-season:
- **FRIGHT NIGHT** (active in October): horror & Halloween movies and specials
- **HOLIDAZE** (active in December): holiday & Christmas movies and specials

Update the Home Assistant auto-T3 filler script so that:
- In **September** (starting Sept 1), it prioritizes pulling Halloween / Horror movies and specials so **FRIGHT NIGHT** has a healthy pool before October 1.
- In **November** (starting Nov 1), it prioritizes pulling Christmas / Holiday movies and specials so **HOLIDAZE** has a healthy pool before December 1.
- Items pulled for the upcoming season are included in `comingSoon` in the lifecycle POST above so TV bumpers advertise them ahead of launch.
```
