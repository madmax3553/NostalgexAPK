package io.github.madmax3553.staticgroot.schedule

import android.os.SystemClock
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.SimpleTimeZone
import java.util.TimeZone

/**
 * The Station Clock: what time it is, as the Schedule Service reports it.
 *
 * A TV's own clock can be wrong, and its time zone data can be years old. Everything that decides
 * what is on air, or prints a time, reads this instead. A sync stores the service's time against
 * the TV's uptime counter, which keeps counting evenly whatever anyone does to the TV's clock.
 * The offsets also come from the service, so a named zone is right on a TV with old zone data.
 *
 * Without a sync (Standalone Mode, or the service never reached) it is the TV's own clock.
 */
object StationClock {

    private class Sync(val serviceMs: Long, val uptimeMs: Long, val offsets: Map<String, Int>)

    @Volatile private var sync: Sync? = null

    val synced: Boolean get() = sync != null

    fun nowMs(): Long {
        val s = sync ?: return System.currentTimeMillis()
        return s.serviceMs + (SystemClock.elapsedRealtime() - s.uptimeMs)
    }

    fun nowUnix(): Long = nowMs() / 1000

    /** [sentUptimeMs] and [receivedUptimeMs] bracket the request, so half the round trip is added. */
    fun apply(time: StationTime, sentUptimeMs: Long, receivedUptimeMs: Long) {
        val offsets = HashMap(time.zones)
        offsets[time.timeZone] = time.utcOffsetMinutes
        sync = Sync(time.nowUnixMs + (receivedUptimeMs - sentUptimeMs) / 2, receivedUptimeMs, offsets)
    }

    /** Standalone Mode: forget the service and follow the TV's clock. */
    fun clear() { sync = null }

    /** The zone as a fixed offset from the service when it sent one, else the TV's own rules for it. */
    fun zone(zoneId: String): ZoneId {
        val minutes = sync?.offsets?.get(zoneId) ?: return ZoneId.of(zoneId)
        return ZoneOffset.ofTotalSeconds(minutes * 60)
    }

    fun timeZone(zoneId: String): TimeZone {
        val minutes = sync?.offsets?.get(zoneId) ?: return TimeZone.getTimeZone(zoneId)
        return SimpleTimeZone(minutes * 60_000, zoneId)
    }
}
