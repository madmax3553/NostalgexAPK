# Nostalgex Channel Guide

<!-- GENERATED FILE — do not edit by hand. Run `npm run channels:doc` after any
     channels.json change. Source: scripts/render-channels-doc.mjs -->

Quick reference for every channel and bundle. Source of truth: `channels.json`.

## Read this before editing a channel

**`id` and `number` are NOT the same thing.** A channel's `number` is what
viewers tune to; its `id` is the stable key everything else references. They
drifted apart as channels were renumbered, and today they differ for many
channels — for example `id` 40 is **CH85 TRUE CRIME**, and `id` 211 is
**CH140 CRITERION**. Get it wrong and you edit a different channel than the one
you meant.

Which key does what:

| Uses `id` | Uses `number` |
|---|---|
| `channels-memberships.json` (the TMDB membership manifest) | The on-screen channel number and guide ordering |
| `exclusiveRules.channelID` / `channelIDs` | Nothing else |
| `bundles[].channelIDs` | |
| Daily EPG manifest cache keys | |

Every table below shows both.

**Pool filter logic must stay aligned across three implementations.**
`scripts/nostalgex-channel-filter.cjs` (web tuner + devtools) mirrors
`Nostalgex/Nostalgex/App/AppState+Channels.swift` → `filterItems` (tvOS).
They do not share code, so a rule change has to land in both or the platforms
drift. TMDB membership manifest: `channels-memberships.json`.

**Schedule ordering must stay aligned too.**
`scripts/nostalgex-daily-manifest.js` mirrors
`Nostalgex/Nostalgex/Models/SchedulePoolOrdering.swift` and
`Nostalgex/Nostalgex/Services/DailyManifestScheduler.swift`, bit-for-bit, so
web and Apple TV air the same program at the same time.

**Keyword matches are ADDITIVE.** They broaden what a channel can pull in; they
never gate it. Never gate keywords on a broad genre like Drama — it leaks
unrelated titles. `keywordGatedGenres` is the deliberate exception, and it must
only name the channel's own defining genre.

**`rewatched` means `viewCount >= 3`** in both implementations.

**Config version:** 39 · **13 channels** across **5 bundles** · 4 channels whose `id` differs from their `number`.

---

## Bundles

| Bundle | Bundle ID | Channels | Range | Description |
|---|---|---|---|---|
| MOVIES | `movies` | 4 | CH 1–4 | Retro cinema, action, sci-fi, comedy, family, crime and thrillers |
| TV | `tv` | 4 | CH 5–8 | Sitcoms, sci-fi, crime, action, drama and westerns |
| TOONS | `kids` | 1 | CH 9 | Cartoons, anime and animated films |
| HOLIDAZE | `tis-the-season` | 2 | CH 10–11 | Christmas movies and specials, every December |
| FRIGHT NIGHT | `seasonal` | 2 | CH 12–13 | Horror and Halloween classics, every October |

Bundled channels: 13 of 13.

---

## Channel exclusivity

Exclusive rules block a title from EVERY channel except the listed channel
`id`s. **Only lock a title to a channel when you are 95%+ sure it belongs
nowhere else — default to overlap.** Over-locking hides content: locking Die
Hard into the holiday channel made it vanish from action for eleven months of
the year.

| Locked to | Matches on | Notes |
|---|---|---|
| CH10 HOLIDAZE (id 130)<br>CH11 CHRISTMAS TV (id 413) | genres Holiday/Christmas, 19 title keywords, 49 editorial titles |  |
| CH9 TOONS (id 9) | genres Anime, TMDB manifest claim (`manifestExclusive`) |  |
| CH12 FRIGHT NIGHT (id 141) | 2 title keywords, 8 editorial titles |  |

---

## Channels by bundle

### MOVIES · CH 1–4

_Retro cinema, action, sci-fi, comedy, family, crime and thrillers_

| CH | `id` | Name | Color | Type | Min items | Rules |
|---|---|---|---|---|---|---|
| 1 | `1` | RETRO CINEMA | `#FF6B35` | Movies | 5 | no Animation/Animated/Anime, 1930-1999 · _time: blocks R/NC-17/TV-MA before 21:00_ |
| 2 | `2` | ACTION & SCI-FI | `#E63946` | Movies | 5 | incl Action/Adventure/Sci-Fi/Science Fiction/Fantasy/War +1 more, no Animation/Animated/Anime |
| 3 | `3` | COMEDY & FAMILY | `#FFB703` | Movies | 5 | incl Comedy/Romance/Family, no Animation/Animated/Anime/Horror |
| 4 | `4` | CRIME & THRILLERS | `#457B9D` | Movies | 5 | incl Crime/Thriller/Mystery/Drama, no Animation/Animated/Anime/Horror, 2000-2099 |

### TV · CH 5–8

_Sitcoms, sci-fi, crime, action, drama and westerns_

| CH | `id` | Name | Color | Type | Min items | Rules |
|---|---|---|---|---|---|---|
| 5 | `5` | SITCOMS | `#F4A261` | Episodes | 10 | incl Comedy, no Animation/Animated/Anime/Horror |
| 6 | `6` | SCI-FI TV | `#00B4D8` | Episodes | 10 | incl Sci-Fi/Science Fiction/Sci-Fi & Fantasy/Fantasy, no Animation/Animated/Anime |
| 7 | `7` | CRIME & ACTION TV | `#E76F51` | Episodes | 10 | incl Crime/Action/Action & Adventure/Mystery/Thriller, no Animation/Animated/Anime |
| 8 | `8` | DRAMA & WESTERN TV | `#6C757D` | Episodes | 10 | incl Drama/Western/Documentary/History/Biography/War, no Animation/Animated/Anime |

### TOONS · CH 9

_Cartoons, anime and animated films_

| CH | `id` | Name | Color | Type | Min items | Rules |
|---|---|---|---|---|---|---|
| 9 | `9` | TOONS | `#00DD88` | Any | 5 | incl Animation/Animated/Cartoon/Anime/Kids/Children |

### HOLIDAZE · CH 10–11

_Christmas movies and specials, every December_

| CH | `id` | Name | Color | Type | Min items | Rules |
|---|---|---|---|---|---|---|
| 10 | **`130`** ⚠︎ | HOLIDAZE | `#C41E3A` | Movies | 3 | incl Holiday/Christmas, title allowlist (19), editorial always-in (96), Plex rating ≥ 5 |
| 11 | **`413`** ⚠︎ | CHRISTMAS TV | `#27AE60` | Episodes | 3 | no rules (everything qualifies) |

### FRIGHT NIGHT · CH 12–13

_Horror and Halloween classics, every October_

| CH | `id` | Name | Color | Type | Min items | Rules |
|---|---|---|---|---|---|---|
| 12 | **`141`** ⚠︎ | FRIGHT NIGHT | `#8B0000` | Any | 3 | incl Horror |
| 13 | **`131`** ⚠︎ | SCREAM KIDS | `#FF8C00` | Movies | 3 | no Horror, title allowlist (37), editorial always-in (43), rated G/PG/TV-Y/TV-Y7/TV-G/TV-PG |

---

## `id` ≠ `number`

4 channels whose manifest/exclusivity key (`id`) is not their on-screen number. Marked ⚠︎ in the tables above.

| `id` | Airs as | Name |
|---|---|---|
| `130` | CH10 | HOLIDAZE |
| `413` | CH11 | CHRISTMAS TV |
| `141` | CH12 | FRIGHT NIGHT |
| `131` | CH13 | SCREAM KIDS |

---

_Generated from `channels.json` v39 by `scripts/render-channels-doc.mjs`. Do not edit by hand._
