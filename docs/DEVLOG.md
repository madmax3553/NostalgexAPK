# Dev log

Why things changed, and what state they were left in. Newest first.
Commits carry the detail of *what*; this carries the *why*.

## 2026-12-26 (0.1.44: multi-user schedule fallback and connection route preference)

**Shipped.** StaticGroot 0.1.44 (45) debug build compiles cleanly. Earlier in the session, 0.1.43 (44) and Tailscale were installed on a third Fire TV Stick (AFTMA08C15), which revealed the 503 below when signing in with a restricted Jellyfin user. Neither the updated Schedule Service nor 0.1.44 has been deployed to devices yet.

**Changed.**
- `server/schedule-service.cjs` now resolves `/v1/stations/<id>/*` through `StationStore.resolveStation`: if the requested station has no `setup.json`, it falls back to the service's built station (`firstStationId`) without creating an empty directory. Secondary or restricted Jellyfin users on the same server now share the built broadcast schedule instead of failing with HTTP 503 ("Schedule not built yet").
- Added a `ConnectionRoute` setting (`Auto (LAN -> Tailscale)`, `LAN only`, `Tailscale only`, defaulting to `Auto`) in `JellyfinClient.kt`, `DisplaySettings.kt`, `GuideActivity.kt`, `MainActivity.kt`, and `OfflineActivity.kt`. Tailscale hosts are matched by CGNAT (`100.64.0.0/10`) and `*.ts.net`.
- When a TV is pinned to `Tailscale only` or `LAN only` and that route is unreachable, the Offline Screen (and Standalone retry screen) reports which route failed and shows a `SWITCH TO LAN` or `SWITCH TO TAILSCALE` pill button that switches route and retries immediately.

**Half-done.**
- `0.1.44 (45)` and the `server/schedule-service.cjs` fallback are verified by local build (`:app:assembleDebug`) and a local `resolveStation` smoke test, not yet verified on a TV or on the running Schedule Service container.

**Next.**
- Pull and rebuild the Schedule Service compose stack on the household server, then verify a secondary Jellyfin user gets HTTP 200 on `/v1/stations/<id>/setup`.
- Push StaticGroot `0.1.44 (45)` to the Fire TV Stick and verify playback, the Settings route picker, and the Offline Screen route-switch pill.

## 2026-12-13 (Handover: where everything stands)

**Shipped.**
- Schedule service: running on the household server from master, with channel lineup v40 and both on-air weeks rebuilt. Its code has not changed since `96bc0cf`.
- StaticGroot 0.1.43 (44), debug build: on the Sony Android TV and one Fire TV Stick. A second Fire TV Stick was not updated because it refuses the debug connection, and its version was not read.
- Everything is committed and pushed. The tree is clean.

**Changed.** A correction to earlier entries: the service's deployment is a compose stack tracked in a private repository. It builds the image from this repository's root with `server/Dockerfile`, sets the Jellyfin address and `STATION_TIMEZONE=America/Edmonton`, reads the token and the Jellyfin key from a git-ignored env file, and reuses the existing data volume. A redeploy is a pull of this repository on the server, then `docker compose up -d --build` in that stack's folder. That command follows from reading the file; the agent did not run it.

**Half-done.**
- Untested on a TV, or tested only by the owner without a record of what was tried: the offline screen during a real outage, the clock sitting inside its window on both cards, holding OK on a Fire TV remote, tuning on release, the return to live after catch-up, the "Rebuild the schedule" row, the time zone picker, Standalone Mode, a partial library load, and channels 10 and 11 on screen.
- Open decisions for the owner: the same short can air on two channels at once (the no-duplicates rule covers films and series only); COMEDY still includes the Romance and Family genres, so six films with no Comedy tag air on it.
- Known and accepted: heavy repeats on HOLIDAZE, TOONS and AFTER DARK; the same few short titles filling the last slot of the day; 11 logged 404s per background pass for days beyond the built weeks.
- Not done: `index.html`'s generated lineup is out of step with `channels.json`; the Swift app does not read the three new rule keys; whether the web tuner handles a catch-all channel was not checked; dead code with no caller remains (`GenerationReshuffler`, `GeneratedChannelStore`, the franchise planner).
- The upstream review (chadMueller/Nostalgex at `3a7d793`, three write-ups) lives in a temp folder outside the repository and will be lost at the next reboot. The findings the owner declined for now, so they are not lost with it: fall back from direct play to a server transcode when a file will not decode; cap the player buffer; request `OfficialRating` from Jellyfin, which the app reads but does not ask for; detect slow streams by playhead stalls; auto-advance after a playback failure; send subtitle and audio preferences; restore the 25 tests deleted on 2026-11-02 from git history; make lint's too-new-API check fatal; build Android in CI.

**Next.**
- Owner: finish testing 0.1.43 on both TVs and report what fails. Accept the debugging prompt on the second Fire TV Stick so it can be updated.
- Then: the two open decisions above, and the offline screen during a real outage (stop the service container with a TV on the guide, then start it again).

## 2026-12-13 (0.1.43: the offline screen's clock is part of the test pattern)

**Why.** On a TV the first offline screen looked bolted on: the clock and message sat in a boxed panel with stock Android buttons over the clip, and the clip changed card every 20 seconds, which was irritating to look at.

**Shipped.** StaticGroot 0.1.43 (44) debug build, 9.4 MB, installed on the Sony Android TV and one Fire TV Stick (AFTMA08C15), both from 0.1.41. This build also carries the 0.1.42 changes below. Both launched from their snapshot with 11 channels from the service: 1.5 s to the guide on the Sony, 3.6 s on the Fire TV Stick. A second Fire TV Stick is still not updated; it refuses the debug connection as unauthorized.

**Reported from a TV.** The owner tried the build and reports it works. Which parts were tried was not recorded, so the items under Verified below are still the only ones checked by measurement.

**Changed.**
- Both cards now share the same furniture in the same place: a GROOT ident disc with an empty clock window, an empty caption plate under it, and a clear strip along the bottom. The app draws the time into the window and the status into the plate, in the clip's own 1280x720 coordinates, so they read as part of the pattern on either card. The positions live in `scripts/make-offline-clip.sh` and `OfflineActivity.kt` and must match.
- The buttons are the app's pill buttons, floating in the clear strip with the countdown beside them. No panel.
- Each card holds for 5 minutes instead of 20 seconds, with the tone over the first 3 seconds of each. The clip is 10 minutes, 10 fps, one keyframe every 30 seconds: 1.27 MB against 171 KB before.
- The colour bars are drawn by the script now, not by ffmpeg's generator, so the furniture can be placed on them.

**Verified.** The app builds. The clip was measured: tone at about -34 dB in the first 3 s of each card, silence (-91 dB) for the other 290 s. The text placement was checked by drawing the same strings at the same coordinates onto frames taken from the clip on a computer. It has not been seen on a TV, where the player's scaling and the real font metrics decide whether the text sits inside the plates.

**Next.** Install on a TV and open Settings, Test offline screen. Check the clock sits in its window on both cards, and that the pills take focus.

## 2026-12-13 (0.1.42: Settings on a held OK, and OK returns to live)

**Why.** Settings opened on the third Left press, after the guide had scrolled back an hour, so reaching it meant passing through the catch-up window. And after a catch-up show, OK on the same channel's current programme went fullscreen on the catch-up instead of tuning live, leaving the SYNC LIVE pill as the only way back. Both were read in the code and reported from a TV; neither was reproduced under a debugger.

**Shipped.** Nothing installed. StaticGroot 0.1.42 (43) builds from master.

**Changed.**
- Holding OK in the guide opens Settings. A short press tunes, now on release instead of on press, so the two can be told apart. The Menu key still opens Settings.
- Left only moves through time, and stops at one hour back.
- While a catch-up show is playing, OK on a programme at or after the now-line tunes that channel live.
- The pill in the guide's header reads HOLD OK: SETTINGS.
- The pill button style moved to `PillButton.kt` so other screens can use it. A held OK no longer presses a pill or a Settings row repeatedly, which matters now that Settings opens under a held key.

**Verified.** The app builds. Not run on a TV: the long press, the release-to-tune timing and the return to live are all untested.

## 2026-12-13 (0.1.41: a Settings row to test the offline screen)

**Changed.** Settings has a "Test offline screen" row (service on only), because the real screen can only be reached by stopping the service. In a test the timed rechecks are made to fail so the backoff can be watched, Retry checks the service for real, and Back or a successful Retry returns to the guide. StaticGroot 0.1.41 (42) builds.

**Shipped.** 0.1.41 (42) debug build installed on the Sony Android TV (from 0.1.40) and on one Fire TV Stick (AFTMA08C15, from 0.1.39). Both launched from their saved snapshot and read 11 channels at generation 6 from the service: 2.1 s to the guide on the Sony, 3.5 s on the Fire TV Stick, which had been building its own days until this install. A second Fire TV Stick was not updated: it refused the debug connection as unauthorized.

**Not verified.** Nobody has opened the "Test offline screen" row yet, and neither TV's picture was looked at after this install; the evidence is the launch log.

## 2026-12-13 (0.1.40 installed on one TV)

**Shipped.** StaticGroot 0.1.40 (41) debug build installed on the Sony Android TV. The Fire TV Sticks are still on 0.1.39 (40).

**Verified on that TV.**
- Launch from the saved snapshot reached the guide in 2.1 s, with 11 channels at generation 6, version 14, read from the service.
- The guide's clock read 10:53 PM when the station clock and a correct computer both read 22:53. This is the TV whose own zone data is an hour off.
- The channel it tuned (SITCOMS) was playing the programme the service listed for that minute.
- The first background pass ran 1 s after launch: an incremental library check (1 changed series) and 44 more channel-days read, 88 held in all.

**Not verified.**
- The offline screen. It needs the service stopped, which has not been done.
- Channels 10 and 11 on screen: the log reports 11 channels, the screenshot showed rows 3 to 7.
- Standalone Mode, the Rebuild row in Settings, and the time zone picker.

**Seen.**
- The same short was on two channels at the same minute, twice (one short on COMEDY and SCI-FI TV, another on CRIME & ACTION TV and TOONS). The no-duplicates rule covers films and series, not shorts.
- The service answers 404 for days beyond the built weeks, and the app logs each as a failed request. Harmless, but noisy: 11 warnings a pass.

**Next.** Stop the service container with the TV on to test the offline screen, then start it and confirm the guide comes back. Then the Fire TV Sticks.

## 2026-12-13 (App 0.1.40: the offline screen)

**Why.** With the Schedule Service as the only builder, a TV that cannot reach it has nothing to show. Jellyfin and the service run on the same machine, so there is nothing to play either. The decision was a screen that waits and comes back by itself, not a local schedule.

**Shipped.** Nothing installed. Still 0.1.40 (41), built from master, 8.7 MB against 8.1 MB before the clip.

**Changed.**
- New `OfflineActivity`: a looping test-card clip, the time, "Schedule Service not reachable" (or "Building this week's schedule" when the service answers 503), a countdown to the next check, a Retry button and the Schedule Service settings.
- The recheck backs off: 30 s, then doubling to 30 minutes, then every 30 minutes. Retry checks at once and starts the backoff again. When the service answers, the app launches again.
- The clock shows station time if the app synced before the outage. If the app started with the service already down, it shows the TV's own time.
- The app goes to the screen from three places: a launch that cannot read the service, a launch that cannot reach Jellyfin while the service is switched on, and the guide after two failed clock checks a minute apart or a failed maintenance pass.
- `scripts/make-offline-clip.sh` generates the clip: a monoscope-style card with the GROOT mark for 20 s, then SMPTE colour bars for 20 s, with a 1 kHz tone over the first 3 s of each. Everything is drawn or generated locally; nothing is downloaded. 1280x720, 15 fps, H.264 Main, 171 KB.
- The Schedule Service settings dialog moved to its own file so the offline screen can open it, which is the way out to Standalone Mode or another address when the service is gone for good.

**Verified.** The app builds. The clip's two cards were checked by extracting frames, and the tone by measuring levels: about -34 dB in the first 3 s of each card, silence (-91 dB) for the rest. The screen itself has not been run on a TV: not the layout over the clip, not the D-pad focus, not the backoff, not the return to the guide.

**Half-done.**
- The outage is detected in the guide only while the guide is in front. A TV left in fullscreen playback is in the same activity, so it is covered; a TV with the app in the background is not checked until it comes forward.
- Playback keeps running until the second missed check, up to two minutes into an outage.

**Next.** Install 0.1.40 on one TV. Check the guide against the service's, then stop the service container and watch the offline screen arrive and leave.

## 2026-12-13 (App 0.1.40: TVs read the schedule, they do not build it)

**Why.** `docs/adr/0001`: the Schedule Service is the only builder of the schedule. Until this change the app still loaded the library, filtered every channel and packed missing days itself whenever it launched, then asked the service to accept them. The redeployed service now refuses that, and the app's own channel filter dropped the in-season HOLIDAZE channel from its guide because it ignores service channels with ids above 1,000,000.

**Shipped.** Nothing installed. StaticGroot 0.1.40 (41) builds from master. The TVs are still on 0.1.39 (40).

**Changed.**
- With the service on, launch reads the station clock, the channel list and the days from the service, and builds nothing. The channel list is exactly the service's, so a seasonal channel or a catch-all channel needs no matching logic on the TV.
- A launch with a saved snapshot no longer asks Jellyfin for the library at all; the background pass checks it within 90 seconds. Before, a launch without a usable snapshot loaded the library, fetched TMDB data and filtered 13 channels.
- Published days are found by their own first and last second, not by the TV working out where the station's day starts. A TV's zone data no longer has any part in what is on air.
- A service that cannot be reached, or that has no schedule yet, stops the launch at a plain message with a Retry button. This is a placeholder for the offline screen. The app no longer falls back to a local schedule.
- The background pass only reads: clock, channel list, library revision, and the days for the next seven. It never publishes a day or a channel, and it reports a lost service through a hook the offline screen will use.
- When the service rebuilds the schedule (its setup version changes), a running TV drops every saved day and reads them again on its next pass, within 15 minutes.
- Library load skips a library, or the episodes of a show, that fails to load, instead of failing the launch. A partial load is used for that session only: it is not saved, and nothing refreshes it until the next launch.
- Standalone Mode (service switched off in Settings) keeps the app's own scheduler and channel filter, and keeps two days of history. With the service on, the 14.7 MB day history a test TV had accumulated is deleted at launch.
- Settings: "Force regenerate schedules" is replaced by "Rebuild the schedule", which asks the service to rebuild every week on air. "Shared schedule service" is now "Schedule Service" and says which mode the TV is in.

**Verified.** The app builds. Lint reports the same 3 errors as before this work (Media3 opt-in at `GuideActivity.kt:346`), and 71 warnings against 74. Nothing here has run on a TV: not the launch from the service, not the background pass, not Standalone Mode.

**Half-done.**
- Not built yet: the offline screen with its test-card clip, clock and backing-off recheck. A lost service mid-session is logged and nothing else happens.
- The app no longer reads TMDB data when the service is on, so `enrichment_cache.json` on a TV is unused there.
- Dead code left in place, with no caller: `GenerationReshuffler`, `GeneratedChannelStore`, the franchise planner in `LibraryChannelPlanner`.
- Not checked: whether a TV whose Jellyfin user cannot see part of the library behaves sensibly, since the channel list now comes from the service's view of the library.

**Next.** Install 0.1.40 on one TV and compare its guide with the service's; then the offline screen.

## 2026-12-13 (App: station clock and display zone)

**Why.** One TV has time zone data from 2023 and gets the station's zone an hour wrong, and any TV's own clock can be off. The app read the TV's clock in about twenty places to decide what is on air and to print times.

**Shipped.** Nothing installed. The code is on master; the version is still 0.1.39 (40) and will be bumped when the rest of the app work lands.

**Changed.**
- New `StationClock`: the Schedule Service's time, held against the TV's uptime counter, so changing the TV's clock or zone does not move it. It is set at launch and re-read on every 15-minute maintenance pass. Half the request's round trip is added to the service's time.
- Everything that decides what is on air or prints a time now reads the station clock: the guide's schedules and now-line, tuning, catch-up, the information panel, channel filtering and the library checks. Durations measured for logs and stall detection still use the TV's clock, where only a difference matters.
- The station zone, and each zone in the time zone picker, is a fixed UTC offset supplied by the service, so a TV with old zone data shows the right hour. The offsets are refreshed with the clock, so a seasonal change is picked up within 15 minutes.
- The time zone picker's first choice is now "Station time". It only changes the times a TV shows, never what is on air.
- The guide's header shows station time where it used to say CHANNEL.
- With no sync (Standalone Mode, or a service that was never reached) the clock and the zones fall back to the TV's own, as before.

**Verified.** The app builds. Not run on a TV.

**Half-done.**
- Nothing yet stops a TV building days itself, and there is no offline screen: an unreachable service still falls back to a local schedule.
- The app still filters channels itself when the service is on, which drops the in-season HOLIDAZE channel from its guide (see next entry's work).
- The catch-up and bumper countdowns use the TV's uptime counter and were left alone.

**Next.** Take the channel list from the service, stop building days on TVs, the offline screen.

## 2026-12-13 (Schedule service redeployed, both on-air weeks rebuilt)

**Shipped.** The schedule service from commit `96bc0cf` is running on the household server, deployed by the owner with a compose file kept in a private repository. `POST /build-week` with an empty body rebuilt the weeks of 2026-12-07 and 2026-12-14 in 11.2 s. No APK was installed: the TVs are still on 0.1.39 (40).

**Verified on the live service.**
- Channel list is the 11 new channels, 1 RETRO CINEMA to 11 HOLIDAZE, generation 6. The three generated channels are gone.
- `/clock` reports America/Edmonton at UTC-6, and every day checked starts at 03:00 station time.
- 154 channel-days over 14 dates: 0 missing of 44 sampled, 0 gaps, 0 titles on two channels at once across all 14 days, longest break 300 s.
- All 210 films aired within the 14 days, median 4 airings. The live library matched the test library: 210 films, 2,388 episodes, 70 series.

**Half-done.**
- Not checked: what the 0.1.39 app does against the new service. It was not restarted or watched. It may need a restart to pick up the new channel list, and its own day-building is now refused.
- Repeats on the thin channels are as the test predicted: one HOLIDAZE film aired 31 times in 14 days, one TOONS short 15 times, one AFTER DARK documentary 10 times.
- COMEDY still includes the Romance and Family genres, so six films with no Comedy tag air on it (Hugo, Flash Gordon, City of Ember and three others). Left as it was; a rule change is the owner's call.
- The compose file is tracked in a private repository, not in this one, so the README here still describes a hand-run `docker run`.
- `server/README.md` told readers to build from `./server`, which cannot work because the image takes files from the repository root. Corrected.

**Next.** App 0.1.40: station clock and display zone, the offline screen, no day-building when the service is on, a library load that skips failures. Then install on one TV and compare its guide with the service's.

## 2026-12-13 (The schedule service builds everything; station clock endpoint)

**Why.** TVs filled any missing day themselves, with a simpler scheduler and their own time zone data, and the first to publish a day locked it. One TV has time zone data from 2023 that is an hour off for the station's zone, and three days in a saved week started an hour late in the pattern that would produce. The decision and the alternatives are in `docs/adr/0001-schedule-service-is-the-only-builder.md`.

**Shipped.** Nothing deployed. The service code is on master and has not been run against a real Jellyfin or on the household server.

**Changed.**
- `server/schedule-service.cjs`: a day or a regeneration proposed by a TV is refused with 403, and a TV can no longer create or extend the channel setup. Older apps get the saved setup back from the endpoints they still call.
- The service builds the current week at start and every hour if it is missing, and next week from Thursday 08:00 station time. Before, it only built next week, on Thursdays.
- A week is built from where the week before it ended, recorded per week under `weeks/`, so a rebuild reproduces the week instead of starting from cursors the first build already advanced.
- The channel list is replaced by each build. A changed list starts a new generation, and every week that should be on air is rebuilt into it, so nothing goes off air halfway through a week.
- The scheduler's 30-day film history is now stored and carried from week to week. Days and week records older than 30 days are deleted.
- `scripts/push-android.sh`: the usage examples named real device addresses on a private network, in a public repository. They now use documentation placeholder addresses. The old ones remain in one earlier commit.
- New `GET /clock`: the service's time, the station zone's UTC offset, and the offset of any zone asked for. The app will use it in place of the TV's clock and time zone data.

**Verified.** On this machine, against a scratch data folder seeded like the household station (12 channels with 3 generated, generation 5, no week records) and the test library: asking to rebuild the current week rebuilt both on-air weeks into generation 6 with the 11 new channels, 154 channel-days over 14 dates; week two started exactly where week one ended; rebuilding week two reproduced it byte for byte; all 210 films aired over the two weeks; a switched-off channel stayed off. Over HTTP on a spare port: the old-app calls, the 403s, `/clock`, the web guide and the digest all answered as described.

**Half-done.**
- Not tested: `fetchJellyfinLibrary` against the real server, the hourly check, and the app (0.1.39) against this service. The app's own day-building will now be refused, which it logs and skips.
- The week records start with this change, so the first rebuild on the household server starts from the latest cursors, not from where that week began. Every series skips ahead once. Later rebuilds do not.
- Over two test weeks the most-aired film aired 30 times against a median of 4: the short titles that fit the last slot of the day, and the five holiday films.
- This machine's Node bundles time zone data from early 2026 and still puts America/Edmonton at UTC-7, so local test builds were run in America/Regina. The household server reports UTC-6 for Edmonton.

**Next.** Redeploy the schedule service with `JELLYFIN_URL` and `JELLYFIN_API_KEY` set, rebuild with `POST /build-week`, and check the channel list and day starts. Then the app: station clock and display zone, the offline screen, no day-building when the service is on.

## 2026-12-13 (Channel lineup v40: AFTER DARK, no exclusive rules, empty membership file)

**Why.** A review of the upstream Android app turned up a bug in our own data: the membership file was never migrated when the lineup went from v38 to v39, so five channel ids meant a different channel and seven pointed at nothing. Measured against a test library of 2,614 items, the stale file put five crime films on TOONS, and 68 items (30 films, 3 series) were on no channel at all.

**Shipped.** Nothing deployed. `channels.json` v40 and the code below are on master. The schedule service has not been redeployed and no APK was installed.

**Changed.**
- `channels-memberships.json` is emptied (version 2). It named only 93 of the test library's 296 titles and a remap would have moved four placements, two of them wrong, so channels now come from genre rules alone.
- All exclusive rules are gone. A seasonal channel shares its titles with the year-round channels, and the scheduler's no-duplicates rule keeps one title off two channels at once.
- Channel 3 is COMEDY with the family rule off, because the household is adults only: 55 to 74 films in the test library.
- CRIME & THRILLERS lost its 2000-and-later limit: 44 to 90 films.
- TOONS takes all animation with the family rule off and ignores the station-wide genre locks, because Cowboy Bebop was kept off it by a Western tag.
- New channel 10, AFTER DARK, is a catch-all: adult-rated comedies plus every title no other on-air channel carries that week. Seasonal channels moved to numbers 11 to 14 to make room.
- Three new rule keys, read by the JS filter and the Kotlin filter: `familySafe`, `ignoreGenreLocks`, `catchAll`. The Swift app does not read them.
- Scheduler: a channel holding both films and series now shares airtime in proportion to the hours of each. Before, it always picked a series, so a mixed channel aired almost no films (TOONS: 4 film airings in a test week, now 32).
- Scheduler: films are picked least-recently-aired first across the whole station, by broadcast day, with clock fit as the tie-break. Before, picking was per channel and favoured clock fit: in five stored days 53 of 191 films never aired while 9 aired four or more times. In the test week every one of 210 films aired, 194 of them one to three times.
- Scheduler: seasonal channels are packed first each day, so they get first pick of their few titles.
- Scheduler: a seasonal channel airs only the episodes it holds, on its own cursor, and is never a series's Home Channel. Before, it would have played those series from wherever their cursor stood.

**Verified.** A test week built on this machine from the test library: 11 channels, 77 channel-days, 0 gaps between blocks, 0 titles on two channels at once, longest break 300 s, every day starting at 09:00 UTC (03:00 at UTC-6). The Android app builds. Not run on a TV or on the schedule service.

**Half-done.**
- The last slot of the broadcast day (about 02:00) only fits a very short title, so the same few 28 to 45 minute items fill it most nights: one aired 8 times on AFTER DARK in the test week. Not addressed.
- The 30-day film history is returned by the scheduler but the schedule service does not store it yet, so it only spans one build until the service change lands.
- HOLIDAZE has 5 films and 12 episodes, so it repeats heavily (one film 12 times in the test week). Accepted for now; the fix is more holiday titles.
- The schedule service still accepts days from TVs, and a rebuild does not yet replace the channel list, so the three old generated channels are still on the server.
- `index.html`'s generated lineup was already out of step with `channels.json` before this change and was not re-rendered.

**Next.** The schedule service as the only builder of the schedule, with a rebuild that replaces the channel list; then the app (station clock, offline screen). Redeploy the schedule service once the service changes land, not before.

## 2026-12-10 (Hybrid hour-seeking scheduler, 5-minute break cap, Android Shorts loading)

**Why.** After commit `cc99101` removed the break cap in `weekly-scheduler.cjs` to enforce `:00/:30` (TV) and `:00/:15/:30/:45` (movies), schedules still produced 10 to 30 minute station breaks and poor `:00` alignment: unconditional 60 s mid-breaks and `MIN_BREAK_SECONDS = 30` pushed exact 30 m, 60 m, and 119 to 120 m titles past clock boundaries; 43 to 52 m dramas never packed 2 into 90 m; 11 m cartoons stopped at 3 episodes; `usedShortsToday` exhausted matching Shorts in Overnight before Prime Time; TV channels phase-locked onto `:30`; movies ignored runtime fit; Android `LibraryPipeline.kt` did not fetch `Video` items from a `Shorts` library (causing `SharedStation.resolve` to turn missing Shorts back into merged station breaks); and `StationTiming.gridOffset` staggered client-built fallback days off `:00/:30`.

**Shipped.** Nothing deployed yet. Changes are implemented and verified locally; container rebuild, `POST /build-week`, and TV APK install are pending.

**Changed.**
- `server/weekly-scheduler.cjs`: switched to a hybrid hour-seeking scheduler with a 300 s hard cap on bare between-program station breaks (`MAX_BREAK_SECONDS = 300`). Skips the 60 s mid-break when an item already ends within 90 s of a clock boundary, allows exact `:00/:30` landings without a 15 to 30 min jump, optimizes TV episode pack sizes (up to 5 for 11 to 15 m cartoons, 1 to 3 for sitcoms, 1 to 2 without internal mid-breaks for 36 to 45 m dramas), adds runtime clock-fit scoring to `pickMovie` and `pickTvUnit` while preserving balanced air counts across movies and series, scopes Short reuse by daypart with tag fallback and Short-aware boundary planning (`SHORT_BRIDGE_MAX_SECONDS = 1200`), and restricts Daily Strip selection to the top of its strip hour (`minute <= 15`, once per day).
- `android/app/src/main/java/io/github/madmax3553/staticgroot/library/LibraryPipeline.kt`: loads `Movie,Video,Episode` items from Jellyfin `Shorts` libraries (matching the server's trailer/short split and title cleanup) with `Short`-only genre tagging so `SharedStation.resolve` displays and plays scheduled Shorts without leaking them into regular movie channel pools.
- `android/app/src/main/java/io/github/madmax3553/staticgroot/schedule/StationTiming.kt`: removed per-channel `gridOffset` stagger (`0L`) and aligned `MAX_BREAK_SECONDS` to 300 s so client-built fallback days stay aligned with `:00/:30`.
- `android/app/src/main/java/io/github/madmax3553/staticgroot/MainActivity.kt` and `LibraryMaintenance.kt`: invalidate cached `launch_snapshot.json` published days whenever the server's `setup.version` changes (every `POST /build-week`), both on warm launch and during background polling, so TVs immediately pick up regenerated Broadcast Weeks instead of serving stale cached days.
- `android/app/src/main/java/io/github/madmax3553/staticgroot/GuideActivity.kt`: relabeled the Catch-Up / Binge control pill to `BINGE SERIES` for TV episodes (available even during breaks), added a `NEXT EP` pill while in Binge Mode, and arranged the playback controls into two compact all-in-view rows (playback row + options/navigation row) with no horizontal scrolling.

**Measured.** Against a 9-channel synthetic library spanning 11 to 62 m TV episodes and 86 to 155 m movies across a 7-day Broadcast Week (63 channel-days):
- Before (`db9a641`): bare breaks averaged 7 to 14 min with max 30 min on TV and 15 min on movies; movies started on `:00` 22 to 39% of the time; Sci-Fi and Drama TV dropped to 45 to 60% `:00` due to `:30` phase-lock.
- After (with Shorts): 0 of 1,700 between-program breaks exceeded 300 s (average 67 to 165 s); movie `:00` block starts rose to 70 to 82% (`:00/:30` 79 to 90%); TV `:00/:30` block starts reached 68 to 100% with balanced series rotation, 0 simultaneous cross-channel duplicates, 0 split multi-part stories, and 63/63 days passing `StationStore.day()` validation.
- After (without Shorts): 0 of 1,603 between-program breaks exceeded 300 s (average 74 to 175 s); movie `:00` block starts reached 54 to 63%; 63/63 days passed `StationStore.day()` validation.
- `./android/gradlew -p android -Dorg.gradle.java.home=/usr/lib/jvm/java-17-openjdk :app:assembleDebug` succeeded; `npm run check` passed.

**Half-done.**
- Shared schedule service container has not been rebuilt or re-run via `POST /build-week`, and the updated Android debug APK has not been installed on TVs.
- Android `Shorts` library loading is verified by compile and code inspection; not yet verified against a live Jellyfin `Shorts` section on TV hardware.

**Next.** Commit and push after approval, rebuild and restart the shared schedule service, trigger `POST /build-week` to regenerate the active Broadcast Week, and install the updated APK on the TVs if using Jellyfin `Shorts`.

## 2026-11-29 (9+1 channel lineup, server-side weekly scheduler, multi-part episodes, catch-up mode)

**Why.** The 23-channel lineup spread a modest movie library across too many overlapping channels (several with under 10 titles), `GenerationReshuffler` rarely moved overlapping blocks because of its 60% window threshold and exact-duration swap rule, auto-generated 300+ series channels lingered on the shared service, multi-part ("to be continued") TV episodes were shuffled apart, and 22-minute sitcoms on a 30-minute grid produced 8 to 10 minute commercial breaks.

**Shipped.** Nothing deployed yet. StaticGroot 0.1.39 (40) debug APK built locally; shared service image and TV installs are pending approval.

**Changed.**
- `channels.json` (v39) and `CHANNELS.md`: cut the everyday lineup to 9 curated channels (4 movie channels, 4 TV channels including a dedicated `SCI-FI TV` channel, and `TOONS`) plus the two seasonal bundles (`HOLIDAZE` in December, `FRIGHT NIGHT` in October). Disabled auto-generated 300+ library channels in `Lineup.kt`.
- `scripts/jellyfin-inventory.mjs`: read-only Jellyfin inventory and channel sizing audit script.
- `server/weekly-scheduler.cjs`, `server/web-guide.cjs`, `server/schedule-service.cjs`, `server/Dockerfile`: moved 7-day Broadcast Week (Monday 03:00 to Monday 03:00) scheduling, bumper promo authoring, and synced commercial clip assignment onto the shared service. Added three Dayparts (`Prime / Viewing`, `Working Hours` 08:00 to 15:00 Mon-Fri, `Overnight` 23:00 to 06:00) with persisted independent Progression Cursors per series, one Home Channel per TV series, unbreakable Multi-Part Story grouping (matching consecutive `(1)`/`(2)` and `Part 1`/`Part 2` titles even when base titles differ, plus overview cues), strict zero simultaneous cross-channel duplicates, 180-second max commercial breaks with tight-packed 3-episode sitcom blocks, Home Assistant lifecycle feed (`POST /v1/stations/{station}/lifecycle` with 7-day prune cutoff and 7-21 day leaving-soon promos), non-destructive multi-week Thursday auto-build (`replaceSetup: false` preserves current-week days), rich catalog protection (`catalog-full.json` immune to thin TV catalog uploads), self-contained interactive `GET /guide` (live On Now cards, Daypart/channel filters, instant multi-day search, years, ratings, genres, synopses, and Multi-Part/Strip badges), `GET /v1/stations/{station}/digest` (balanced across all 4 movie channels plus Multi-Part Story alerts and `PUBLIC_GUIDE_URL` support), and `GET /v1/stations/{station}/catalog`.
- Android TV (`BumperView.kt`, `GuideGrid.kt`, `GuideActivity.kt`, `TunerPlayback.kt`, `DailySchedule.kt`, `SharedStation.kt`, `StationTiming.kt`, `LibraryMaintenance.kt`, `AppSession.kt`, `MediaItem.kt`): render server-authored promo cards in `BumperView`, play server-assigned synced commercial clips during breaks, cap fallback breaks at 180s, extend horizon to 7 days, add 1-hour EPG lookback in `GuideGrid`, and add in-app Catch-Up / Binge Mode (start from `0:00` with auto-advance to the next sequential episode and `SYNC LIVE` to return).
- `GLOSSARY.md`, `docs/HA-INTEGRATION-PROMPT.md`, `CLAUDE.md`, `docs/agents/`: recorded canonical domain vocabulary, Home Assistant integration prompt, and agent skills configuration.

**Measured.** Against a test library of ~2,400 items (210 movies, 69 series) on a local scratch service:
- Full 7-day Broadcast Week built in 6.9 s across 9 channels (63 channel-days, 5,590 blocks).
- Simultaneous cross-channel duplicates: 0.
- Multi-part episode groups scheduled: 22, split across day boundaries: 0.
- Max between-program commercial break: 180 s, with 248 tight-packed 3-episode sitcom blocks.
- `POST /lifecycle`, `POST /build-week`, `GET /catalog`, `GET /guide` (75 KB HTML), and `GET /digest` all returned HTTP 200.
- `./gradlew :app:assembleDebug` succeeded on JDK 17; `npm run check` passed.

**Half-done.**
- Not yet deployed to the shared service container or installed on the TVs.
- Catch-Up / Binge Mode, 1-hour lookback, synced commercial breaks, and server-authored bumper promo cards are unverified on real TV hardware.
- Home Assistant lifecycle push and Thursday digest email automation live in a separate HA repo (prompt saved in `docs/HA-INTEGRATION-PROMPT.md`).

**Next.** Deploy the updated shared service container (with `JELLYFIN_URL` and `JELLYFIN_API_KEY` env vars), trigger the initial `POST /build-week` to replace `setup.json` with the 9+1 lineup, and install 0.1.39 (40) on the TVs after approval.

## 2026-11-20 (failed streams recorded on the shared service, spinner while tuning)

**Why.** Streams still fail to start on the Sony Android TV, and the TV's own log could not
say why. Its main log buffer is 1 MiB and held about 100 minutes; by the time it was read,
every `VIDEO` line from the failures had been overwritten. The shared service only had the
existing playback observations, which record a bare "failure" with zero timings and nothing
at all when the stream never resolved.

**Found, from the service's playback records and the Jellyfin log.** On the day examined the
TV recorded 55 successful plays and two failures, 46 seconds apart, on two channels:
- a 1080p H.264 remux at 33.6 Mbps, joined about 38 minutes in: no first frame for 30
  seconds, then the stall watchdog stopped it;
- a 1080p H.264 episode at 11 Mbps, joined about 18 minutes in: failed 5 seconds after a
  retune, which is too fast for the watchdog and so was a player error. The same file had
  played on the same TV the day before.

Both were direct play; Jellyfin started no transcode in the three days of logs read. Every
success that day was a file between 0.5 and 2.4 Mbps. Ruled out: the files (both have a valid
Matroska seek index; the remux has a keyframe about every second at the failing offset, with
audio and video interleaved), disk speed (186 MB/s on uncached reads of the remux) and server
load (load average 0.39 when checked that evening). The cause is not established. Two files on two disks failing
within a minute points at the TV or the network path, not the media. Which address the TV
was using for Jellyfin (LAN or Tailscale) was not checked.

The stall watchdog is 30 seconds (`StallWatch.LIMIT_MS`) and was never 60. It was left alone.

**Shipped.** StaticGroot 0.1.38 (39) debug build installed on the Sony Android TV and the
Fire TV Stick. The shared service was rebuilt and redeployed on the same data volume
(library revision, setup and published days read back unchanged; `GET .../failures` answers
with an empty list). The previous image is kept, tagged 0.1.37, for rollback.

**Changed.**
- `server/failure-log.cjs` and `POST/GET /v1/stations/{station}/failures`: the service
  appends each failed stream to `failures.jsonl` in the station folder. Lines older than 7
  days are dropped on every write and never returned, and at most 1,000 lines are kept, so
  the log cannot grow without limit. `GET` returns newest first and adds the title from the
  uploaded catalog. The Dockerfile copies the new file.
- `TunerPlayback.kt`: reports a failure from all four paths: player error, stall watchdog
  (before or after first frame), Jellyfin offering no stream, and the PlaybackInfo request
  failing. The last two were never recorded anywhere before. A report carries the app
  version, device model, channel, item and source ids, direct or transcode, the bitrate and
  height asked for, offset, player error code, exception class names (with the HTTP status
  for a bad response), time since tune, whether a frame showed, time buffering, loads and
  bytes completed, and whether Jellyfin was reached by LAN, Tailscale or another route.
  Exception messages, URLs and addresses are not sent, because they can carry the token.
- `GuideActivity.kt`: a cyan spinner above the status text while `TUNING…` or `BUFFERING…`
  is showing, in the tuner window and fullscreen, so a slow start is visibly still working.
  It is hidden for the end states (off air, playback failed, stream did not start, could
  not tune). No timing or retry behaviour changed.

**Measured.** Against a scratch copy of the service: a valid report is stored, a bad kind
and a malformed cause list get 400, a line dated 8 days back is hidden from `GET` and gone
after the next write while one dated 6 days back stays, 1,005 further posts leave exactly
1,000 lines (397 KB), and `/library` still answers.

**Half-done.**
- Barely run on a TV. After install the Sony warm-launched in 1.6 s and showed a first frame
  by direct play in 2.1 s, then left the foreground 3 seconds later. The Fire TV Stick
  launched with its display asleep and played nothing. Nobody has looked at the spinner, and
  no failure has been recorded yet, so the report path is unverified end to end.
- A failure caused by the network being down cannot reach the service and is not queued.
  A TV on local scheduling (no shared service) records nothing.
- The old playback observations (up to 32 per item, per file) are not pruned by age.

**Next.** Tune a high-bitrate title on the Sony, look at the spinner, and read
`GET .../failures` for the error code and the route. Decide on a
60 second watchdog from what the records show, not before.

## 2026-11-16 (library refresh, rolling schedule horizon, library sync between TVs)

**Why.** Since 0.1.35 a warm launch opens the guide from `launch_snapshot.json` and never
asks Jellyfin for the library again; the snapshot has no expiry. Anything corrected or added
in Jellyfin after the snapshot was first written stayed wrong in the guide. A series whose
Jellyfin metadata had been wrongly matched, then fixed, still showed under the wrong name.
The README also listed the schedule horizon (today plus two days, extended only at launch)
as "background refresh pending".

**Shipped.** StaticGroot 0.1.37 (38) debug build installed on the Sony Android TV and the
Fire TV Stick. The shared service was redeployed with the library route, keeping its data
(same generation, channels and published days).

**Changed.**
- `library/LibraryPipeline.kt`: the load, enrich, pool and lineup steps moved out of
  `MainActivity` so the launch screen and the background refresher run the same code.
  `MainActivity` now delegates to it. Behaviour of the cold launch is meant to be unchanged.
- `library/LibraryMaintenance.kt`: after launch, one low-priority thread wakes every 15
  minutes and (1) reads the shared service's library revision, (2) checks Jellyfin with a few
  tiny count requests plus `MinDateLastSaved`, reloading only changed series and movies, or
  everything after a deletion, a first run, or three days, (3) keeps `HORIZON_DAYS = 3` days
  published, building and publishing the next day after each 03:00 rollover from the freshest
  library. Pools are built only when a reload or a missing day needs them, because a warm
  launch starts with placeholder pools.
- New days read "yesterday" for the don't-repeat rules from the published days (shared by
  every TV) instead of the per-TV `day_history` files, which only record days that TV built.
  Warm-launch builds used no history at all.
- `schedule-service.cjs`: `GET/POST /library` keeps a revision per station. A new content
  stamp raises it. Publishing a new day with an older `libraryRevision` gets 409, so a TV
  with a stale library cannot lock in a day. The catalog upload is refused the same way.
  Requests without the field, and an older service without the route, behave as before.
- Snapshot has an optional `library` block (stamp, revision, last check, counts, last full
  load). Every field defaults, so existing snapshots load. An old snapshot has no record of
  ever being checked, so the first maintenance pass does one full reload.
- Titles on already published days follow the library at once: blocks store only item ids.

**Measured.** Both TVs found their old snapshot had never been checked, so each did one
full reload on its first pass (about 90 seconds after launch), against a library of roughly
2,400 items. Sony: warm launch 1.0 s, whole pass 13 s, of which building pools and lineup 4 s.
Fire TV Stick: warm launch 2.4 s, whole pass 19 s, of which pools and lineup 8 s, app at
about 57 MB PSS, no crash. A show whose metadata had been corrected in Jellyfin after the
snapshot was written now appears under its correct name. The two TVs computed the same
content stamp independently, the service holds it at revision 1, and nothing ping-ponged.

**Half-done.**
- Not yet seen: the next-day build. All three days were already published, so the horizon
  step had nothing to do. It should run for the first time after the 03:00 rollover; check
  that the service has the day three ahead for every channel (`GET .../days/{channel}/{date}`).
- Not yet seen: the incremental path. The first pass had no earlier check time, so it was
  a full reload. The next hourly pass should log `LIBRARY check` with `changed=0` if the
  server honours `MinDateLastSaved`; a nonzero count with no edits would mean it ignores it.
- The Fire TV Stick's display was off during its pass, so playback stutter during a reload
  has not been observed on it.
- The time-based change check uses the TV's clock with a 10 minute overlap. A badly wrong
  TV clock could miss changes; the three-day full reload bounds that.
- A deletion that is balanced by an addition leaves the removed item in the saved library
  until the three-day full reload.
- Items that get a new Jellyfin id (delete and re-add) still turn their published slots into
  station breaks; no remapping by TMDB id.
- No automated tests were added; the project does not use them. Server behaviour was checked
  by hand against a scratch copy (revision bump, stale-library 409, old clients).

**Next.**
- After 03:00, confirm the new day was built and published, and read the `LIBRARY` lines.
- Watch the next hourly `LIBRARY check` for `MinDateLastSaved`.
- Consider letting a slow TV opt out of building days (publish only from the fast one), or
  moving schedule building onto the service. The service has no Jellyfin access today, by
  design, and the pool, packer and reshuffler logic would need porting to JavaScript.

## 2026-11-14 (AV1 and Opus direct play, seek and program info in playback)

**Why.** Captain America and other 2160p HEVC titles timed out in transcode on a Sony
BRAVIA 4K VH22, while the official Jellyfin Android TV client played the same files. The
device profile declared only H.264 and HEVC video, and AAC, MP3, AC-3, E-AC-3, FLAC and
ALAC audio. Files with AV1 video or Opus audio therefore fell back to a server transcode,
which pinned the server CPU and could not keep up with playback.

**Changed.**
- Declared `av1` among the direct-play video codecs and `opus,vorbis` among the audio
  codecs (`DeviceProfiles.kt`). `av1` and `hevc` are declared only when the device reports
  a hardware decoder for them, as HEVC already was.
- Added seek back and forward 30 seconds to the playback overlay and to the remote
  rewind and fast-forward keys (`TunerPlayback.seekBy`, `GuideActivity.kt`). Seeking is
  ignored for commercials and station breaks.
- The overlay shows the episode code and title, minutes left with the program end time,
  and the next program (`GuideActivity.kt`).

**Measured.** On the Sony TV, The Lord of the Rings: The Return of the King (AV1 with
Opus) played by direct play after the change. The Blind Side and Inception did not start,
and their causes are not diagnosed. Before the change, a 2160p title that needed a
server transcode logged a 15 second gap before its second segment.

**Half-done.**
- The overlay styling is pending a redesign. The behaviour works.
- The Fire TV Stick has the build installed but the AV1 profile was not tested on it.
- Direct-play codec list was briefly hardcoded to `h265`, which would have declared HEVC
  on TVs without a decoder. Fixed before release: it is built from the decoder checks again.
- Seeking forward past the transcoded part of an HLS stream may stall. Not measured on a
  transcoded stream. Direct-play files have not shown this.
- Time left uses the wall clock, so it keeps counting down while paused.
- A Last Starfighter file was remuxed on the server from M2TS with DTS audio to MKV with
  E-AC-3 5.1 audio, video copied. Playback has not been verified after the remux. About 50
  other library files carry DTS audio and are unconverted.

**Next.** Redesign the overlay. Diagnose why The Blind Side and Inception fail. Test a seek on a transcoded
stream. Decide whether to batch-convert the DTS files.

## 2026-11-07 (raster PNG launcher icons and banner for Fire OS)

**Why.** On the Fire TV Stick launcher row, StaticGroot still rendered the old square white-bar
placeholder inside gray sidebars. The APK only shipped XML vector drawables for `ic_launcher`
and `tv_banner`, had no raster PNGs in `mipmap-mdpi` through `mipmap-xxxhdpi` or
`drawable-xhdpi`, and `MainActivity` did not declare `CATEGORY_LAUNCHER` alongside
`CATEGORY_LEANBACK_LAUNCHER` with explicit activity `android:icon` and `android:banner`
attributes.

**Changed.** StaticGroot 0.1.36 (37).
- Rendered multi-density raster PNGs from the StaticGroot CRT logo for `ic_launcher.png`
  (`48x48` to `192x192`) and `ic_launcher_foreground.png` (`108x108` to `432x432`) across
  `mipmap-mdpi`, `hdpi`, `xhdpi`, `xxhdpi`, and `xxxhdpi`.
- Rendered raster `tv_banner.png` bitmaps in `drawable-xhdpi` (`320x180`) and
  `drawable-xxhdpi` (`640x360`), removing the vector `tv_banner.xml` and
  `ic_launcher_foreground.xml`.
- Updated `mipmap-anydpi-v26/ic_launcher.xml` to reference `@mipmap/ic_launcher_foreground`
  and added `CATEGORY_LAUNCHER`, `android:icon`, and `android:banner` on `MainActivity`.

**Half-done.** Nothing.

**Next.** Verify the updated launcher tile on the Fire TV Stick home screen.

## 2026-11-03 (warm launch snapshot, program spelling, EPG wrap, and HUD controls)

**Why.**
1. Cold launches when a published schedule was already available took 8.2s on the Sony
   Android TV and 12.3s on the Fire TV Stick before the guide appeared: 4.3s to 5.5s
   re-downloading the entire Jellyfin library on every launch, 1.9s rebuilding all channel
   pools synchronously, and 0.96s to 1.15s fetching 66 channel-days one by one on a single
   thread.
2. UI copy and code mixed British `"programme"` with American `"program"`.
3. Scrolling Down past the last channel wrapped to Channel 1, but pressing Up from Channel 1
   jumped out of the EPG into Settings, so overshooting the bottom or top row by one press
   forced the user into Settings and back to Channel 1.
4. Playback controls and Settings used unstyled default system AlertDialogs, and the last
   tuned channel was not persisted locally on stop or re-synced on resume across devices.

**Changed.** StaticGroot 0.1.35 (36).
- Replaced `"programme"` / `"programmes"` with `"program"` / `"programs"` across Android UI
  copy, logs, comments, server validation/docs, and renamed `ProgrammeBoundary` to
  `ProgramBoundary`.
- Added `LaunchSnapshotStore` (`filesDir/launch_snapshot.json`) persisting the mapped
  library, commercials, active channel definitions, last channel ID, and published day blocks
  keyed by station ID and companion schedule generation.
- Added a two-stage warm launch in `MainActivity`: when a snapshot exists and a schedule is
  available (`!force_regenerate`), `tryWarmLaunch` resolves the active channel from
  `SharedStation.selection()` (falling back to local `DisplaySettings.lastChannelId`) and
  loads today's window for the target channel and its visible EPG rows first, opening
  `GuideActivity` immediately while `completeWarmLaunchInBackground` loads offscreen
  channels, day +2, and any newly rolled-over broadcast day in the background.
- Parallelized cold-start published day fetches across the worker pool, skipped `countItems`
  on non-music movie sections, skipped `GenerationReshuffler.optimize` when all channels are
  already locked, and moved `publishCatalog` off the critical launch path.
- Persisted `lastChannelId` in `DisplaySettings` and pushed `SharedStation.select` on tune
  and `GuideActivity.onStop`, plus re-checked `SharedStation.selection()` on `onStart` so
  switching TVs resumes on the last channel watched.
- Made `GuideNav.previous(index, size)` wrap circularly in both directions and moved Settings
  access from Up-at-row-0 to Left-at-live-column (`slotOffset == 0`) or Menu, restoring focus
  to the exact channel row when Settings closes.
- Replaced the stock playback controls and Settings AlertDialogs in `GuideActivity` with
  themed `GrootBrand` CRT overlays and added Left/Right channel stepping in fullscreen.

**Measured.**
- Sony Android TV: warm launch to `GuideActivity` dropped from 8,200 ms to 736 ms
  (`targetCh=18`, `visibleLoaded=7`), with offscreen channels finishing in the background
  614 ms later and first video frame 1,486 ms after tune.
- Fire TV Stick: warm launch to `GuideActivity` dropped from 12,300 ms to 1,711 ms,
  automatically picking up `targetCh=18` from the companion service selection.

**Half-done.** The very first launch after installing 0.1.35 runs a cold scan once to write
the initial `launch_snapshot.json`; subsequent launches use the warm fast path.

**Next.** Monitor background rollover when the 03:00 broadcast day boundary passes.

## 2026-11-03 (StaticGroot launcher icon and Android TV banner)

**Why.** The Android app still had its initial scaffold artwork: a plain white rectangle on
a black background in both `ic_launcher_foreground.xml` and `tv_banner.xml`, which made the
app hard to recognize on the Android TV and Fire TV launcher rows.

**Shipped.** StaticGroot 0.1.34 (35) debug APK installed and launched on both the Sony
Android TV and the Fire TV Stick.

**Changed.**
- Replaced `ic_launcher_foreground.xml` (`108x108 dp`) with a vector CRT television set in
  the `GrootBrand` Cyberdream palette (`#16181A`, `#3C4048`, `#5EA1FF`, `#5EF1FF`, `#F1FF5E`)
  showing a pixel `SG` monogram inside the screen.
- Replaced `tv_banner.xml` (`320x180 dp`) with the matching CRT television illustration and
  block vector lettering reading `STATIC GROOT TELEVISION` over a scanline card frame.
- Changed `nostalgex_background` in `colors.xml` from `#000000` to `#16181A` so the adaptive
  icon background matches `GrootBrand.BACKGROUND`.
- Bumped Android `versionName` to `0.1.34` and `versionCode` to `35`.

**Half-done.** Nothing.

**Next.** Check the new banner and icon tiles on the Sony Android TV and Fire TV launchers.

## 2026-11-03 (a missing published programme no longer fails the launch)

**Why.** After rolling part of the library, a launch failed outright. Published days are
immutable and shared between TVs, and `SharedStation.resolve` threw an exception for any
programme this user could not see, which the launch sequence does not catch. The tvOS app
has no shared-station code, so this failure only existed on Android.

**Changed.**
- `SharedStation.resolve` turns the slot of a missing programme into a station break
  instead of throwing, so the channel plays commercials until the next programme. Breaks
  that end up side by side are merged. The break's item, used only for the coming-next
  card, is the next programme still on the schedule, else the previous one. A day with no
  visible programmes resolves to empty and the channel shows OFF AIR. Each case logs a
  warning.
- `CLAUDE.md` gained three sections: plan first then change, the workflow (Chad identifies
  a change, the agent proposes, Chad approves, the agent implements, commits and pushes,
  then asks before pushing to devices), and keeping the git tree clean.

**Half-done.** Unverified on a device. The Android build needs JDK 17: the default `java`
here is 27, which Gradle 8.10.2 cannot parse, so `JAVA_HOME` must point at JDK 17 or the
build fails with "27.0.1.0.3". A TV that still has a removed programme will play it while
a TV that lost it plays commercials, because published days are not rewritten.

**Next.** Chad verifies on a device by removing a title from a published channel and
relaunching.

## 2026-11-02 (tests removed)

**Why.** Decision by Chad: this project is developed and verified on real devices, not
through automated tests, and the lineup change had just left the Android tests that read
the real `channels.json` out of date.

**Changed.**
- Deleted the 25 Android unit tests, `filter-golden.json` and the JUnit dependency.
- Deleted the three server tests, the three web smoke scripts and
  `nostalgex-filter-fixture.cjs` (it only generated the Android golden file).
- `npm test` and the `test:*` scripts are gone. `npm run check` keeps the two
  consistency checks (`channels:doc:check`, `changelog:check`), and CI runs it.
- Removed the Android and server test jobs from CI. Updated `CLAUDE.md`, `README.md`,
  `server/README.md` and `docs/REPOSITORY-LAYOUT.md` to stop pointing at them.

**Half-done.** The Swift tests (`NostalgexTests`, `NostalgexUITests`) and the tvOS CI job
were left alone on purpose, since the Swift app is frozen. Android still assembles after
the removal (`assembleDebug` passes). No new APK was installed, because app code did not
change.

**Next.** Nothing blocked. Old DEVLOG entries still mention the deleted tests, which is
accurate history and was not rewritten.

## 2026-11-02 (lineup cut from 131 channels to 19)

**Why.** The guide repeated itself. Many channels filtered the same movie pool with
slightly different rules (seven Christmas channels sharing one 114-title allowlist, five
studio channels, about twelve animation channels, fourteen music-video genres), so the same
titles aired on several channels at once. The goal is a smaller lineup with a better mix,
in a retro cable spirit, with one cartoon channel and one seasonal channel per holiday.

**Shipped.** StaticGroot 0.1.33 (34) debug APK, with `channels.json` v38 bundled,
installed on the Sony Android TV and the Fire TV Stick. The Fire TV connected to the shared
station and loaded the new lineup (23 static channels, 22 shown in November, 3 generated).
The Sony was in standby with the screen off, where Doze rejects all network traffic for the
app (`REJECT_ALL`, blocked reason 2), so it was installed but not verified.

**Changed.**
- `channels.json` v38: 19 year-round channels in 4 bundles (RETRO CABLE, MOVIES, TV, KIDS &
  FAMILY) plus 4 seasonal member channels in the HOLIDAZE (December) and FRIGHT NIGHT
  (October) bundles. Android already pools a seasonal bundle into one in-season channel,
  so the guide shows one holiday channel at a time. Ids now equal numbers for the year-round
  channels, which removes the id/number mismatch the old file had on 81 channels.
- New LATE NIGHT channel (horror plus keyword-matched cult and erotic thrillers, 1975 to
  2009, R blocked before 21:00 like VHS VAULT) because every horror channel used to be
  seasonal, which left no horror outside October.
- SATURDAY MATINEE takes live-action movies from 1930 to 1979. ACTION, SCI-FI & FANTASY and
  CRIME & THRILLERS start at 1980, so a film belongs to one of them, not both.
- TOONS replaces every cartoon, Disney, Pixar, Nickelodeon, DreamWorks and anime channel.
  The anime exclusivity rule now points at TOONS.
- FRESH is now "recently added in the last 30 days" with the premiere scheduling flag. The
  old release-date version (released in the last 6 months) is gone, because the two gates
  cannot be OR'd in the filter.
- ALL TIME GREATS uses `ratingMin: 8` plus the Oscar list as `editorialOverrides`, since a
  rating gate and a title list cannot be OR'd either.
- Dropped outright: all studio, franchise, music-video, sports, arthouse and decade channels.
  Android still generates franchise channels from the library. The music-video pipeline is
  untouched in code and simply has no channels to feed. Sports and arthouse were dropped
  because the library has little of either.
- `channels-memberships.json` remapped from old ids to new ones by
  `scripts/migrate-lineup-v38.mjs` (one-shot, like the v14 migration). 4,742 items kept, 412
  dropped. The stand-up lock (`exclusive: 58`) is kept on purpose so stand-up specials stay
  hidden from every other channel now that STAND-UP is gone. Not rebuilt from TMDB.
- `MAX_GENERATED` lowered from 12 to 4, so library-generated channels do not crowd a
  19-channel guide.
- `CHANNELS.md` regenerated. `README.md` states that the tvOS copy still has the old lineup.

**Half-done.**
- Shared station: the companion server keeps the first setup it receives and the app
  replaces its channel list with the server's, so the new lineup only reaches a TV after the
  station's schedule state is deleted and the first TV republishes. Published days are keyed
  by channel id and the new ids 1 to 19 reuse old ones, so `setup.json`, `selection.json`,
  every day file and the `generation-*` folders were removed (a backup tar of the station
  folder is on the Docker host). `playback/` and `catalog.json` were kept. The station is
  currently empty, so the next TV to launch publishes the setup and sets the station time
  zone. The Sony is set to Edmonton and the Fire TV to Chicago. Before this reset the station
  zone was Edmonton, so launch the Sony first, or delete the schedule state again if the
  Fire TV publishes first.
- The `index.html` lineup region and its channel counts were not regenerated. That page is
  the tvOS marketing copy and the tvOS app still ships 131 channels.
- Android unit tests that read the real `channels.json` (`ChannelConfigTest`,
  `FilterGoldenTest`) were not run or updated. They will not match the new lineup.
- Not checked against a real library. Pool sizes for the new merged channels are unmeasured.

**Next.** Run the guide on both TVs after the station reset and look for thin channels
(FRESH and LATE NIGHT are the likeliest). If a channel is empty, loosen its rules rather
than adding channels back. The tvOS port of this lineup is a later job.

## 2026-10-24 (automatic shared station discovery and lineup sync)

**Why.** A second Android TV (Fire TV Stick, `AFTMA08C15`) showed a different
channel lineup than the first TV. Inspection on device showed
`staticgroot_companion.xml` had only the two empty EncryptedSharedPreferences
keyset entries: the shared schedule service required typing a URL and a 24+
character Bearer token on every TV, so the second device ran local scheduling
(`files/day_history`). Even with the service connected, `MainActivity` dropped
server-registered generated channels (`id >= 1,000,000`) that a second device did
not also generate locally, published empty `blocks: []` days when a device with
an empty pool launched first, and `GuideActivity.onCreate` filtered initial rows
by local `pool.isNotEmpty()` rather than published schedules.

**Shipped.** Companion image `staticgroot-schedules:0.1.29` deployed to the
Jellyfin Docker host (retaining the `staticgroot-schedules` volume, with the
previous container kept stopped as `staticgroot-schedules-old`). StaticGroot
0.1.32 (33) debug APK built and installed on the Fire TV Stick.

**Changed.**
- `JellyfinDiscovery`: probes saved and `BuildConfig.DEFAULT_JELLYFIN_URLS`
  (populated from git-ignored `android/local.properties` with LAN and Tailscale
  addresses) and broadcasts Jellyfin's UDP discovery packet (`"who is
  JellyfinServer?"` on port 7359). Pre-fills the sign-in screen automatically on
  fresh installs and seamlessly switches a saved session between LAN and
  Tailscale addresses on launch.
- `SharedStation.defaultUrl` derives `http://<jellyfin-host>:8787` from the
  signed-in Jellyfin server URL, and `CompanionSettings` enables shared station
  sync by default with no manual URL or service key required. Station identity
  remains the 64-character SHA-256 hash of `serverId|userId`. If port 8787 is
  unreachable on launch, `MainActivity` logs a warning and falls back to local
  scheduling instead of failing the launch.
- `server/schedule-service.cjs` no longer requires a Bearer token by default
  (unless `STATICGROOT_REQUIRE_TOKEN=1` is set) and allows a non-empty day
  proposal to replace an earlier empty `blocks: []` file while keeping non-empty
  published days immutable.
- `MainActivity` keeps all enabled generated channels from the station's
  `setup.json` in the runtime lineup even if the current device did not generate
  them locally, skips redundant `POST /days` calls when a non-empty day was
  already fetched by `GET /days`, and never publishes an empty block list.
- `GuideActivity.onCreate` computes initial schedules before filtering rows so
  channels with published programmes on the server are shown even when the local
  pool is empty.
- `NorthAmericaTimeZone` in `DisplaySettings`: on the Fire TV Stick, Amazon Fire
  OS's `com.amazon.kindleautomatictimezone` writes the resolved timezone
  (`America/Chicago`) to `Settings.Global` (`notifiedTimeZone` and
  `atz_response_provider`) while leaving `persist.sys.timezone` at `GMT`, so
  `ZoneId.systemDefault()` returned `GMT` even though the Fire TV home screen
  showed the right local time. `NorthAmericaTimeZone.deviceZoneId` now reads
  `notifiedTimeZone` / `atz_response_provider` when `ZoneId.systemDefault()` is
  `GMT`/`UTC`. All TVs continue to play the same programme at the same Unix
  timestamp (`AppSession.stationZone`), while each device's guide clock formats
  in its own local timezone.

- `scripts/push-android.sh`: builds the debug APK (auto-detecting JDK 17, the
  Android SDK, and any LAN Jellyfin server via UDP port 7359 when
  `android/local.properties` is absent), installs it over ADB to one or more
  Android TV targets, whitelists `com.tailscale.ipn` from Android TV Doze and
  background restrictions when Tailscale is installed, and launches
  `MainActivity`.

**Verified.** On launch, the Fire TV Stick automatically connected to port 8787
on the Jellyfin host with zero manual settings, matched the existing station
hash, uploaded its catalog, loaded the 366 published channel-day manifests across
the three-day horizon, and updated `selection.json` in `GuideActivity`.

**Next.** Run `./scripts/push-android.sh` from a LAN machine to update the first
TV (`sony-xr-65x90l`) to 0.1.32 (33) and apply the Tailscale standby whitelist.

## 2026-10-22 (station breaks staggered across channels)

**Why.** The ask: when a channel goes to a station break, another channel should
still be showing a programme, so a viewer can switch away. Breaks end on one
shared grid (:00 and :30 for TV, quarter hours for films), so channels with the
same runtimes broke together. A first reading of the ask as "different ad clips
per channel" was wrong; that measurement (random lineups share 10% of ad time
at 131 clips) was dropped and nothing from it is in the code.

**Changed.** StaticGroot 0.1.28 (29), committed but not released. Each channel's break grid is now shifted by
`StationTiming.gridOffset(channelId)`: channel id mod 6, times 5 minutes. A
channel's programmes then start on :05/:35 or :10/:40 and so on instead of
:00/:30, and its breaks end there. The 30 second minimum break, the 10 minute cap
and the 5 minute fallback grid are unchanged; they work from the shifted origin.
Channel 0 keeps the old grid exactly. Swift has no station breaks, so there is
no parity to keep.

Measured with a throwaway harness (`BreakStaggerTest`, deleted after the run, so the
table below cannot be reproduced from the repo): 131 synthetic channels (five runtime shapes:
22 minute sitcoms, hour dramas, films, two mixes) packed by the real `DailyPacker`,
share of channels on a break per minute, 04:00 to 02:00:

| | one shared grid | 6 phases (shipped) | 30 phases of 1 min (not used) |
|---|---|---|---|
| median | 7.6% | 13.7% | 13.0% |
| 95th percentile | 40.5% | 23.7% | 19.1% |
| worst minute | 51.1% | 44.3% | 38.2% |
| minutes with over half on break | 3 | 0 | 0 |

The average share on break is about 13.5% either way, so the gain is flattening
the spikes, not cutting break time. 1 minute phases flatten a little more but put
programmes on :07 and :13, which was not worth it.

**Not changed, on purpose.** Everything is still synchronised at the 03:00 day
change: all channels open the day together and sit in an end-of-day break
together (100% on break for the last 18 minutes at 03:00 in the same harness).
That is the 03:00 decision from the previous entries. Fixing it needs programmes
to cross the day boundary, which the day model does not allow.

**Half-done.** Published days are immutable and are generated up to two days
ahead, so days already published keep the old grid. The change appears as days
are generated, or at once after a forced regenerate (`force_regenerate`).
Other devices on the same station that still run 0.1.27 will publish old-grid
days until they update.

**Not verified.** The harness uses synthetic channels, not the real library or
channels.json pools. `GenerationReshuffler` swaps equal-length runs between
channels; with the grids shifted its runs start at different phases, and I did not
exercise a real swap (the synthetic channels gave it zero swaps). Existing
reshuffler tests pass. No new tests were kept for the stagger itself. The guide with off-grid start times was not looked at on a
TV.

**Next.** Regenerate on a real library and compare the guide against the
numbers above; check a few swaps from the reshuffler keep days whole. CLAUDE.md gives the test command as `./gradlew -p android ...`, but
the wrapper is `android/gradlew`.

## 2026-10-12 (commercials fill long breaks)

**Why.** With the day ending at 03:00, 68 of 210 test days end on a break over an
hour. A break played each commercial at most once, so a long break would run the
Commercials library once and then sit on the station card.

**Changed.** StaticGroot 0.1.27 (28). `CommercialClips.fit` keeps the first round
as before (each clip once, so ordinary breaks never repeat), then continues in
reshuffled rounds with no clip twice in a row until the break is full, leaving
the 10 second ident. Capped at 480 clips a break. A one-clip library still plays
once. Two unit tests: a 1 hour break is filled to within 30 seconds with no
back-to-back repeats.

**Not verified.** Playback of a long break on the TV: no break that long was on
air to watch. Each clip is its own PlaybackInfo request and server session, so a
two hour break means a few hundred of them; load on the media server and the
ads' effect on the stall watchdog are unmeasured. The size of the Commercials
library on the test server was not checked.

**Next.** Tune a channel into its end-of-day break (around 02:00 to 03:00) and
watch a few clips change; check the server log for session churn.

## 2026-10-12 (broadcast day runs 03:00 to 03:00)

**Why.** The previous entry stopped films starting near midnight, but that left a
dead tail before midnight and a cut-off risk. The decision was to let programmes
play through midnight and put the day change, with its long station breaks, at
3 am when almost nobody watches.

**Changed.** StaticGroot 0.1.26 (27). A day now runs from 03:00 to the next 03:00
local time (`LocalDays`). It is still named by its calendar date, and the seed day
number is still that date's midnight, so ordering stays comparable with Swift;
only the window moved. 01:00 on the 13th belongs to the 12th. Generation, the
published-day lookup and the scheduler all use the new boundary. The end-of-day
rule is now strict: a programme starts only if it airs whole (with its mid break)
before 03:00, judged against the latest a break could push its start and checked
again against the real start; otherwise a later one that fits is pulled forward,
and failing that the day ends on a station break. The earlier 75 and 50 percent
allowances are gone.

**Measured after force regenerate (generation 7, 210 channel-days with content).**
Every day starts at 03:00. Last programme cut at the day end: 0 (it was 58 under
the looser rule). Days with a programme running across midnight: 148. Cost: the
day now ends on a long break. Of the 210 days, 124 end on a break over 30 minutes,
68 over 60 and the longest is 120 minutes (median 38). Breaks between programmes
over 10 minutes: 4 of 3,958, up from 1 of 4,056, not investigated.

**Notes.** The change is a relabel of where the layout starts, so the Swift
golden vectors, which pass a day start in, are unaffected. Days published under the
old midnight boundary do not line up with the new one, so a force regenerate is
needed once after installing; the test setup was regenerated. Other TVs must
restart. A day in the DST changeover is 23 or 25 hours long, which the packer
already ignored. The long end-of-day fill is a trade the user chose; a smaller
pool (one long film) gets the longest ones.

## 2026-10-12 (films cut off at midnight)

**Measured.** Channel 14 on 12 and 13 October ended its day with a film starting
at 23:45, so the guide showed it for 15 minutes and the next day opened on a
different title. Across 298 published channel-days, 20 (about 7 percent) ended on
a programme cut to under 25 minutes. The packer filled each day to midnight
without checking that the last programme fitted.

**Changed.** StaticGroot 0.1.25 (26). `withBumpers` no longer starts a programme
when more than a quarter of its runtime (with the mid break) would fall after
midnight. A later programme that fits is pulled forward; if none does the day ends
on a break. Two unit tests. Android-only.

**Not changed.** Published days are fixed, so channel 14 and the other 19 stay
as they are until force regenerated. The break before the last-slot swap uses the
same 30 second minimum as any other. A day can now end on a longer filler break
when nothing short enough exists; not measured on a real library.

## 2026-10-12 (watchdog killed streams that had started)

**Measured.** A 4K HEVC remux with TrueHD and DTS-HD audio (about 84 Mbps) failed
repeatedly on the test TV. Each log showed the same shape: first frame at 26 to
29 seconds, a brief rebuffer, then the stall watchdog stopped playback and recorded
a failure. Cause: the watchdog measured 30 seconds from the start of the tune, not
from the start of the buffering, so any rebuffer after a slow start counted as a
stalled stream. This is a timing bug in the watchdog, not a race.

**Changed.** `StallWatch`: before the first frame the limit runs from the tune;
afterwards from when the current buffering stretch began. Three unit tests.

**Also found.** That file cannot direct play whatever the bitrate cap: its audio
(TrueHD, DTS-HD) is not in the device profile's audio list, so Jellyfin always
transcodes. With HEVC allowed in the transcoding profile the video is copied and
only audio converted, but the first frame still took 22 to 28 seconds on the
server. The "retry as direct play" therefore resolves as a transcode again for
such files and only costs another start. Not fixed: skipping the retry when the
source has no direct-playable audio.

**Not verified.** That the file now plays through on the TV.

## 2026-10-12 (stream quality ladder, 100 Mbps baseline)

**Why.** The 20 Mbps streaming cap was a placeholder (its own comment said "not
measured"), not a decision. It sent every high-bitrate file, including UHD
remuxes up to about 100 Mbps, to a server transcode that a weak transcoder cannot
sustain. tvOS tops out at 40 Mbps, which would not have helped a 90 Mbps file.

**Changed.** StaticGroot 0.1.24 (25). `StreamQuality` ladder: Auto 100 Mbps and 4K
(the default), High 12 Mbps and 1080p, Medium 4 and 720p, Low 1.5 and 480p. The
lower rungs are the tvOS numbers; the top rung is Android's own. Picker in
Settings, saved on the device, applied by retuning the current channel. The rung
sets MaxStreamingBitrate and the transcode height in PlaybackInfo. A learned
setting from the shared service is clamped to the chosen rung, so a remembered
200 Mbps direct-play result cannot override a viewer who picked High. The direct
play retry from the previous entry keeps the chosen height and lifts only the
bitrate.

**Verified.** Android tests (client requests per rung, clamp, retry) and lint
pass. On the test TV a stream resolved as direct play and started in about 2
seconds. Not checked on the TV: the picker itself, and the 90 Mbps remux
direct-playing up front without the 30 second retry.

**Not done.** No automatic step-down: tvOS Auto steps quality down when the
connection cannot keep up; here a stall still only triggers the one direct play
retry. Only the rung the viewer picks applies. Direct playing about 100 Mbps over
Wi-Fi is unmeasured.

## 2026-10-12 (4K remux fails to load: transcode too slow)

**Measured.** A 65 GB 4K Dolby Vision profile 7 remux (about 90 Mbps, FLAC) failed
to load on the test TV. The app caps streaming at 20 Mbps, so Jellyfin transcoded
it: software HEVC decode, HDR tone-map and libx264 on a 4 core i5-3330S ran at
0.45 to 0.5x real time (about 11 fps), so no segment arrived in the 30 second
start window and the watchdog stopped playback. The TV is on Ethernet.

**Changed.** When a transcode does not start within 30 seconds, the same
programme is retried once as direct play with the bitrate cap lifted to 200 Mbps
(`resolvePlayback(forceDirect = true)`, once per item per process). A success is
recorded through the existing playback learning like any other, so the shared
service can offer it as the preferred setting next time. A unit test checks the
request carries the lifted cap and the normal one does not.

**Verified.** On the test TV the file now plays after the retry (reported by the
tester; sustained playback not measured). Direct playing 90 Mbps depends on the
network: unmeasured over Wi-Fi.

**Not done.** The first tune of such a file still waits 30 seconds before the
retry. Choosing direct play up front for files above the cap would remove the
wait but would also direct play over Wi-Fi without a fallback; not decided. The
real fix for transcoding is hardware on the media host.

## 2026-10-12 (green picture on Dolby Vision files)

**Reported.** A tester-side report that Demolition Man plays green.

**Measured.** The file is 4K HEVC Main 10 with a Dolby Vision profile 8.1 record
(ffprobe on the media host), direct played. On the test TV (MediaTek) the player
opened `OMX.dolby.vision.dvhe.st.decoder` for it. A green picture from that
decoder on profile 8 content is a known symptom; the cause on this TV is not
isolated beyond "it uses the Dolby decoder".

**Changed.** `VideoDecoderSelector` answers a Dolby Vision request with the plain
HEVC decoders and drops Dolby-named decoders from HEVC requests, falling back to
the original list when nothing else exists. Profile 8 and 7 keep a normal HEVC
base layer, so they play without the Dolby enhancement. Four unit tests cover the
selection rule. After the change the player opened `OMX.MTK.VIDEO.DECODER.HEVC`.

**Not verified.** That Demolition Man itself now looks right: the channel on
screen at the time of the check was not that file, so only the decoder choice was
confirmed, not the picture. Profile 5 files (no compatible base layer) would still
look wrong and are not handled; they would need a server transcode.

**Next.** Tune Demolition Man (channels 73 or 13) and report whether the picture is
fixed.

## 2026-10-12 (service deployed, station break audit)

**Shipped.** Companion image `staticgroot-schedules:0.1.22` replaced 0.1.19 on
the Jellyfin Docker host, same data volume and token. The volume was backed up
to a tarball on the host first, and the previous container is kept stopped as
`staticgroot-schedules-old` for rollback. The test TV then registered its
generated channels through `POST /setup/channels` and published days for them.
StaticGroot 0.1.23 (24) debug APK installed on the TV.

**Measured.** Published days (530 channel-days, generation 3) before this
change: station breaks were 13.8 percent of airtime. Between programmes: 5,282
breaks, median 9 min, p90 16, p99 39, max 60; 213 of them 20 minutes or longer.
Every one of those 213 ended on a :00 or :30 and followed a TV episode. Cause:
TV starts snap to the next half hour (hourly for the first of a repeated show
block), so a 35 to 50 minute episode waited for the next :00 or :30, and a
55 to 62 minute episode plus the 30 second minimum rounded up to 30 or 60
minutes. Movies were bounded by their quarter hour grid at 15. The long ones
clustered on streaming-network channels, whose episodes run long.

**Changed.** `StationTiming` caps a break at 10 minutes. The next programme
tries its preferred grid (hourly for a show block), then the base grid (half
hour for TV, quarter hour for movies), then the next 5 minute mark, and takes
the first that waits 10 minutes or less. Programmes that end soon enough still
land on the grid, so the schedule re-syncs. This is a deliberate reversal of the
earlier "TV uses half hours regardless of wait length" test, which is rewritten.
A repeated show block no longer forces an hourly start when that costs more than
10 minutes. Android-only: tvOS has no station breaks.

**Verified.** 230 Android tests pass, and one of them checks every possible end
time in a day, for each media type and block mode, gives a break between 30
seconds and 10 minutes. Lint passes. Not measured: the new break distribution
on a real library. A replay of the published sequences through both rules
overstated the old breaks (median 16 against the real 9, because block lengths
are a crude proxy for movie versus TV), so no before and after comparison is
claimed beyond the cap.

**Half-done.** Published days are immutable, so nothing changes until a day is
not yet published or the schedule is force regenerated from Settings, which makes
a new generation (old ones are kept) and other TVs must restart. About 0.2
percent of airtime is the fill from the last programme to midnight, up to 51
minutes on 112 of 530 days; not changed.

**Next.** Force regenerate on the test TV and re-measure from the service data.

## 2026-10-12 (planner tightened after the first TV run)

**Measured.** First run on a test TV against a library of 2,656 items (5
sections): the planner proposed SCREAM (10 items), a 4-item Rambo franchise, a
1,409-episode DRAMA TV and an 808-episode SCI-FI TV. DRAMA TV duplicated the
fixed DRAMA TV channel, and the overlap guard did not catch it because the fixed
channel has exclusions. No Star Trek channel: that library does not hold enough.

**Changed.** Drama and Comedy never get a generated genre channel (too broad,
already covered). A franchise needs at least 600 minutes, not 300, so four short
films no longer repeat all day. After this, the same library proposes SCREAM
(10) and SCI-FI TV (133). The 600 minute and broad genre list are judgement
from one library, not tuned across several.

**Also.** When the service cannot register generated channels (HTTP 405 from the
old image), the app now falls back to the static lineup less off-season
bundles, instead of dropping the seasonal channels too. The service on the test
setup is still the old image, so generated channels are not shown there yet.

**Verified.** Android tests and lint pass; installed on the test TV (0.1.22).
Enrichment did not run on that build: no TMDB key was configured.

**Next.** Redeploy the service image so `/setup/channels` exists. Add TMDB and
OMDb keys to `android/local.properties` and read the `ENRICHMENT delta` line.

## 2026-10-12 (library channels, one seasonal channel, guide wrap)

**Shipped.** Nothing. StaticGroot 0.1.22 (23) builds and passes tests but has not
been installed on a TV. The shared service needs the new image (below) before
generated channels can sync.

**Changed.**
- Bundles are not being ported. On Android every channel in `channels.json` was
  always on, including the Christmas and Scream ones in July. Now the channels of
  any bundle with `activeMonths` leave the lineup, and in season one channel
  takes their place, holding the union of their items and numbered where the
  first of them sat. Season follows tvOS `isInSeason` (September from the 15th).
  The repeat allowance needed no scheduler change: `packDay` already loops a
  pool and `withBumpers` spaces repeats, so a small seasonal pool repeats more.
- Channels derived from the library (`LibraryChannelPlanner`, Android only, not
  in tvOS): a franchise when titles share a leading phrase ("Star Trek" over its
  series and films), one channel for a series of 50 or more episodes, and a genre
  channel per type when a genre is at least 12 percent of that type and holds a
  day of content (movies) or 60 episodes. Guards, each with a test: a shared
  first word alone is not a franchise ("American ..."), filler phrases are not
  ("I Am ..."), a one-word franchise needs a sequel marker ("Rocky", "Rocky
  II"), nested phrases resolve to the shorter one, franchise items are removed
  from genre pools so they do not repeat, kids, horror, documentary and
  reality genres never get one, and a candidate that covers 80 percent or more
  of an existing channel is skipped. At most 12 generated channels.
- Generated channels keep their id (a hash of the spec, from 1,000,000), number
  (from 300, first free) and name in `generated_channels.json`, and stay while
  they hold 3 items, so a library change does not make channels flicker.
- Shared station: the service refused days for channels not in the saved setup,
  and setup could not grow. New `POST /v1/stations/{station}/setup/channels`
  appends channels with ids from 1,000,000 and never changes existing ones, so
  every TV ends up with the same names and numbers. If the service is older and
  refuses, generated and seasonal channels are left out and the launch continues.
- Guide wrap: Down already wrapped the selection. The window now scrolls through
  the seam, so channel 1 appears under the last channel instead of the list
  jumping to the top. Up from channel 1 still goes to Settings, as the tvOS
  tests require. The arithmetic is in `GuideNav` with tests.

**Verified.** 227 Android tests (was 198) and 16 server tests (was 14) pass.
Assembly and lint pass; both channel smoke scripts pass. Server README has the
new endpoint.

**Not verified.**
- Nothing has run on a real library. The planner's thresholds (12 percent, 50
  episodes, 300 minutes, overlap 80 percent) are judgement, not measured. The
  `LINEUP` log line names every generated channel and its size: that is the
  measurement to take, and false positives such as an accidental franchise are
  the thing to look for.
- The wrap is verified as arithmetic, not on a remote. The report that it did not
  wrap could not be reproduced from the code, so if it still misbehaves on the TV
  the cause is elsewhere.
- Generated channels have not met a real shared service, and the overlap
  reducer treats them like any channel.
- Swift untouched and not run.

**Half-done.** No TV-side screen to turn generated channels on or off; the
`enabled` flag on the service is honoured but only settable through its API.
Franchise detection uses titles only, with no TMDB collections.

**Next.** Deploy the service image with the new endpoint, run a debug build and
read the `LINEUP` line. A person needs to say whether a generated channel
should ever be removable from the TV.

## 2026-10-11 (enrichment, music genres, multi-part movies)

**Shipped.** Nothing. StaticGroot 0.1.21 (22) builds and passes tests but has not
been installed on a TV, and no TMDB or OMDb key was available, so the enrichment
and music-lookup network paths have never run against the real services.

**Changed.**
- Rule filter enrichment was never wired in. `MainActivity` called `buildAll`
  with no enrichment, and the lookup was keyed by Jellyfin item id where tvOS
  keys by TMDB id (episodes share their show's record). Every keyword, network,
  production-company and OMDb rule therefore matched nothing. Now ported from
  tvOS `EnrichmentService`/`TMDBService`/`OMDBService` into `enrichment/`, keyed
  by TMDB id, with an IMDb id on `MediaItem` for the OMDb lookup.
- Static count from `channels.json`: 6 of 131 channels cannot fill without
  enrichment (BIOPICS, FOREIGN FILMS, MIDNIGHT, CULT CLASSICS, TOON TOWN, SPY
  GAMES), 3 more are keyword-gated, and 35 take enrichment as an extra OR
  criterion. The other 87 do not depend on it. Earlier estimates that counted
  `studios` overstated this: that field is native Jellyfin data.
- No Supabase layer. A JSON cache in app storage stands in for it, keyed by TMDB
  id. Two differences from tvOS follow from that: a 90 second budget per launch
  (the remainder is picked up on later launches, saved every 250 titles), and
  OMDb is not re-asked for 30 days about a title it already answered, so titles
  with no rating do not spend the free daily quota on every launch.
- Keys come from `local.properties` or the `TMDB_API_KEY` and `OMDB_API_KEY`
  environment variables into `BuildConfig`. Empty means skip, as on tvOS. A key
  compiled into an APK can be read back out of it, same as tvOS Info.plist.
- Music videos: ported `MusicTitleParser` and `MusicYear` so title and artist are
  split from ripped filenames, and the guide, info panel, up-next and coming-next
  show "Artist · Song".
- MusicBrainz and Deezer ported (`MusicBrainzClient`, `DeezerClient`,
  `MusicEnrichmentService`), with the tag and genre vocabulary maps and the 1 per
  second and 4 per second spacing tvOS uses. At about 2 MusicBrainz requests per
  video a large library takes tens of minutes, so the pass runs on one background
  thread after the guide opens (tvOS also defers it past tune-in), saves every 25
  rows, and its results are applied on the next launch. Cached rows are applied
  to items before the pools build, so genre and decade channels fill from them.
  Differences from tvOS: a lookup that fails (as opposed to finding nothing)
  caches no row, where tvOS pins a degraded row for 90 days, and five failures in
  a row end the pass; Deezer's checked stamp is set only when Deezer answered.
- A music library is asked for `MusicVideo` items as well as `Movie` only when the
  server reports at least one. tvOS requests `Movie` only, so this is not parity:
  an earlier note here called it a gap, and that was an inference. With none
  present the request is identical to tvOS. Unmeasured on a real server.
- Multi-part movies: ported `MultiPartStack`. A movie whose sources all carry
  distinct part markers is scheduled at the summed runtime and plays disc to
  disc. A tune-in offset is mapped into the right disc, and the mid-break check
  adds the disc's start so a second disc is not read as a position near zero.
  Other multi-source items now play the highest-bitrate source (tvOS
  `bestMediaSource`) instead of whichever came first. Single-source items send
  the same PlaybackInfo request as before.
- Back in the guide now goes to the playing channel, then leaves the app (tvOS
  `GuideExitAction`). It used to open Settings every time, so Home was the only
  way out. Settings stays on Menu and the button above the first row.
- A Keystore failure no longer crashes the app. `SessionStore` and the companion
  settings go through `SecurePrefs`, which clears an unreadable file and, if the
  master key itself is bad, recreates it. Result is a sign-in, not a crash loop.
- Removed `PlaybackLog.kt`: unused, and it logged exception text that can carry
  token-bearing URLs.
- CI gets `android-unit-tests` and `server-tests` jobs. Docs: `server/README.md`
  had an empty API heading and an incomplete endpoint table; `build.gradle` is
  `build.gradle.kts` in CLAUDE.md and the README.

**Verified.** 198 Android unit tests (was 126) and 14 server tests pass. Debug
assembly and lint pass. `nostalgex-filter-smoke.mjs` 53 of 53 and
`nostalgex-schedule-order-smoke.mjs` 12 of 12. New tests carry the tvOS cases for
the music parser, year rules, `MultiPartStack` and `GuideExitAction` as written.
Gradle needs JDK 17: with the machine default (JDK 27) it fails with just "27".

**Not verified.**
- Real-library effect of enrichment. Debug builds log
  `ENRICHMENT delta: channelsWithItems +N, channelsWithDifferentPool=M` after the
  first keyed launch. That is the measurement to take; no number exists yet.
- TMDB and OMDb live behaviour, including how many launches a large library
  needs to finish, and whether the 90 second budget is right on a TV.
- Swift tests were not run (no macOS here). The Swift side is unchanged.
- Multi-part playback on a real stacked movie, and the CI workflow itself.
- Parity deviation: on tvOS the Jellyfin music path reads the filename year from
  the already-cleaned title, which has lost it. Android reads the raw name, so a
  "(1988)" suffix now wins as the Swift tests describe. Not confirmed against
  Swift on the same input.

**Half-done.** The music pass has no live run: how long it takes, how many of a
real library it names, and what share of titles end with a useful genre are all
unmeasured (tvOS measured 47 of 60 resolved by Deezer on one library). Its
results show up one launch late by design. Version picking is automatic only.
Bundles, Emby and Plex are not started.

**Next.** Run a debug build with keys against a real library and record the
enrichment delta line and the `MUSIC done` line here. A person needs to supply
TMDB and OMDb keys and decide whether the Android privacy text should mention
that titles and artist names go to TMDB, OMDb, MusicBrainz and Deezer before a
public build.

## 2026-10-11 (session checkpoint)

**Changed.** Committing the work through StaticGroot 0.1.20 (21): left-aligned
GROOT header, protected programme endings, series catalog and overlap audits,
generation-time block-preserving reshuffling, and the ordered-series programming
design. The APK was installed on the test TV during development; the companion
catalog endpoint was deployed previously. This checkpoint does not change the
running service or regenerate published schedules.

**Verified.** 126 Android unit tests and 14 server tests pass. Debug assembly and
lint passed during the generation update. Diff whitespace checks pass.

**Half-done.** Rolling prime-window freshness, server-owned series progression,
autonomous horizon extension and adaptive transcoding remain pending. Generation
reshuffling has synthetic regression coverage but its real-library improvement
has not been measured. Complete programme-end verification is still needed.

**Next.** Implement the server airing ledger and prime-window exposure scoring,
then the staggered first-run planner documented in `docs/EPISODE-PROGRAMMING.md`.

## 2026-10-10 (generation overlap reduction and freshness follow-up)

**Changed.** StaticGroot 0.1.20 (21) performs a generation-only overlap-reduction
pass using the 60% shared-airtime threshold in two-hour windows. It swaps complete
equal-duration series/programme runs, keeping episode order inside each run,
commercials, continuation offsets and clock alignment. TV runs move only to hourly
starts and premiere channels stay anchored. Existing published days are fetched
first and locked; new days can be optimized against them. Explicit regeneration
optimizes the replacement horizon before publishing. No automatic merging.

**Verified.** Assembly and 126 Android unit tests pass. Synthetic tests verify
an overlapping pair moves intact, continuous timing and locked published references.
This bounded heuristic is not guaranteed to find every improving arrangement;
it only swaps compatible-length runs and samples twelve fixed windows each day.

**Half-done.** Rolling prime-window freshness remains a documented follow-up in
`docs/EPISODE-PROGRAMMING.md`. Existing history is local/yesterday-based, not a
server-owned exposure policy. The required ledger should derive from published
schedules, separate prime-window exposure from overnight reruns and avoid counting
both old and regenerated allocations. Ordered first-run progression is still pending.
Changes are uncommitted on `master`; actual overlap reduction on the TV has not
been measured and published days remain unchanged until explicit regeneration.

**Next.** Build the server airing ledger, configure station prime windows and use
least-recently-exposed eligible titles there without shifting published promises.

## 2026-10-10 (two-hour series-airtime overlap)

**Shipped.** StaticGroot 0.1.19 (20) debug APK installed and companion image
`staticgroot-schedules:0.1.19` deployed retaining station data. Changes are
uncommitted on `master`.

**Changed.** The viewing-overlap audit flags 60% shared programming across two
hours (72 minutes), grouped by series rather than episode ID. A catalog uploaded
by Android carries stable Jellyfin series IDs. Airtime is clipped to the window;
breaks and off-air time are excluded, with the full two-hour denominator retained.
The report measures shared programming mix, not necessarily simultaneous episode
collisions. Existing published times are not changed by catalog upload or audit.
No channels are merged automatically.

**Verified.** Five audit tests cover series identity across different episodes,
the exact 60% threshold, clipping, off-air exclusion and the original long-window
metrics. Fourteen server tests and 124 Android tests pass; debug assembly succeeds.
The deployed audit used the uploaded catalog with no unresolved item identities.
The pair reported by the user did not meet the threshold in the later window
sampled; the original observation window has not been reproduced. Personal
library-derived report contents are not copied into this public log.

**Next.** Sample successive two-hour windows and review consistently overlapping
channels before consolidation. Ordered first-run slots and episode pairs remain
unimplemented.

## 2026-10-10 (ordered series programming direction and overlap audit)

**Changed.** `docs/EPISODE-PROGRAMMING.md` records the next scheduling model:
staggered station-wide first-run series slots, one home channel per series,
ordered episode pairs, separate first-run/rerun cursors and no independent shifting
of an episode inside a pair. Pair slots retain :00/:30 alignment. Publishing a
future day must allocate progression once; viewing, another device or regeneration
must not accidentally consume the next pair. The window and overflow roster still
need decisions. This model is documented, not implemented.

`server/channel-audit.cjs` adds a read-only overlap report for active published
manifests. It counts unique aired items, excluding bumps, repeat frequency and
continuation segments. Near-duplicate recommendations require 90% coverage both
ways and at least three shared items. Three synthetic audit tests pass. An audit
was run on the deployed service through a temporary script; no station files or
channel settings were changed. Personal-library counts and report contents are
not copied into this public log.

**Half-done.** The report measures scheduled overlap, not full eligible pools.
Episode order still uses the existing shuffle. Progression cursors, series IDs,
the staggered timetable and first-run home-channel allocation remain to build.
Changes are uncommitted on `master`.

**Next.** Implement stable series identity and ordered pairs, then a server-owned
staggered slot planner and progression transactions. Review full-pool overlap
before proposing channel consolidation.

## 2026-10-10 (do not truncate programme endings)

**Shipped.** StaticGroot 0.1.18 (19), debug APK installed on the test TV.
Assembly, lint and 124 Android tests pass. Changes are uncommitted on `master`.

**Measured.** A programme transitioned to a bumper at media position 2,460 seconds
(41 minutes) with no preceding natural-ended state. The tick loop treated the final
scheduled segment's estimated end as a mandatory media cutoff, just like a planned
midpoint intermission. This could discard remaining content when metadata and
actual file duration differed, or a stored block was shorter than the file.

**Changed.** Only an explicit midpoint break for the same item can interrupt media
at a scheduled offset. Final segments wait for Media3's natural end. Late completion
consumes inter-programme bumper time instead of truncating the ending. Three
regression checks cover a synthetic 41-minute estimate with three minutes of actual
content left, the intentional midpoint boundary and filler consumption.

**Half-done.** The reported episode's full ending has not been observed after this
fix. Published schedule estimates are unchanged; if a file overruns all available
filler, playback can run late rather than cut the content. Accurate runtime and
cross-device late-playback reconciliation remain follow-up work.

**Next.** Verify the complete episode ending and subsequent bumper on hardware.

## 2026-10-10 (header logo alignment)

**Changed.** StaticGroot 0.1.17 (18) left-aligns the GROOT header mark with the
programme information instead of centering it in the available navigation width.
The shared renderer accepts alignment explicitly; station bumpers retain their
centered composition. Changes are uncommitted on `master`.

**Shipped.** Debug APK built and installed on the test TV. Visual confirmation
is pending.

**Next.** Check header alignment on the TV.

## 2026-10-10 (playback controls and session commit)

**Changed.** StaticGroot 0.1.16 (17) adds a D-pad playback menu with Pause/Play,
Return to live and a saved captions toggle. Fullscreen OK or Up opens the menu;
Settings also exposes it. The Play/Pause remote key toggles playback directly.
Pause holds the station-break countdown as well as video, and resume excludes
the paused interval from playback-learning measurements. Return to live retunes
at the current station-clock position. Captions enable available Media3 text
tracks with the device language preference; server-side subtitle burning and
external subtitle acquisition are not implemented.

**Shipped.** Debug APK 0.1.16 (17) installed on the test TV. Assembly, lint,
121 Android tests and nine server tests pass.

**Half-done.** Hardware verification of pause, live return and captions is pending.
All accumulated Android tuner, station scheduling, companion deployment and
playback-learning work is being committed and pushed to `master` under Batman.
Adaptive quality stepping and encoder-speed collection remain unfinished.

**Next.** Verify controls and actual subtitle availability on the TV, then finish
the adaptive playback work using the stored observations.

## 2026-10-10 (persistent playback learning and malformed media investigation)

**Shipped.** StaticGroot 0.1.15 (16) debug APK installed, companion
`staticgroot-schedules:0.1.15` deployed retaining its data volume. Changes remain
uncommitted on `master`.

**Changed.** Playback profiles persist separately from schedule generations. Keys
include Jellyfin item, source freshness (ETag/source/size/runtime) and decoder class.
Android records startup, playhead progress, wall time and attempted bitrate/height.
Settings become preferred after at least 30 seconds of near-real-time playback;
failures invalidate matching preferences. Matching profiles are retrieved on later
negotiation. Media changes and different decoder classes do not inherit stale
results. Sources with no ETag are not reusable. No tokens or stream URLs are stored
in profiles. FFmpeg encoder speed remains null until a separate collector exists.

**Measured.** A reported failing 720p HEVC/AAC fixture has frame-RPS errors and
an invalid EBML number at the same file offset across server attempts, often with
zero output frames. A direct attempt on the TV also returned an I/O failure. This
is evidence of malformed source/container data, not just a slow encode. Another
item initially examined was identified as a different title and excluded from
that diagnosis. No source file was modified.

**Verified.** 121 Android tests and nine server tests pass. Profile tests cover
restart persistence, capability/source separation, rejecting short success samples
and invalidating failed preferences. Assembly and lint pass (lint before the final
failure-cache adjustment). Deployment and APK installation succeeded.

**Half-done.** Adaptive quality stepping, background library probing, encoder speed
collection and real-device profile persistence verification remain pending. Time
Trax is diagnosed but not repaired; lowering output quality cannot fix corrupt
input data. PlaybackInfo remains necessary for current source/session validation.

**Next.** Verify profile records on the server after a sustained TV session and a
failure, then wire encoder measurements and quality selection. Investigate a clean
source or non-destructive remux of the malformed fixture with explicit approval.

## 2026-10-10 (UHD seek and GPU investigation)

**Measured.** The failing UHD conversion uses software `libx264`, two threads,
HDR-to-SDR tone mapping and a 2560-pixel scale. The inspected FFmpeg command has no
`-ss` and starts HLS numbering at zero. It generated 22.60 seconds in 75.69 seconds
(0.299x real time). Client seeking to a later segment can therefore worsen startup;
even an efficient server seek would not fix the below-real-time throughput.

The Docker host GPU is NVIDIA GK107M, GeForce GT 640M Mac Edition. It predates
hardware HEVC decoding. The container has the render device mapped, but the VA-API
probe fails loading the nouveau video driver. No working GPU acceleration was
established. No server configuration or app playback behaviour was changed.

**Next.** Test a pre-converted compatible version or an explicitly lower-resolution
transcode on the same input. Measure startup and sustained play separately. A proper
seek path and a fast enough encode are both needed for scheduled UHD tune-in.

## 2026-10-10 (shorter single-film breaks and UHD stream diagnosis)

**Shipped.** StaticGroot 0.1.14 (15) debug APK installed on the test TV and
companion image `staticgroot-schedules:0.1.14` deployed with the existing volume.
Assembly, 119 Android tests and six server tests pass. Changes are uncommitted.

**Changed.** Single-film channels now insert at least five minutes of station
programming before a repeat, rather than an hour, followed by quarter-hour
alignment. The server validator uses the same five-minute spacing. Existing
published days are preserved: Force regenerate is required to adopt the shorter
breaks. Hourly TV-block alignment and other start rules are unchanged.

**Measured.** Active published schedules contained 271 inter-programme breaks
longer than 15 minutes; the longest was 4,440 seconds (74 minutes), caused by
single-film spacing plus alignment. A reported failing UHD fixture was MKV,
3840x2160 HEVC Main 10, Dolby Vision Profile 7/HDR10, about 89 Mbps video, stereo
24-bit FLAC. Its H.264 software transcode ran at about 0.31x real time, insufficient
for sustained playback. Jellyfin hardware acceleration is configured as none.
No GPU, encoding, media-file or bitrate settings were changed by this session.

**Next.** Regenerate and measure the new break distribution. Inspect GPU capabilities
and test hardware transcoding or a compatible lower-bitrate version for the UHD
fixture. The failing stream is diagnosed, not fixed.

## 2026-10-10 (channel return, commercial refresh and HEVC negotiation)

**Shipped.** StaticGroot 0.1.13 (14) debug APK installed on the test TV. Assembly,
lint and 119 unit tests pass. Changes remain uncommitted on `master`.

**Changed.** Settings has Return to playing channel, which restores that guide row
and current-time window without retuning, plus Previous channel, which swaps to
the last tuned channel. The remote Last Channel key uses the same action. Settings
content scrolls to keep the growing list reachable with a D-pad.

Refresh commercials only reads the Commercials library and replaces the local ad
pool for subsequent breaks. It leaves programme pools, airing times and published
manifests untouched. Synthetic transport tests verify only the commercial library
is fetched and sub-minute runtime is retained. A failed refresh retains the old pool.

**Measured.** A failing film's Jellyfin transcode log reported HEVC frame-RPS errors
and zero output frames after 5.44 seconds. The app had advertised H.264 only, forcing
server conversion of HEVC. Android now queries MediaCodecList and advertises HEVC
direct play only when the device exposes a decoder, retaining H.264 for server
transcodes. Synthetic tests verify both device profiles. This is not yet a confirmed
fix for the failing film; malformed HEVC may fail on the device too.

**Half-done.** Return actions, refreshed commercial playback and direct HEVC on the
reported film need hardware verification. The app does not repair media files or
change Jellyfin hardware acceleration. Existing stream/session handling limitations
remain.

**Next.** Retry the reported film with this build and compare first-frame/playhead
measurements with the server's transcode output. Check a commercial refresh without
changing published schedule hashes.

## 2026-10-10 (force regeneration and balanced movie repeats)

**Shipped.** StaticGroot 0.1.12 (13) debug APK installed on the test TV.
Companion image `staticgroot-schedules:0.1.12` replaced the deployed container,
retaining its persistent volume and service key. Changes are uncommitted on `master`.

**Changed.** Movie channels no longer stop scheduling after one showing per day.
Version-deduplicated pools are rotated in balanced rounds, choosing least-aired
movies and avoiding the previous movie when alternatives exist. Additional rounds
are used only to fill the day. A one-film channel inserts at least an hour of
station content before replaying it. Breaks and midpoint continuations are not
counted as new showings. There is no hard two-showing cap: larger pools need fewer
rounds and small pools need more.

Settings includes Force regenerate schedules. It reloads the library, rebuilds
three days and sends a complete replacement to the companion. The server validates
an isolated generation and changes its active pointer only after all days pass.
Old files remain for rollback/inspection. Invalid replacements leave the active
lineup unchanged. The dialog warns that regeneration changes advertised times;
other TVs need to restart. Stale clients are rejected when publishing new days
against an old generation.

**Verified.** Six server tests and 117 Android tests pass, including balanced
rotation, no consecutive repeats, version deduplication, one-film spacing,
atomic regeneration, stale-generation rejection and failed-regeneration retention.
Debug assembly and lint pass. Server redeployment and APK installation succeeded.

**Half-done.** The force-regenerate UI has not been exercised on hardware. Existing
published real schedules remain active until the user invokes regeneration. The
two-showings target is approximated by balanced least-aired rotation, not by a
global optimisation of airtime slots. Shared horizon refresh remains pending.

**Next.** Force regenerate on the TV and verify another device loads the same
generation. Measure per-channel repeat distribution and filler against real pools.

## 2026-10-10 (companion deployed alongside Jellyfin)

**Shipped.** Companion image `staticgroot-schedules:0.1.11` deployed as container
`staticgroot-schedules` on the Jellyfin Docker host, serving port 8787 with
restart-unless-stopped and persistent volume `staticgroot-schedules`. A generated
service key is kept outside the repository. The existing StaticGroot 0.1.11 (12)
TV installation is configured through its encrypted service settings.

**Verified.** Missing authentication gets HTTP 401. An authenticated synthetic
day survived a container restart and a conflicting publication unchanged.
The TV published/retrieved 393 manifests (131 channels across three days), then
the container and TV app were restarted. The SHA-256 digest of all published day
files was identical before and after, demonstrating that advertised times were
not regenerated on this round trip. Most service requests completed in 6-12 ms
on the tested LAN.

**Half-done.** A second physical TV has not been configured or tested. Initial
schedule proposals still come from Android; autonomous scanning and background
horizon extension remain pending. No changes were made to the Jellyfin container.
Repository changes remain uncommitted on `master`.

**Next.** Configure the second TV with the same service key and Jellyfin user,
verify the last tuned channel and future airtimes, then implement horizon refresh.

## 2026-10-10 (movie repeat guard and shared station service)

**Changed.** StaticGroot 0.1.11 (12) limits movies to one showing per channel per
local day, deduplicating by TMDB identity or normalized title/year. A midpoint
continuation is part of the same showing. After the pool is exhausted the channel
fills with station breaks rather than repeating a movie. Music-video rotation is
excluded from this rule. A movie may return on a later day; this is not a lifetime
ban on repeats.

`server/` contains a standalone Node companion and Dockerfile. It persists shared
channel definitions, enabled flags, station time zone, full day manifests and last
tuned channel. The first published day wins; later clients cannot overwrite its
times with a new pool or proposal. Setup flag updates use version checks. Requests
require a service key; Android stores the URL/key in encrypted local preferences.
The service never receives Jellyfin credentials. Android Settings exposes the
connection, and launch retrieves today plus two following days before showing the
guide. Shared mode refuses to invent local days outside that horizon.

**Verified.** Four Node tests cover restart persistence, conflicting device proposals,
duplicate-movie rejection versus midpoint continuation, setup version conflicts and
HTTP authentication. Android assembly, lint and 116 unit tests pass, including
movie version/wrap deduplication and published-day precedence.

**Half-done.** Changes are uncommitted on `master`. The service has not been
deployed on the Jellyfin host or verified with two TVs. Clients still compute the
initial candidate schedules; the service is a persistence/publication authority,
not an autonomous Jellyfin scanner. Background horizon extension is not implemented;
restart at least every two days. Last-channel synchronization is best effort.
Station setup uses the same Jellyfin server/user on all devices. This continues
the live station clock, not a paused private bookmark. Time gates and DST edge
cases need further integration checks before shared scheduling is production-ready.

**Next.** Deploy using `server/README.md`, configure both devices, and verify that
a published programme two hours ahead remains unchanged across restart and device
switch. Then add background horizon refresh and server-owned library scanning.

## 2026-10-10 (TV half-hours and hourly repeated-show blocks)

**Shipped.** StaticGroot 0.1.10 (11), debug APK installed on the test TV.
Assembly and 114 unit tests pass. Changes remain uncommitted on `master`.

**Changed.** Corrected the requested TV station rule: ordinary episode starts
use the next :00 or :30; the 14-minute/quarter-hour fallback is removed. When a
new run contains two or more consecutive episodes of the same series, its first
episode starts on the next hour. Subsequent episodes in that run use half-hours.
Movie starts remain quarter-hour aligned. The minimum ident and midpoint breaks
remain part of the elapsed schedule. Tests cover the first/repeated episode
distinction and ordinary series switches. Real commercial transitions still
require hardware validation.

**Next.** Verify the corrected TV grid and a commercial break with the library.

## 2026-10-10 (Commercials library and mixed station slots)

**Shipped.** StaticGroot 0.1.9 (10), debug APK installed on the test TV. Changes
remain uncommitted on `master`.

**Changed.** Libraries named Commercials, ignoring case and surrounding spaces,
are loaded separately and never feed regular channel pools. Commercial runtime is
kept in seconds so 15- and 30-second clips are not dropped by minute rounding.
Breaks fit whole clips without repetition inside a break and reserve ten seconds
for the GROOT ident. Missing clips, no fitting clips and playback failures fall
back to the animated station card. Break deadlines cap playback so ads cannot
push the next programme indefinitely. No YouTube integration or downloading.

The requested station rule replaces the previous half-hour rule: movies use the
next quarter-hour. TV uses the next hour when the wait is at most 14 minutes;
otherwise it uses the next quarter-hour. The minimum inter-programme ident is
30 seconds. Runtime includes one scheduled 60-second midpoint break for movies
and episodes longer than 30 minutes. The second segment stores the original-media
offset, so tuning after the break and resuming do not count commercial time as
programme content. This is a StaticGroot-specific extension, not Swift parity.

**Verified.** Assembly, lint and 112 unit tests pass. Synthetic checks cover the
14-minute TV threshold, quarter-hour movie starts, short clip duration, fitting
clips with an ident tail, midpoint segments and content offsets. Installation
succeeded. Actual commercial playback, failure fallback, programme pause/resume
and the full station-clock transition have not been verified with a commercial
library. HLS playback remains limited by the existing segment stalls.

**Next.** Add a Jellyfin video library named Commercials, rescan, then verify a
short ad-to-ident-to-programme transition with a direct-play fixture. Confirm
midpoint resume against a known frame/time before relying on long sessions.

## 2026-10-10 (half-hour starts and animated filler)

**Shipped.** StaticGroot 0.1.8 (9), debug APK installed on the test TV. Changes
remain uncommitted on `master`.

**Changed.** Station breaks now fill the gap to the next local half-hour boundary,
including a minimum 30-second ident. A 22-minute episode receives eight minutes of
filler. A programme ending exactly on a boundary receives a 30-minute break to
preserve the ident before the following boundary. This is an explicit StaticGroot
schedule extension, not upstream schedule parity. Actual natural ends calculate
the break deadline from the current clock before starting the next programme.
The bumper pulses the original GROOT mark and moves a blue sweep through the
background, with a minutes-and-seconds countdown. Animation stops when hidden.

The first keypress during an idle crawl is consumed to stop scrolling and select
the channel nearest the visible centre, including fractional scrolling and wrap.
The next keypress performs navigation or tuning. It no longer jumps to the tuned
channel.

**Verified.** Debug assembly, lint and 108 unit tests pass. Timing checks cover
half-hour starts, preserved episode runtime, minimum-ident boundary behaviour,
contiguous coverage and midnight clipping. Navigation checks cover fractional
centre selection and wrapping. Hardware animation and natural transitions are
not yet verified.

**Next.** Verify a full filler-to-programme transition and crawl interruption on
the remote. Commercial clips are a follow-up: prefer a user-curated local Jellyfin
library, fitting whole clips into the remaining break and filling the tail with
the station ident. YouTube links are a discovery source, not a reliable scheduled
stream; importing files should be an explicit user action for material they can use.
No commercial fetching or downloads are implemented.

## 2026-10-10 (original GROOT mark and Cyberdream palette)

**Shipped.** StaticGroot 0.1.7 (8), debug APK installed on the test TV. Changes
remain uncommitted on `master`.

**Changed.** The generic ASCII wordmark is replaced with the owner's original
nine-line shaded-block GROOT mark, referenced from `system/groot-splash.sh` in the
personal scripts repository. Header and bumper share one renderer with a monospace
font to preserve the block alignment. The script `system/sync-colors.sh` identifies
Cyberdream as the palette; app surfaces now use its charcoal `#16181a`, raised
surface `#3c4048`, blue `#5ea1ff` and cyan `#5ef1ff`. Blue marks focus and the logo;
cyan marks the time indicator, progress bar and Settings label. Channel colours
continue to distinguish individual channels.

**Verified.** A TV screenshot confirmed the block glyphs render correctly, the
blue/cyan palette appears, and both upcoming-programme lines fit below the synopsis.
Assembly, lint and 104 unit tests pass. Bumper use of the shared logo renderer is
implemented but not captured on device.

**Next.** Observe a station bumper with the new mark and continue playback repairs.

## 2026-10-10 (preview crop, idle crawl and programme information)

**Shipped.** StaticGroot 0.1.6 (7), debug APK installed on the test TV. Changes
are uncommitted on `master`.

**Changed.** Preview always center-crops to fill 4:3, including when Retro Mode
is off. Retro Mode controls CRT effects and fullscreen cropping. After 30 seconds
without input the guide crawls upward at one row per eight seconds, wrapping at
the end without retuning playback. Input restores the selected row. Fullscreen
and Settings pause the crawl.

Android channel labels replace Nostalgex with StaticGroot; shared identifiers and
filter rules are unchanged. The header has an ASCII GROOT wordmark. Programme
information now includes Jellyfin's episode/movie overview, coloured metadata,
airtimes, minutes remaining, a progress bar and the next two programmes.

**Verified.** Device screenshots confirmed cropped video filling the preview,
the ASCII logo, StaticGroot channel labels, the synopsis, and upward guide movement
while the same programme kept playing. Debug assembly and 104 unit tests pass;
lint passed before the final spacing-only adjustment. A screenshot showed up-next
clipping, so text size and synopsis length were reduced; the final adjusted panel
has not yet been captured. Existing HLS limitations still apply.

**Next.** Check final information-panel readability and crawl interruption with
the physical remote; continue playback and full-manifest persistence fixes.

## 2026-10-10 (larger preview)

**Changed.** StaticGroot 0.1.5 (6) gives the preview 60% of screen height instead
of 51.43%. At 1920x1080 its 4:3 frame grows from about 740x555 to 864x648,
about 36% more area. The information panel narrows and the guide keeps the bottom
40%. Video, bumper and CRT overlay use the same centered frame. Retro Mode still
crops to fill 4:3 by default; disabling it fits the original image.

**Shipped.** Debug APK installed on the test TV. Assembly and 104 unit tests pass.
Changes are uncommitted on `master`. Visual verification pending.

**Next.** Check the larger preview and guide readability on the TV.

## 2026-10-10 (settings return navigation)

**Changed.** StaticGroot 0.1.4 (5): Back from the guide opens Settings directly
without scrolling to channel one. Menu does the same. Both remember the highlighted
channel and restore its row and scroll position on Done or Back. Opening the nav-bar
Settings button returns to the tuned channel, so scrolling to the top no longer
loses the viewing position. If a settings change hides that channel, focus falls
back to a visible channel. Back in fullscreen still returns to the guide.

**Shipped.** Debug APK installed on the test TV. Debug assembly and 104 unit tests
pass. Changes are uncommitted on `master`; the navigation round trip still needs
hardware verification.

**Next.** Verify the settings round trip from a channel far down the guide.

## 2026-10-10 (centered retro picture and station bumper)

**Shipped.** StaticGroot 0.1.3 (4), debug APK installed on the Android 12 BRAVIA
test device. No store release. Changes remain uncommitted on `master`.

**Changed.** Retro video and its CRT overlay are centered in preview and fullscreen
instead of right-aligned. A local GROOT station card occupies a scheduled 30-second
break between programmes. It shows the channel identity, the next three programmes
and a countdown. Bumpers are explicit schedule blocks, so joining during a break
shows its remaining time rather than trying to play the next programme early.
They do not make Jellyfin playback requests and are excluded from airing history.
Natural programme end advances into the bumper before the next programme.

This is an Android-specific schedule extension requested for StaticGroot. The
underlying Swift-derived ordering remains unchanged, but airtimes now include
station breaks. The final block of a local day is clipped at midnight; a break
at that boundary can therefore be shorter than 30 seconds.

**Verified.** Debug assembly, lint and 104 unit tests pass. Three new timing checks
cover contiguous programme/break blocks, joining 12 seconds into a break with
18 seconds remaining, and midnight clipping. APK installation succeeded.

**Half-done.** The bumper has not been observed through a natural programme end
on hardware. Countdown, centered picture and preview/fullscreen rendering need
visual confirmation. Existing HLS transcode stalls remain unresolved.

**Next.** Observe one complete programme-to-bumper-to-programme transition on the
TV, then finish the HLS segment investigation.

## 2026-10-10 (StaticGroot display settings)

**Shipped.** StaticGroot 0.1.2 (3), debug APK installed on the Android 12 BRAVIA
test device. No store release. Changes are uncommitted on `master`.

**Changed.** Settings now exposes persistent Retro Mode and Show off-air channels
toggles, plus playback retry, sign-out and attribution. Retro defaults to on,
matching Swift: 4:3 crop, scanlines and a tube-edge vignette. Off fits the original
image without the overlay. VHS tracking glitches and flicker are not yet ported.
Off-air channels are hidden by default, based on the current schedule, and visibility
is refreshed every 30 seconds so time-gated channels can appear when they open.
Settings is reachable through the nav button or the remote Menu key.

**Verified.** Screenshot confirmed the settings dialog on the TV and off-air rows
hidden initially. Enabling Show off-air channels restored empty rows immediately,
and its value was confirmed in device-local preferences. It was switched back off
after the check. Debug assembly, 101 unit tests and lint pass. Existing HLS stalls
remain unresolved; this update does not establish reliable transcode playback.

**Next.** Verify Retro Mode visually with a playing programme and on a fullscreen
round trip, then continue the HLS segment investigation.

## 2026-10-10 (StaticGroot tuner repair)

**Shipped.** StaticGroot 0.1.1 (2), a debug APK installed on an Android 12 BRAVIA
test device through ADB. No store release. Changes are local on `master`, uncommitted.

**Changed.** The sidebar prototype is replaced by the tuner layout from Swift
`TunerView`: programme information at top left, a 4:3 preview at top right,
and a two-hour EPG underneath with four half-hour headings, duration-sized
programme cells, a now line and whole-row D-pad focus. Left/right scrolls time;
OK tunes a highlighted channel, then OK on the playing channel expands fullscreen.
Back returns to the same player. DM Mono is bundled with its OFL licence.

`TunerPlayback` owns one Media3 player for guide and fullscreen, invalidates stale
network results, stops hidden playback, resumes on foreground entry, handles natural
programme end, and displays tuning/buffering/error states. Session cleanup runs
separately because a measured stop request took 7.4 seconds and blocked the next tune.
The Android profile permits H.264 MKV direct play because Media3 can demux it.
All HLS requests carry authentication headers rather than relying on an inherited query.
Jellyfin identifies the client as StaticGroot. Time restrictions are evaluated when
the schedule is requested rather than frozen at the startup hour.

**Measured.** Direct-file playback rendered its first frame in 4.5 seconds and
advanced continuously through repeated five-second samples. Screenshots verified
video in fullscreen and video after Back to the guide. The guide rendered the
programme grid on device. Android unit tests (101), debug assembly and lint pass;
the shared filter and schedule smoke scripts pass (53 and 12 checks).

**Half-done.** HLS transcodes are not reliable. Master and child playlists loaded,
but one fMP4 media segment returned 24 bytes after 17.8 seconds with no first frame.
A TS-HLS zero-offset probe rendered a frame after 17.2 seconds but buffered after
about three seconds. Neither TS nor a PlaybackInfo start offset established reliable
scheduled playback; both experiments were reverted. The final path preserves the
Swift-measured client seek, and a 30-second stall displays an error and stops the
stream. Natural auto-advance is implemented but not verified through a programme end
on hardware. Styling still lacks the original description/progress details and CRT
effects. Existing manifest restart instability, enrichment and library caching remain.

**Next.** Inspect segment production/server transcoding with a synthetic fixture;
verify HLS seek, continuous play and natural end before calling playback complete.
Finish the information-panel styling and verify D-pad settings navigation.

## 2026-10-10 (fork: Android TV port)

**Shipped.** Nothing. No build went out, and `android/` does not exist yet.

**Changed.**

- `CLAUDE.md` now describes this repo as a fork being ported to Android TV, with
  the tvOS app as the spec. It adds the rules for the port: remote-only
  navigation, port behaviour not structure, keep `android/` out of the Xcode
  project, and parity checks against the Swift code on the same inputs. Signing
  secrets stay out of git.
- `README.md` and `docs/REPOSITORY-LAYOUT.md` now say this is a fork
  (`madmax3553/NostalgexAPK`, upstream `chadMueller/Nostalgex`) and list the
  Android TV surface as in development. Upstream claims (App Store, changelog,
  community links) are unchanged.
- The default branch is now `master` (was `main`). The CI trigger in
  `.github/workflows/ci.yml`, the release steps in `RELEASING.md` and the docs
  point at `master`. Vercel's production branch has to be set to `master` in the
  Vercel project, or pushes will not deploy.
- Commit `af228bc` (CLAUDE.md) was made under the author name "Batman" with the
  configured email. Git config was not changed.

- `android/` is scaffolded, uncommitted: Gradle Kotlin DSL with a version
  catalog, `versionName` 0.1.0 and `versionCode` 1, `minSdk` 26 as a
  placeholder, `targetSdk` 35. The manifest declares leanback as required and
  touchscreen as optional. `MainActivity` is a placeholder screen. Icon and
  banner are placeholder vectors. `android/.gitignore` keeps `local.properties`
  and keystores out of git.
- The package and `applicationId` were `io.github.madmax3553.nostalgex`, chosen by
  the fork owner. They were first copied from the tvOS bundle ID
  (`com.muellhaus.nostalgex`) by mistake and then changed before any release.
  The ID is permanent once an app is published, so change it now or never.
- Build verified on this machine: JDK 17, Android SDK platform 35 and
  build-tools 35.0.0 under `~/Android/Sdk`, Gradle 8.10.2 via the wrapper.
  `./gradlew -p android :app:testDebugUnitTest` and `:app:assembleDebug` both
  succeed (the test task has no tests yet). The debug APK reports
  `io.github.madmax3553.nostalgex` (since renamed to `io.github.madmax3553.staticgroot`), versionCode 1, and a leanback launcher activity.

- Port started, first slice: the `channels.json` loader
  (`channels/ChannelConfig.kt`), using kotlinx.serialization with unknown keys
  ignored. The Gradle build copies `channels.json` and `channels-memberships.json`
  from the repo root into the APK, so there is no second copy in `android/`. Seven
  unit tests read the real file: schema version 37, 131 channels, 14 bundles, 3
  exclusive rules, unique static ids, one premiere channel (403), legacy
  `channelID` normalised, and bundle references resolve. All seven pass.
- Scope for the first testable APK, agreed 2026-10-10: Jellyfin only, TMDB and
  OMDb enrichment with keys supplied at build time, no analytics (TelemetryDeck is
  not ported), Media3 for playback.

- Rule matching is ported (`channels/RuleFilter.kt`): the port of
  `AppState.filterItems`, `ExclusiveRule.matches` and `Channel.filteredPool`. It
  covers the type and source gates, genre locks, title and episode-title rules
  (word-boundary match, year suffix stripped), studio, network, keyword and
  production-company rules, OMDb gates, manifest claims and exclusivity, dates,
  ratings, duration and watch status. The clock and time zone are parameters, so
  the tests are deterministic. 41 unit tests state the rules by name, and the
  manifest loader parses the shared `channels-memberships.json`.
- Not ported yet: the music-video genre enrichment (`effectiveGenres` reads
  MusicBrainz and Deezer, which are not in v0.1), and the collection and bundle
  filters.
- Parity status, stated plainly. Three checks run here, and none needs a Mac.
  (1) The rule filter is checked against the web filter (`scripts/nostalgex-channel-filter.cjs`)
  on a shared fixture of 400 synthetic items, for all 131 channels: the kept ids match
  exactly. The fixture is written by `scripts/nostalgex-filter-fixture.cjs`.
  (2) The show interleave, premiere promotion, sequel grouping and premiere timing match
  the Swift golden vectors in `scripts/nostalgex-schedule-order-smoke.mjs`. Those vectors
  were produced by running the Swift code on Apple Swift 6.2.1.
  (3) The random generator matches an independent Python implementation.
  Not checked: the day packer and the premiere placement inside it against a Swift run,
  and the web schedule, which has diverged on purpose (premieres, sequel adjacency, the
  6-hour refresh). For the day packer, the only oracle is the Swift code itself, so a
  Swift run on the same fixture is the next step.

- Step 1 of the first testable APK: a Jellyfin client for the music-video
  channels (`jellyfin/`). It covers sign-in with the MediaBrowser header
  (`AuthenticateByName`), libraries from `/UserViews`, paged `/Items` reads,
  and the item mapping. Runtime uses 10,000,000 ticks a second. Music-video
  libraries tag items "Music Video", and short music-genre clips in a movie library
  count as music videos too. Playback resolves through PlaybackInfo, which uses
  the server transcode URL first, then a static direct-play stream. This follows
  tvOS `JellyfinPlaybackResolver`. 19 unit tests use synthetic JSON and a fake
  transport. No server was contacted.
- `MusicChannels` builds the pools for the `musicVideo` channels with the same
  `RuleFilter` as the rest. The channel list and player are plain views, not the
  Leanback UI. The player is Media3 `ExoPlayer`.
- Known gaps in step 1, all deliberate: the sign-in token lives in memory only, so
  the user signs in on every launch; the device profile is H.264 only (no HEVC, no
  8-bit cap, placeholder bitrate); cleartext HTTP is allowed for LAN servers, as on
  tvOS; playback is not scheduled, so each channel plays its first item and the
  screen says so; the playback session is not reported or stopped on the server.
- Not verified: the player, the sign-in screen and the stream path have not run on
  a device or emulator, and nothing has been checked against a real Jellyfin
  server. The 19 client tests show the request and response handling only.

- `README.md` no longer carries the original author's donation link. The fork
  credits the upstream project under the MIT license and says it is not endorsed
  by the author. The app name is still open: upstream asks forks to ship under
  their own name, and the APK is still called Nostalgex.

- The Android app is named StaticGroot. The launcher label and the sign-in screen
  credit the upstream project under MIT, with a note that the fork is not endorsed by
  the author. The package ID is now `io.github.madmax3553.staticgroot`, to match
  the name. The old ID `io.github.madmax3553.nostalgex` was changed before any
  build went out. The name carries a trademark risk (Groot is a Marvel name).
  The fork owner accepted that risk.

- Schedule ported (`schedule/`): the seeded RNG, Swift's shuffle, the show
  interleave, premiere placement, sequel-part grouping, the day packer with its
  two seam rules, and the now/up-next lookup. 14 schedule tests and 4 golden tests
  for the random generator. The golden values come from an independent Python
  implementation of the same algorithm, not from a Swift run. This machine cannot
  run Swift, so the exact lineup is NOT yet checked against tvOS. That check is
  the Swift tests run on a Mac, or a fixture run against the Swift output.
- Not ported yet, so no lineup is shown on device: the yesterday-history store
  (`AiredHistory` is an interface with an empty default, so the seam rules see no
  history on a fresh install), the guide skin, the live preview, and Jellyfin TV
  episodes.

- The guide is on device, built and installed (not yet checked by the user).
  Pools cover all 131 channels from the Jellyfin movies and TV episodes, through the
  shared `RuleFilter` and `filteredPool`. TV episodes take the series' title,
  genres, TMDB id and year, as in tvOS `fetchEpisodes`. The schedule keeps a per-day
  history in app storage (`FileDayHistory`), so the cross-day seam rule works from
  the second day on. The guide is a channel list with a muted live preview. It seeks
  to what is on now, and OK opens the full-screen player at the same point. The skin
  uses the VT323 font from the repo, with each channel's colour. The CRT overlay and
  the static transition are not ported.
- 95 unit tests pass. Not verified: the lineup against tvOS, the preview and player
  on the TV, the seek accuracy, and the episode load time on a large library.

- Fixed on device: "Open guide" opened the Jellyfin app. `GuideActivity` was not
  declared in the manifest, so starting it crashed StaticGroot, and the launcher
  showed the previous app. It is declared now.
- The Jellyfin session (server address, access token, user id) is saved in
  EncryptedSharedPreferences, with the key in the Android Keystore
  (`SessionStore`). It is not in the repo or in plain storage. Launch resumes into the
  guide with no sign-in. A 401 or 403 from the server clears the token and shows
  sign-in again, with the address filled in. The first sign-in after this build still
  needs a password or Quick Connect, because no session was saved before.
- Not yet: a sign-out control, and the library reloads on each launch (no cache).

- The "freeze" was real: the channel build ran at 100% CPU for several minutes on the TV
  with no progress shown. Cause: each channel re-checked every item against the
  exclusive rules and the membership manifest, so the work was channels times items.
  The item-level facts are now computed once (`RuleFilter.prepare`), and channels reuse
  them. On the TV the build of 2,655 items into 131 channels takes 2.7 s (parse 0.2 s),
  measured from the device log. The golden cross-check still passes after the change.
- The player and guide now log their state and errors under the StaticGroot tag
  (`PlaybackLog.kt`). Stream URLs are not logged.
- Known: the preview panel stayed black in the one check made, and the playback log
  showed buffering with no error. Not yet confirmed whether video renders.
- Known: when the saved server does not answer, resume shows the raw timeout and offers
  no retry. The fix is a retry button and a clearer message.

**Half-done.** The daily schedule (`DailyManifestScheduler`, `SchedulePoolOrdering`),
enrichment (TMDB and OMDb), the guide and the Leanback UI are not ported. No APK has
been installed on a device or emulator. The Android app is not released.

**Next.** A YouTube Music spike on a real device (see the todo list in the session).
Then the schedule port, which turns a pool into what is on now.

**Not for the port.** The Swift test suite and some Swift comments name real
people and places: a library size, an author name, a home LAN address and a
Plex machine identifier (for example `NostalgexTests/DuplicateServerTests.swift`
and `Nostalgex/Services/PlaybackStarvation.swift:5`). The Android port carries none
of them. The Swift tree keeps them until the Swift app is deprecated, which the
fork owner plans to do after the Android port is done. No Swift change is planned
before then.

**Next.** Start the feature port from the Swift
channel and schedule logic, with a parity check against the same `channels.json`.

## 2026-10-09 (app)

**Shipped.** Nothing to Apple. 1.0.24 (45) is still in TestFlight beta review.
`main` now carries 1.0.25 (46), not archived or uploaded.

**Changed.**

- Jellyfin and Emby connect forms have a FIND SERVERS ON MY NETWORK button
  (`LANServerDiscovery.swift`). UDP 7359, `who is JellyfinServer?` and
  `who is EmbyServer?`, three second listen, deduped by server id, kind taken
  from which probe the server answered. Measured before writing it: the Emby
  under test answered the subnet directed broadcast and ignored
  255.255.255.255, so the app sends to both, computing the directed broadcast
  from every live IPv4 interface. Network.framework could not receive the reply
  (a connected UDP socket drops datagrams from the server's unicast address),
  so it is a BSD socket with SO_BROADCAST. No system prompt seen in the tvOS 26
  simulator; `NSLocalNetworkUsageDescription` now names all three servers in
  case hardware asks. Jellyfin side verified only as far as the parser, no
  Jellyfin server was on the test network. Plex skipped on purpose: that form
  has no address field.
- The Plex to Emby switch bug from the 2026-10-08 entry is fixed, and the cause
  was not either suspect named there. It was a race: a stale snapshot starts a
  background Plex refresh at launch, which on a large library runs for minutes;
  the user disconnects and signs into Emby meanwhile; Emby's scan finishes
  first; then the Plex scan returns and, with nothing checking that its sign-in
  still exists, rebuilt every pool from Plex items and saved the snapshot under
  the Emby identity. That poisoned snapshot is why it survived relaunch. The
  harness (`BackendSwitchScheduleTests.swift`) showed the clean switch passing
  on the old code and the race failing with "CH 7 VHS VAULT schedule would send
  18 Plex key(s) to Emby". Fix: a session generation bumped on Disconnect or a
  server change, checked before every commit in `loadLibrary` and used to abort
  the remaining requests; items from servers not signed in are dropped at load;
  a snapshot holding such items is refused on launch and rescanned; playback
  skips a foreign item with the failure card instead of sending the server a
  request it will answer 500. Disconnect now also clears today's manifests and
  the collection scan. Behaviour change: disconnect and re-sign-in to the same
  server reshuffles today's guide.
- Settings: Connection moved above Display and took in the report-playback
  switch (it had its own section). The two subtitle switches became one
  SUBTITLES row cycling Off, Foreign audio, Always: the fullscreen switch only
  ever overrode the foreign-audio one, so they were one three-way setting.
  Subtitle language only shows when subtitles are not Off. The Buy Me a Coffee
  and update-email QR codes are gone from Settings, with their analytics event.
  The in-player panel still has separate CC and auto buttons.
- `NostalgexTests`: 436 passed, 0 failed, 2 skipped on the merged tree
  (417 before, 9 discovery, 9 backend switch, 1 moved).

**Verified on hardware** (Apple TV 4K, first generation): RESCAN LIBRARY on a
Plex library of about 11,600 items, Disconnect mid scan, then Emby found via FIND
SERVERS. The log read "sign-in changed while the scan was running, discarding its
results", the Emby library loaded, and five programmes played with no HTTP 500s.
The automatic background refresh that started the original report was not
reproduced (the snapshot was only hours old) but runs through the same check. No
local network prompt appeared; a clean install is still the true first press.
A 4K HEVC title with EAC3 audio that stalled in the simulator played cleanly.

**Next.** 46 to TestFlight. App Store
listing for the next submission: "131 themed channels across 14 bundles" and
new screenshots. Discussion #2 (Fire TV fork): ordering and DayPacker ports match
the JS reference byte for byte; the channel filter does not (22 channels
diverge), asked the contributor for filter golden vectors in `scripts/` before
deciding where it lives. Discussions #8 (Roku) and #14 (languages) are
unanswered.

## 2026-10-09

**Shipped.** nostalgex.app: the four SEO blog drafts and table styling (#15),
then site wide SEO and speed work (#16). The buddy cop post went live a day
early; the other drafts each moved up a day (Oct 12, 14, 16, 19, 21) and still
need their `draft: true` removed on the day. No app change.

**Changed.**

- Hero text no longer waits for JavaScript. `.hero-copy` (and `.hero-shot`) on
  `/`, `/plex`, `/jellyfin` and `/emby` lost the `reveal` class, which kept them
  at opacity 0 until `app.js` ran. That was most of the mobile LCP.
- Hero media is lighter and off the critical path. New poster
  `guide-hero-1280.webp` (54 KB, was 511 KB) is preloaded; the video is
  `preload="none"` and `app.js` starts it after `load`, never under reduced
  motion or Save Data. New encodes: 480p mp4 412 KB (phones), 1600 webm 1.46 MB
  and 1280 mp4 1.37 MB (desktop). Old files stay for one release so cached
  pages don't 404. Screenshots below the hero get 1280 and 1920 `srcset` sizes.
- Lighthouse mobile, local static build, same machine before and after: `/`
  went 71 to 96 (LCP 6.3 s to 2.4 s, 1,068 to 745 KiB), `/jellyfin` 74 to 94
  (LCP 8.1 s to 2.3 s). Not yet measured on the Vercel preview.
- `/plex`, `/jellyfin` and `/emby` were near copies, and two of them sat outside
  Google's index. Each now has its own H1, direct answer, setup steps, tips and
  gotchas, and six server specific FAQs.
- Every page has new titles and descriptions, a 1200x630 card image
  (`og-image-1200.png`, letterboxed because a center crop clipped the logo), a
  48px favicon, an apple-touch-icon, and one JSON-LD `@graph` linking the app,
  Chad and Muell Haus by `@id`. Visible FAQs and FAQPage text are generated from
  the same strings.
- Blog: titles end in " | Nostalgex", Article author is the Person `#chad`,
  posts get a BreadcrumbList, and new optional front matter `cover_alt`. FAQPage
  and table wrapping from #15 are kept, folded into the single graph.
- Sitemap entries carry `lastmod` only (Google ignores changefreq and priority).
  Added `public/llms.txt`.
- Support page CORS configs said `https://nostalgex.app`, but the tuner runs on
  `https://www.nostalgex.app`, so the documented config could not work. Fixed.
- Removed the Data Haus analytics script from every page, the blog template and
  the CSP. statsngraphs stays. The privacy page, README and the support FAQ
  now describe one analytics script; the support FAQ no longer says there are
  no analytics on the tuner pages, because the connect page loads one.
- "Over a hundred" is now 131 everywhere it appeared.
- `Nostalgex/PRIVACY_POLICY.md` matches the privacy page: statsngraphs only,
  effective October 9. `docs/FAQ.md` named 1.0.22 for the Tailscale/VPN http fix,
  which shipped in 1.0.23 (support page was already right).

**Half-done.** Rich Results Test and a Lighthouse run against production still
need doing.

**Next.** Merge #15 first, then this. After deploy, resubmit the sitemap and
request indexing for /plex, /jellyfin, /support and the blog post.

## 2026-10-08

**Shipped.** 1.0.23 reached the App Store (build 44). It carries the Jellyfin
channel-change fix, the Plex playback fixes, the SCREAM and TIS THE SEASON
packages, eleven new channels and the Y2K renames. The web tuner on
nostalgex.app shipped separately the same day.

**Changed.**

- Merged #5 and #7 from @Gorbataras, who found the tune-in bug independently and
  traced it further than we had, through Jellyfin's `DynamicHlsController` across
  10.10.7, 10.11.0, 10.11.11 and 12.1. #5 routes **Emby** through the same
  client-side seek Jellyfin already used, and deletes `addingStartTime`, which no
  longer had a caller. #7 stops Jellyfin and Emby direct-playing the two things
  AVPlayer will not render: HEVC in MP4 tagged `hev1` (it renders only
  `hvc1`/`dvh1`) and 10-bit H.264. Both guards already existed on the Plex path
  and had never been ported.
- Closed #3. The symptom was the tune-in bug, fixed in 1.0.23 and verified by
  @Gorbataras on an Apple TV 4K against Jellyfin 12.1.
- **Plex adaptive mode is no longer requested.** With `autoAdjustQuality=1`, any
  film where the server re-encodes both video and audio came back as 3-second
  segments: the first eight arrived at full speed, then one every 6.1 seconds for
  the rest of the film. tvOS 26 abandons a segment that slow (CoreMedia -15628)
  and the picture died at 24 seconds, at 4K and at the 1080p retry alike. With it
  off, the same request returns 1-second segments and keeps pace. Audio-copied
  streams were never affected, which is why some channels played and others did
  not.
- **Dolby Vision profile 5 plays on Plex.** Plex refuses to re-encode DV5
  (decision 2003), but it will remux it for a client it resolves as Generic,
  which is what Plex's own Apple TV app gets: `container=mp4, video=copy hevc
  DOVI 5`. On a DoVi refusal the app now re-asks once that way. Measured on
  device: picture in 1.8s, 61.6s of playhead across a 60s hold, zero stalls, zero
  dropped frames.
- **A starving stream steps down instead of freezing.** When a server cannot keep
  up, the same film is re-requested from the current position capped at 1080p,
  and only a starving capped stream advances. Previously it froze or jumped to
  the next programme.
- **An offset HLS transcode reports the remainder as its duration**, not the full
  runtime. The end-of-item fallback was adding the offset back, so `remaining`
  went negative on every tuned-in transcode and the first rate-0 moment skipped
  to the next film.
- **Web tuner: a failed stream retried forever.** The hls.js error handler
  guarded its one recovery with a flag written onto the error payload, and hls.js
  builds a fresh payload per event, so the guard never held. Measured against a
  playlist of 404s: **14,612 requests in 8 seconds**, roughly 1,800/s aimed at
  the user's own server; the same handler with the flag held outside the event
  made 14. A real session was caught making 2,239 requests for one dead segment
  while an unrelated channel played normally.
- **Web tuner: each playback now mints its own Plex transcode session** and
  releases it on the way out. Without one, Plex keyed the transcode off the
  client id alone, so every channel change quietly repurposed the previous
  session, which is what left the old loader requesting segments that 404.
- **Web tuner: a manifest that will not load now skips.** `start.m3u8` answering
  400 produces exactly one fatal `manifestLoadError` and nothing after it, so
  `startLoad()` had nothing to retry and the channel sat on black indefinitely.
  It now says so and moves to the next programme, stopping after three failures
  in a row because that points at the server rather than the file.
- **Music video genres come from Deezer** when the server reports none. On a test
  library of 1,131 music videos only 148 carried a genre, and MusicBrainz tags
  filled almost none of the rest, which is why CALIENTE and HEADBANGERS sat
  empty. Deezer resolved 47 of a random 60, and a filename cleaner (underscores,
  scene tags, `ft.`/`feat.`) recovered 10 of the 13 misses.
- **Music video years** are read from the filename first, then MusicBrainz, then
  the server only when plausible. Servers commonly report 1970 or the date the
  file was added, and Deezer's year is the album's, wrong on 15 of 15 sampled, so
  the decade channels were sorting by the wrong year.

**Changed, evening session (real hardware).** Build 1.0.24 (45) ran on an Apple TV HD
(tvOS 26.6) and an Apple TV 4K simulator against an Emby 4.10.1.0 server. Everything below
was measured there, not inferred.

- **Issue #6 confirmed fixed on hardware, with a controlled before/after.** The shipped
  1.0.23 (44) from TestFlight on the same device: `HTTP 404. The file '/UserViews' could
  not be found.` Build 45 ten minutes later: `[Emby] LIBRARY: 1541 items`, 69 channels,
  playback at a 57-minute mid-schedule join. Gorbataras's #5 Emby seek is confirmed by the
  same run.
- **The guide wrap works on tvOS 26.6**, the reporter's exact version, which the 26.1
  simulator could never reproduce. Down wraps, Up reaches SETTINGS.
- **The failure card now says why, accurately.** Three classifier corrections from
  watching it misfire: the probe walks master to variant to first segment, because the
  master answers 200 while every segment beneath it is refused; CoreMedia -12889 (no
  response in 3s) and -15628 (segment abandoned) classify as the server being too slow,
  not the device failing to decode; and a decoded frame vetoes "Apple TV couldn't play
  this file" outright. Verified verdicts on hardware: `Emby HTTP 500, refused before
  video` and `Emby below real time on the capped stream`.
- **Audio track selection.** Jellyfin and Emby hand back the file's default track, and
  Joe Dirt's default is Spanish 2ch with English 5.1 unflagged, so it played in Spanish
  on a channel with no picker. The resolver now reads MediaStreams from PlaybackInfo,
  prefers a track in the viewer's language with the most channels, then the default,
  then the first, and pins `AudioStreamIndex` on the transcode URL. Verified against the
  server: Emby's own URL pinned index 1 (spa); ours pins 2 (eng); Emby accepts it. 7 tests.
- **The starvation ladder's Emby rung fired for real** (The Wedding Singer, 13 Going on
  30): starve, cap to 1080p, `TRANSCODE READY`. It recovers what it can.

**Found, not fixed.**

- **Switching backend keeps the old day schedule.** A device signed into Plex, then
  Disconnected and connected to Emby for the first time, kept playing the Plex running
  order: Plex rating keys sent to Emby resolve to Person records and 500, every channel,
  looping between two titles indefinitely. A fresh install is flawless, so it is the
  transition that leaks. `DailyManifestStore.clearAll` on Disconnect uses the fingerprint
  current at that moment, and `apiForServer` never checks an item's `serverID` belongs to
  the connected backend. Workaround: delete and reinstall. Worth fixing before a wide push.
- **Two test rigs invent failures.** The tvOS simulator has no EAC3/AC3 decoder, so ~25%
  of a typical library stalls 3s in and looks like starvation; the Apple TV HD has no HEVC
  decoder, so every HEVC title forces a server re-encode that held 1.07x here against
  CoreMedia's 3s first-segment patience. The same file for an HEVC-capable client is a
  17.3x remux. Playback claims need the 4K unit.
- **On this Emby, 10-bit sources cannot transcode at all.** `VideoFilters.format..ctor()`
  throws "An item with the same key has already been added. Key: threads" before ffmpeg
  starts; 190 of 1541 movies affected. Ruled out by measurement with the server restored
  afterwards: codec, resolution, bitrate, subtitles, audio stream, thread count, hardware
  acceleration. A server bug, reported by the card as a refusal, nothing for the app to do.

**Half-done.**

- `fix/emby-userviews-404` — **Emby library scans fail immediately.**
  `loadSections` asked for `/UserViews?userId=`, which is Jellyfin's spelling.
  Measured against Emby Server 4.10.1.0: `/UserViews` answers 404,
  `/Users/{id}/Views` answers 200. It is the first request after sign-in, so it
  fails whatever the libraries are named and however large they are. Fixed with
  three tests on the branch, not yet merged. This is issue #6, and it is present
  in the released 1.0.23. **Now verified end to end against an Emby server**
  (see below).
- `feat/playback-failure-card` — **a programme that will not play now says why,
  instead of being swapped for the next one in silence.** Only three of about eight
  failure paths showed any UI at all; the startup watchdog, the starvation verdict and an
  AVPlayer item reaching `.failed` all advanced with nothing on screen, which reads as a
  broken app and hides whether the person should look at their server or at the file.
  `PlaybackState.error` now carries a `PlaybackFailure` rather than a sentence, and every
  failure path funnels through one place that records the verdict, emits the matching
  analytics code and shows a card for five seconds before advancing. Amber when the server
  is the thing to go and look at, red when the file or the device is.
  Getting the reason right needed a new source of truth: tvOS has no `httpStatusCode` on
  `AVPlayerItemErrorLogEvent`, so the status of a refused segment cannot be read out of the
  player, and that status is the difference between "your server refused this" and "this
  file will not decode". `StreamFailureProbe` asks the server instead, with one ranged GET
  on the URL that just failed. 14 tests, classification being a pure function over what was
  observed. Not merged.
- The startup watchdog's capped retry had the same missing client-side seek the starvation
  ladder got, so a watchdog retry on Jellyfin or Emby would have restarted the film from
  frame one. Fixed on the same branch as the ladder.
- `fix/starvation-ladder-all-backends` — **the starvation ladder had no rung on
  Jellyfin or Emby, so one stall skipped the programme.** `handleStarvation` steps
  a starving stream down to 1080p and only advances once there is nothing smaller
  to ask for, but `cappedTranscodeURL` was implemented on Plex alone and the
  `MediaBackend` default returns nil. Measured on Emby Server 4.10.1.0: each
  6-second segment took 3.4s to produce before its first byte, at 128 Mbps once
  flowing, so the server and not the network was the limit; a film jumped out
  mid-scene to the next scheduled title at its first frame. Both backends now
  build the rung at 1920 wide and 8 Mbps under their own `PlaySessionId`, with no
  start time on the URL, because the segment handler refuses one. A new
  `cappedStreamStartsAtOffset` says which backends seek client-side. 4 tests.
  Not merged.
- `fix/backend-error-copy` — error messages name the server the user actually
  connected to. `PlexAPIService.APIError` is the shared error type for all three
  backends, but every message hung off it was written for Plex, so an Emby user
  whose scan 404s was told "Plex (or your network path) returned HTTP 404" and
  sent to check Plex's Remote Access setting. Plex keeps its own copy, including
  the `/library` and `/identity` paths only Plex serves. One test asserts no
  Jellyfin or Emby message contains the word "Plex", across every error case.
  Not merged.
- `fix/guide-wrap-scrolling` — the guide's vertical wrap now runs off a focusable
  sentinel row just outside the last channel rather than a 150ms staleness timer,
  so "ran off the end" is proven by the focus engine instead of inferred from a
  clock. Up out of channel one deliberately still leaves for SETTINGS and does
  not wrap. 9 UI tests. Not merged. The report that prompted it came from tvOS
  26.6 and never reproduced on the 26.1 simulator at any list length or cadence,
  so treat this as hardening fragile timing rather than a confirmed fix.
- The web tuner still appends `StartTimeTicks` to its Jellyfin fallback URL in
  `getJellyfinTranscodeUrl` (`plex-tuner.html`). Same defect #5 fixed on tvOS.
  hls.js already seeks via `startPosition`, so the parameter only breaks segment
  requests. Spotted by @Gorbataras. In progress.
- **Emby, measured.** The Emby halves of #5 and #7 were reasoned from Jellyfin's
  HLS controller being forked from Emby's, and from Emby's own web client seeking
  client-side. Both now ran against Emby Server 4.10.1.0: sign-in, library scan,
  guide build, and a mid-programme join that started Heat at 47 minutes into a
  2:50:00 film and advanced 25s of playhead across 25s of wall clock with no
  stall. The scan only ever touches `/Users/{id}/Views` and `/Items`, and series
  and episodes go through that same `/Items` call with a different
  `IncludeItemTypes`, so a movies-only test library still exercises every HTTP
  path the scan makes. What remains untested on Emby is episode *parsing*, not
  whether an endpoint answers.

**Next.**

- Merge the three branches above.
- Port the web tuner's `StartTimeTicks` removal.
- Exercise an Emby library that contains TV series, to cover episode parsing and
  the per-show grouping the movies-only run could not reach.
