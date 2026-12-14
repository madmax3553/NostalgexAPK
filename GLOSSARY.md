# StaticGroot / Nostalgex

A retro linear-TV guide and shared broadcast network for personal media libraries, built so every screen in a household watches the same curated schedule at the same time.

## Language

### Broadcast Time

**Broadcast Day**:
A 24-hour programming day running from 03:00 to the following 03:00 in the station's local time zone, named by the calendar date on which it starts.
_Avoid_: Calendar day, midnight day

**Broadcast Week**:
Seven consecutive **Broadcast Days** running from Monday 03:00 to the following Monday 03:00, generated and published in advance on Thursdays.
_Avoid_: Rolling window, horizon

**Daypart**:
One of three recurring time-of-day programming windows that govern repetition and continuity: **Prime / Viewing**, **Working Hours**, and **Overnight**.
_Avoid_: Time bucket, shift

**Prime / Viewing**:
The primary viewing **Daypart** covering 06:00-08:00 and 15:00-23:00 Monday through Friday, and 06:00-23:00 on weekends, where variety is maximized and primary **Strips** air.
_Avoid_: Evening slot, peak hours

**Working Hours**:
The weekday daytime **Daypart** covering 08:00-15:00 Monday through Friday, where repeats are allowed on their own independent **Progression Cursor**.
_Avoid_: Daytime filler

**Overnight**:
The late-night **Daypart** covering 23:00-06:00 daily, where repeats and filler are allowed on their own independent **Progression Cursor**.
_Avoid_: Graveyard, off-hours

### Channels & Programming

**Home Channel**:
The single channel that owns a TV series's primary sequential **Strip** during **Prime / Viewing**; other eligible channels may carry that series only as reruns and never simultaneously.
_Avoid_: Primary channel, owner channel

**Strip**:
A fixed, recurring time slot on a **Home Channel** (such as every weekday at 17:00) where a series advances sequentially through its episodes so viewers can follow it day to day.
_Avoid_: Recurring slot, daily show

**Progression Cursor**:
The persisted episode position of a series within a specific **Daypart** track, allowing **Prime / Viewing**, **Working Hours**, and **Overnight** to each progress coherently in episode order without interfering with one another.
_Avoid_: Watch pointer, episode index

**Multi-Part Story**:
Two or more consecutive episodes of a series that form one continuous narrative (such as Part 1 and Part 2 or a "to be continued" cliffhanger) and must always air back-to-back in order as a single unbreakable unit.
_Avoid_: Two-parter, sequel pair

**Catch-All Channel**:
The channel that carries every title no other channel on air in that **Broadcast Week** carries, alongside the titles its own rules pick.
_Avoid_: Unmatched channel, leftovers channel

**Seasonal Channel**:
A channel on air only during its months, sharing its titles with the year-round channels instead of taking them away.
_Avoid_: Holiday channel, exclusive channel

**Bumper**:
A station break between programs that carries commercial clips and server-authored promotional cards (such as recurring **Strip** times, next week's highlights, or **Lifecycle Feed** notices).
_Avoid_: Intermission, ad slot

### Station

**Schedule Service**:
The household server that builds every **Broadcast Week** from the media library and publishes it, so every TV airs the same schedule.
_Avoid_: Helper, companion, shared schedule service

**Station Clock**:
The current time as the **Schedule Service** reports it, which every TV uses to decide what is on air instead of its own clock.
_Avoid_: Device time, system time

**Standalone Mode**:
A single TV building its own schedule with no **Schedule Service**, chosen in Settings.
_Avoid_: Fallback mode, offline mode

**Offline Screen**:
What a TV shows when it cannot reach the **Schedule Service**; OFF AIR stays the word for one channel with nothing scheduled.
_Avoid_: Off-air screen, error screen

**Digest**:
The weekly email of highlights for the coming **Broadcast Week**.
_Avoid_: Newsletter

### External Lifecycle & Playback

**Lifecycle Feed**:
External availability metadata supplied by media automation describing titles that are coming soon, leaving soon (with a prune date), or excluded from scheduling.
_Avoid_: Prune list, watchlist sync

**Catch-Up / Binge Mode**:
Non-linear playback launched from the guide (including up to one hour of past listings) that starts a program from the beginning and automatically continues to the next sequential episode until the viewer returns to live TV.
_Avoid_: VOD mode, restart playback
