package io.github.madmax3553.staticgroot

import io.github.madmax3553.staticgroot.channels.ChannelRuntime
import io.github.madmax3553.staticgroot.channels.filteredPool
import io.github.madmax3553.staticgroot.jellyfin.JellyfinClient
import io.github.madmax3553.staticgroot.schedule.ChannelSchedule
import io.github.madmax3553.staticgroot.schedule.ChannelScheduler
import io.github.madmax3553.staticgroot.schedule.FileDayHistory
import io.github.madmax3553.staticgroot.schedule.LocalDays
import io.github.madmax3553.staticgroot.schedule.StationClock
import java.io.File
import java.time.ZoneId
import java.time.Instant

/**
 * In-memory session shared by the activities. The sign-in itself is persisted separately and
 * encrypted by SessionStore. What lives here is rebuilt at every launch.
 */
object AppSession {
    @Volatile var client: JellyfinClient? = null
    @Volatile var channels: List<ChannelRuntime> = emptyList()
    @Volatile var itemsById: Map<String, io.github.madmax3553.staticgroot.channels.MediaItem> = emptyMap()
    @Volatile var commercials: List<io.github.madmax3553.staticgroot.jellyfin.CommercialClip> = emptyList()
    @Volatile var scheduler: ChannelScheduler? = null
    @Volatile var sharedStation: io.github.madmax3553.staticgroot.schedule.SharedStation? = null
    @Volatile var lastChannelId: Int? = null
    @Volatile var onSchedulesUpdated: (() -> Unit)? = null
    @Volatile var stationZone: ZoneId = ZoneId.systemDefault()
    /** The station zone's name, for display and for the saved snapshot. [stationZone] may be a bare offset. */
    @Volatile var stationZoneId: String = ZoneId.systemDefault().id

    /** Takes the station zone from the Schedule Service's clock answer. */
    fun useStationTime(time: io.github.madmax3553.staticgroot.schedule.StationTime) {
        stationZoneId = time.timeZone
        stationZone = StationClock.zone(time.timeZone)
    }

    /**
     * With the Schedule Service on, the only days are the ones it published, and the history a
     * TV kept for building its own is deleted. Standalone Mode builds its own days and keeps
     * yesterday's and today's.
     */
    fun init(historyDir: File, serviceOn: Boolean) {
        scheduler = if (serviceOn) {
            historyDir.deleteRecursively()
            ChannelScheduler(stationZone, requirePublished = true)
        } else {
            val history = FileDayHistory(historyDir)
            history.pruneBefore(LocalDays.dayKey(StationClock.nowUnix() - 86400, stationZone))
            ChannelScheduler(stationZone, history)
        }
    }

    fun notifySchedulesUpdated() {
        onSchedulesUpdated?.invoke()
    }

    /** Next sequential episode in the same series for Catch-Up / Binge Mode. */
    fun nextEpisodeInSeries(item: io.github.madmax3553.staticgroot.channels.MediaItem): io.github.madmax3553.staticgroot.channels.MediaItem? {
        if (item.type != io.github.madmax3553.staticgroot.channels.MediaType.EPISODE) return null
        item.nextEpisodeId?.let { nextId -> itemsById[nextId]?.let { return it } }
        val key = item.seriesId ?: item.title.lowercase()
        val series = itemsById.values.filter {
            it.type == io.github.madmax3553.staticgroot.channels.MediaType.EPISODE &&
                (it.seriesId ?: it.title.lowercase()) == key
        }.sortedWith(compareBy({ it.seTag ?: "" }, { it.id }))
        val idx = series.indexOfFirst { it.id == item.id }
        return if (idx >= 0 && idx + 1 < series.size) series[idx + 1] else null
    }

    /** What channel [runtime] is showing at [nowUnix]. Null when its pool is empty. */
    fun scheduleFor(runtime: ChannelRuntime, nowUnix: Long): ChannelSchedule? {
        val sched = scheduler ?: return null
        val hour = Instant.ofEpochSecond(nowUnix).atZone(stationZone).hour
        val pool = filteredPool(runtime.unrestrictedPool, runtime.definition.timeRestrictions, hour)
        return sched.schedule(runtime.id, pool, runtime.isPremiere, nowUnix)
    }
}
