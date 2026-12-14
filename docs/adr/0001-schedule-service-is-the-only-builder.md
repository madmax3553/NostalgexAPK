# The Schedule Service is the only builder of the schedule

Every Broadcast Week is built by the Schedule Service from Jellyfin, and a TV that uses the service never builds or publishes a day. TVs used to fill any missing day themselves, with a simpler scheduler and their own time zone data, and the first TV to publish a day locked it for everyone. That let a TV with old time zone data publish days an hour off, and it meant the no-duplicates rule only held for days the service happened to build.

## Considered Options

- **Keep TVs as a fallback builder.** Rejected: the Jellyfin server and the service run on the same machine, so a TV that cannot reach the service has nothing to play either.
- **Port the service's scheduler to Kotlin so both build the same days.** Rejected: two schedulers to keep in step for good, to cover a case that does not arise in a household.

## Consequences

- A TV that cannot reach the service shows the Offline Screen instead of a guide.
- The service refuses a day or a regeneration from a TV, and it builds the current week itself at start, so no TV has to ask.
- Standalone Mode, for a single TV with no service, keeps the app's own scheduler. It is not kept in step with the service's.
