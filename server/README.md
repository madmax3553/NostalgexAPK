# StaticGroot Schedule Service

A standalone service that runs beside Jellyfin, not a Jellyfin plugin. Jellyfin still
serves the media. This service reads the library from Jellyfin, builds every Broadcast
Week, and publishes the channel setup, the days, the station clock and the last tuned
channel for each Jellyfin server/user combination. See `docs/adr/0001`.

## Start with Docker

Requires Docker and persistent storage. From the repository root:

```sh
docker build -f server/Dockerfile -t staticgroot-schedules .
docker volume create staticgroot-schedules
```

The build runs from the repository root, not from `server/`, because the image also takes
`channels.json`, `channels-memberships.json` and the channel filter from there. The code is
baked into the image, so after pulling a change the image has to be rebuilt and the
container replaced. A pull alone changes nothing.

Generate a service key and keep it in your password manager:

```sh
openssl rand -hex 32
```

Run the service with that value in your shell environment:

```sh
export STATICGROOT_TOKEN='your-generated-key'
docker run -d --name staticgroot-schedules --restart unless-stopped \
  -p 8787:8787 \
  -e STATICGROOT_TOKEN \
  -e JELLYFIN_URL -e JELLYFIN_API_KEY \
  -v staticgroot-schedules:/data \
  staticgroot-schedules
```

`JELLYFIN_URL` and `JELLYFIN_API_KEY` let the service read the library and build the
schedule. Without them it serves what is already built and builds nothing.

For a direct Node installation, use Node 22+, set `STATICGROOT_TOKEN` and
`STATICGROOT_DATA` to a private persistent directory, and run:

```sh
node server/schedule-service.cjs
```

Use a trusted LAN address or an HTTPS reverse proxy; the service key authenticates
all station access. Keep keys and data directories out of git.

## Connect the TVs

On each TV, Settings > Shared schedule service:

1. Enter the service URL, for example `http://your-server:8787`.
2. Enter the same service key.
3. Save and restart StaticGroot.
4. Sign into the same Jellyfin server and user on each TV.

The first TV publishes the channel definitions, station time zone and full days.
Subsequent TVs use that setup and the same published programs. A changed device
library or app restart cannot overwrite an already-published day. Tune a channel
on one TV and the next launch on another selects it, joining the live program
at the station-clock position. This is live-channel continuity, not resuming a
paused movie from a private bookmark.

Published blocks include breaks and content offsets. If an item disappears from
the library or the user loses access, loading reports it rather than silently
substituting a different advertised program.

## Library revision

Jellyfin is the one source of truth for the library, and every TV loads it itself. The
service only tells the TVs when one of them has seen a change, so they do not drift.

- After loading, each TV computes a short content stamp (a hash of item ids, titles,
  episode codes and TMDB ids; nothing a TV derives locally) and posts it to
  `/library`. A new stamp raises the revision. The same stamp leaves it alone.
- Each TV reads `/library` every 15 minutes. A different stamp from the service means
  another TV saw a change, so this TV checks Jellyfin and reloads if it finds one.
- TVs do not publish days, so the revision no longer gates publishing. It only tells
  TVs when to reload.
- A published day changes only when its week is rebuilt. Titles on them follow the library, because a block stores
  only an item id and the title is looked up when the guide reads it.

## Building and rebuilding weeks

The service builds weeks by itself when `JELLYFIN_URL` and `JELLYFIN_API_KEY` are set
(`JELLYFIN_USER` picks the user, otherwise the first one). At start and every hour it
builds the current Broadcast Week if it is missing, and next week from Thursday 08:00
station time. The station time zone is `STATION_TIMEZONE`, else the saved one, else
`America/Edmonton`.

`POST /v1/stations/{station}/build-week` rebuilds on request. With an empty body it
rebuilds every week that should be on air. `{"week":"current"}`, `{"week":"next"}` or
`{"weekStartDate":"YYYY-MM-DD"}` name one week.

- A week is built from where the week before it ended (series positions and the last
  30 days of film airings), so rebuilding a week reproduces it instead of skipping ahead.
- The channel list is whatever the build produces. When it changes, the service starts a
  new generation and rebuilds every week that should be on air, in order.
- A channel switched off through `PUT /setup` stays off across rebuilds.
- Days and week records older than 30 days are deleted.
- A rebuild changes advertised times. TVs pick it up from the setup version.

Films are picked least recently aired first across the whole station. A film with
alternatives does not repeat back to back.
A one-film channel inserts at least five minutes of station programming before replay,
then aligns the next showing to the quarter-hour.

## Current boundaries

- The service is the only builder of the schedule. A TV never builds or publishes a
  day: a day proposed by a TV, and `POST /regenerate`, are refused with 403.
- A station with no schedule yet answers 503 on `/setup` until the first build.
- Apps older than 0.1.40 still try to build missing days and to add channels of their
  own. The service refuses the first and ignores the second.
- Last-channel updates are best effort. Failed updates are not queued offline.
- Station definitions and enabled flags are shared. Display preferences (CRT,
  off-air visibility) remain local to each TV.
- Administrative channel-enable changes are available through the versioned setup
  endpoint; a TV channel-management screen has not been added yet.
- Run one service process per data volume. The file-store publication logic is
  synchronous within that process, not a distributed multi-instance database.
- No service has been deployed onto the user's Jellyfin host by this change.

## API

All requests require `Authorization: Bearer <service-key>`.

| Endpoint | Purpose |
|---|---|
| `GET /v1/stations/{station}/setup` | Read definitions, enabled flags, version and time zone. 503 until the first build. `POST` reads it too, for older apps |
| `GET /v1/stations/{station}/clock?zones=A,B` | The station clock: `{nowUnixMs, timeZone, utcOffsetMinutes, zones}`. `zones` gives the current UTC offset in minutes for each zone asked for |
| `POST /v1/stations/{station}/build-week` | Build or rebuild weeks from Jellyfin (see above) |
| `PUT /v1/stations/{station}/setup` | Update enabled flags using current version; stale version gets 409 |
| `POST /v1/stations/{station}/setup/channels` | Kept for older apps. Adds nothing and returns the saved setup |
| `POST /v1/stations/{station}/days/{channel}/{YYYY-MM-DD}` | Kept for older apps. Returns the day if it is built, otherwise 403 |
| `GET /v1/stations/{station}/days/{channel}/{YYYY-MM-DD}` | Read a published day |
| `POST /v1/stations/{station}/selection` | Store last channel |
| `GET /v1/stations/{station}/selection` | Read last channel |
| `POST /v1/stations/{station}/regenerate` | Refused with 403. Use `build-week` |
| `GET /v1/stations/{station}/library` | Read the library revision `{revision, stamp, itemCount, updatedAt}` |
| `POST /v1/stations/{station}/library` | Report the content stamp a TV loaded from Jellyfin. A new stamp raises the revision; the same stamp changes nothing |
| `POST /v1/stations/{station}/catalog` | Upload the item to series map used by the overlap audit. With `libraryRevision` below the current one it is refused with 409 |
| `GET /v1/stations/{station}/playback?itemId=&source=&device=` | Read a playback profile |
| `POST /v1/stations/{station}/playback` | Record a playback observation |
| `POST /v1/stations/{station}/failures` | Record a failed stream |
| `GET /v1/stations/{station}/failures?limit=` | Read failed streams from the last 7 days, newest first (default 200) |

Station IDs are SHA-256 of the Jellyfin server ID and user ID. They are not secrets;
the service key controls access. The service never receives the Jellyfin login token.

## Playback profiles

### Channel overlap audit

`server/channel-audit.cjs` supports the original distinct-item comparison and a
60% two-hour series-airtime comparison. See `docs/EPISODE-PROGRAMMING.md` for the
metric and command. Android uploads the catalog through the authenticated
`POST /v1/stations/{station}/catalog` endpoint. Catalog refresh does not replace
published program times. No automatic channel merging is implemented.

The service stores observations independently of schedule generations. Each record
is keyed by item ID, source freshness fingerprint (Jellyfin ETag/source/size/runtime)
and Android decoder capability class. A changed source or different decoder class
does not inherit a previous setting. Up to 32 observations are retained per record.

Android reports startup time, playhead progress, elapsed wall time and attempted
bitrate/height. A setting becomes preferred only after 30 seconds of near-real-time
playback. Failure invalidates matching preferred settings. PlaybackInfo is still
requested to validate source freshness and get a current session URL; saved URLs
and access tokens are never cached in these records.

FFmpeg encoder speed is a separate nullable field. It is **not** inferred from
playhead speed. Automatic quality stepping and encoder-progress collection remain
pending. Only videos actually attempted accumulate observations; there is no full
library background probe yet. Sources without ETag are not treated as reusable.

`GET /v1/stations/{station}/playback?itemId=...&source=...&device=...` retrieves a
profile. `POST` to the same path records an observation. Both require authentication.

## Failed streams

A TV's own log holds about an hour, so a failure reported the next day is already gone
from it. The app therefore posts every failed stream to `/failures`, and the service
appends it to `failures.jsonl` in the station folder.

- `kind` is one of `player_error` (the player raised an error), `stall_start` (no picture
  within the watchdog limit), `stall_rebuffer` (buffering for longer than the limit after
  the picture had started), `no_stream` (Jellyfin offered nothing playable) and
  `tune_failed` (the PlaybackInfo request failed).
- Each line also has the app version, device model, channel, item and media source ids,
  direct play or transcode, the bitrate and height asked for, the offset into the
  program, the player's error code and the exception class names behind it, the time
  since the tune, whether a picture had shown, time spent buffering, loads and bytes
  completed, and whether the TV reached Jellyfin over the LAN, Tailscale or another route.
- Exception messages and URLs are never sent, because they can carry the access token.
- Lines older than 7 days are dropped on every write and are never returned. At most
  1,000 lines are kept, so a TV failing in a loop cannot fill the disk.
- `GET` adds the item `title` from the uploaded catalog when it has one.
- Reports are best effort. A failure caused by the network being down is not queued, and
  a TV on local scheduling (no shared service) records nothing.
