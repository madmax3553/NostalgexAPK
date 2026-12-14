package io.github.madmax3553.staticgroot

import io.github.madmax3553.staticgroot.channels.ChannelRuntime
import io.github.madmax3553.staticgroot.channels.filteredPool
import io.github.madmax3553.staticgroot.jellyfin.JellyfinClient
import io.github.madmax3553.staticgroot.schedule.ChannelSchedule
import io.github.madmax3553.staticgroot.schedule.ChannelScheduler
import io.github.madmax3553.staticgroot.schedule.FileDayHistory
import java.io.File
import java.time.ZoneId
import java.time.Instant

/**
 * In-memory session shared by the activities. The sign-in itself is persisted separately and
 * encrypted by SessionStore, and the schedule keeps its own day history on disk. What lives here
 * is rebuilt from the server on every cold start.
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

    fun init(historyDir: File) {
        scheduler = ChannelScheduler(stationZone, FileDayHistory(historyDir))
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
