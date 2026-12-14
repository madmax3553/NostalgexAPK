package io.github.madmax3553.staticgroot.schedule

import io.github.madmax3553.staticgroot.channels.MediaItem
import io.github.madmax3553.staticgroot.channels.MediaType
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

/*
 * Port of tvOS DailyManifestScheduler.packDay, blocksInRange and ChannelScheduleBuilder.
 *
 * Times are Unix seconds, as in the Swift code. Each day is packed from local midnight.
 * Yesterday's airings come in as [AiredHistory], so the cross-day seam rules match tvOS
 * when that history exists. Persistence of past days is not ported yet, so on a fresh
 * install the seam rules see no history.
 */

/** Server-authored promotional card rendered during a Bumper break. */
@kotlinx.serialization.Serializable
data class PromoCard(
    val badge: String = "",
    val kicker: String = "",
    val headline: String = "",
    val subhead: String = "",
)

/** Commercial clip assigned server-side so every TV in the house plays the same break. */
@kotlinx.serialization.Serializable
data class AssignedCommercial(
    val itemId: String,
    val durationSeconds: Int,
)

/** One program block on a channel's day. */
data class Block(val item: MediaItem, val startUnix: Long, val endUnix: Long,
    val isBumper: Boolean = false, val mediaOffsetSeconds: Long = 0,
    val isMidBreak: Boolean = false,
    val isShort: Boolean = false,
    val promo: PromoCard? = null,
    val commercials: List<AssignedCommercial> = emptyList()) {
    val durationSeconds: Long get() = endUnix - startUnix
}

/** What a channel aired on a past day, and the day's packed order. Empty when unknown. */
interface AiredHistory {
    fun airedKeys(channelId: Int, dayKey: String): Set<String>
    fun lastAired(channelId: Int, dayKey: String): String?
    /** Saves one packed day, in airing order, so the next day can read it. */
    fun record(channelId: Int, dayKey: String, orderedItemIds: List<String>)
}

object NoHistory : AiredHistory {
    override fun airedKeys(channelId: Int, dayKey: String): Set<String> = emptySet()
    override fun lastAired(channelId: Int, dayKey: String): String? = null
    override fun record(channelId: Int, dayKey: String, orderedItemIds: List<String>) = Unit
}

/**
 * Broadcast-day helpers. A day runs from [START_HOUR]:00 to the next [START_HOUR]:00 local time,
 * not midnight: a film that is on at midnight plays through, and the day's end, with the long
 * station breaks it sometimes needs, falls at 3 am when almost nobody is watching. A day is still
 * named by its calendar date and seeded by that date's midnight, so ordering matches Swift.
 */
object LocalDays {
    const val START_HOUR = 3

    /** The calendar date of the broadcast day containing [unix]. 01:00 on the 13th belongs to the 12th. */
    fun broadcastDate(unix: Long, zone: ZoneId): LocalDate =
        ZonedDateTime.ofInstant(Instant.ofEpochSecond(unix), zone).minusHours(START_HOUR.toLong()).toLocalDate()

    /** When the broadcast day named [date] begins. */
    fun dayStartFor(date: LocalDate, zone: ZoneId): Long = date.atTime(START_HOUR, 0).atZone(zone).toEpochSecond()

    fun startOfDayUnix(unix: Long, zone: ZoneId): Long = dayStartFor(broadcastDate(unix, zone), zone)

    /** Swift: Int(startOfLocalDay.timeIntervalSince1970 / 86400), of the day's calendar date. */
    fun dayNumber(unix: Long, zone: ZoneId): Long = broadcastDate(unix, zone).atStartOfDay(zone).toEpochSecond() / 86400

    fun dayKey(unix: Long, zone: ZoneId): String = broadcastDate(unix, zone).toString()

    fun dayKeyOf(date: LocalDate): String = date.toString()
}

object DailyPacker {

    /** Android station breaks: retain program order and pad to local half-hour slots.
     * The bumper carries the following item for its coming-next card, never for playback.
     */
    fun withBumpers(blocks: List<Block>, dayStart: Long, seconds: Long = 30, channelId: Int = 0): List<Block> {
        require(seconds > 0)
        val end = dayStart + 86400
        val result = ArrayList<Block>()
        val candidates = blocks.distinctBy { movieIdentity(it.item) ?: it.item.id }
        val ordered = ArrayList<Block>()
        val counts = HashMap<String, Int>()
        var previous: String? = null
        // Enough rounds for a full day even with one-minute clips. Lowest-count first
        // balances showings; another title must intervene whenever one is available.
        if (candidates.isNotEmpty() && candidates.all { movieIdentity(it.item) != null }) {
            var projected = 0L
            while (projected < 86400 && ordered.size < 1440) {
                val eligible = candidates.filter { movieIdentity(it.item) != previous }
                val next = (eligible.ifEmpty { candidates }).minBy { counts[movieIdentity(it.item)] ?: 0 }
                val identity = movieIdentity(next.item)!!
                ordered.add(next)
                counts[identity] = (counts[identity] ?: 0) + 1
                previous = identity
                projected += (next.item.duration * 60L).coerceAtLeast(60)
            }
        } else ordered.addAll(blocks)
        var cursor = dayStart
        for ((index, block) in ordered.withIndex()) {
            if (cursor >= end) break
            val runtime = block.item.duration * 60L
            if (runtime > 1800) {
                val halfway = runtime / 2
                val firstEnd = minOf(end, cursor + halfway)
                result.add(Block(block.item, cursor, firstEnd))
                cursor = firstEnd
                if (cursor < end) {
                    val breakEnd = minOf(end, cursor + 60)
                    result.add(Block(block.item, cursor, breakEnd, true, halfway, true))
                    cursor = breakEnd
                }
                if (cursor < end) {
                    val finish = minOf(end, cursor + runtime - halfway)
                    result.add(Block(block.item, cursor, finish, mediaOffsetSeconds = halfway))
                    cursor = finish
                }
            } else {
                val finish = minOf(end, cursor + runtime)
                result.add(Block(block.item, cursor, finish))
                cursor = finish
            }
            if (index + 1 >= ordered.size) break
            // The day ends at 3 am, where a long station break is fine and a film cut off mid-scene
            // is not. Only start a program that airs whole before the day ends. If the next one
            // would not fit, pull a later one that does forward (judged against the latest a
            // break can push its start); if none fits, the day ends on a break.
            val latest = cursor + StationTiming.MAX_BREAK_SECONDS
            if (!fitsDay(ordered[index + 1], latest, end)) {
                val j = (index + 2 until ordered.size).firstOrNull { fitsDay(ordered[it], latest, end) } ?: break
                java.util.Collections.swap(ordered, index + 1, j)
            }
            val next = ordered[index + 1]
            if (cursor < end) {
                val following = ordered.getOrNull(index + 2)
                val startsShowBlock = next.item.type == io.github.madmax3553.staticgroot.channels.MediaType.EPISODE &&
                    following?.item?.type == next.item.type && following.item.title == next.item.title &&
                    (block.item.type != next.item.type || block.item.title != next.item.title)
                val sameMovie = movieIdentity(block.item)?.let { it == movieIdentity(next.item) } == true
                // A one-film library cannot alternate. A five-minute station break
                // separates showings without the former hour-long padding.
                val breakEnd = minOf(end, StationTiming.nextStart(cursor, dayStart,
                    if (sameMovie) 300 else seconds, next.item.type, startsRepeatedShowBlock = startsShowBlock,
                    gridOffset = StationTiming.gridOffset(channelId)))
                // The exact start is known now. A grid-aligned start can push a close fit past the end.
                if (!fitsDay(next, breakEnd, end)) break
                result.add(Block(next.item, cursor, breakEnd, isBumper = true))
                cursor = breakEnd
            }
        }
        if (cursor < end && result.isNotEmpty()) {
            result.add(Block(result.last().item, cursor, end, isBumper = true))
        }
        return result
    }

    /** True when the whole program, with its mid break, airs between [start] and [end]. */
    internal fun fitsDay(block: Block, start: Long, end: Long): Boolean {
        val runtime = block.item.duration * 60L
        val total = runtime + if (runtime > 1800) 60 else 0
        return total <= 0 || start + total <= end
    }

    private fun movieIdentity(item: MediaItem): String? = if (item.type == MediaType.MOVIE &&
        item.librarySource != io.github.madmax3553.staticgroot.channels.LibrarySource.MUSIC_VIDEO)
        item.tmdbID?.let { "tmdb:$it" } ?: "${io.github.madmax3553.staticgroot.channels.stripTrailingYearSuffix(item.title.lowercase())}:${item.year ?: ""}"
        else null

    /** Packs one local day for a channel's pool. Pure: the same inputs give the same blocks. */
    fun packDay(
        pool: List<MediaItem>,
        dayStartUnix: Long,
        dayNumber: Long,
        channelId: Int,
        isPremiereChannel: Boolean,
        yesterdayAiredKeys: Set<String>,
        yesterdayLastItemId: String?,
    ): List<Block> {
        val dayEnd = dayStartUnix + 86400
        val totalPoolSec = pool.sumOf { it.duration * 60L }
        if (totalPoolSec <= 0) return emptyList()

        val unplayed = pool.filter { it.id !in yesterdayAiredKeys }
        val interleaved = PoolOrdering.interleaveByShow(unplayed, channelId, dayNumber)
        val promoted = if (isPremiereChannel) {
            PoolOrdering.promoteRecentlyAdded(interleaved, dayStartUnix, channelId)
        } else {
            interleaved
        }
        val unplayedOrdered = PoolOrdering.groupSequelParts(promoted).toMutableList()

        // Cross-day seam: do not open the day with the title that closed yesterday.
        if (yesterdayLastItemId != null && unplayedOrdered.size > 1 &&
            unplayedOrdered.first().id == yesterdayLastItemId
        ) {
            unplayedOrdered.add(unplayedOrdered.removeAt(0))
        }

        val blocks = ArrayList<Block>()
        var t = dayStartUnix
        for (item in unplayedOrdered) {
            if (t >= dayEnd) break
            val dur = item.duration * 60L
            if (dur <= 0) continue
            val end = t + dur
            blocks.add(Block(item, t, end))
            t = end
        }

        if (t < dayEnd) {
            // Wraparound: fill the rest of the day from the full pool, starting at a
            // golden-ratio offset into the loop.
            val orderedFull = PoolOrdering.groupSequelParts(
                PoolOrdering.interleaveByShow(pool, channelId, dayNumber + 1),
            )
            val goldenShift = (totalPoolSec.toDouble() * 0.6180339887).toLong()
            val offsetSec = (dayNumber * goldenShift) % totalPoolSec

            var posInLoop = offsetSec
            var cycleIndex = 0
            var elapsed = 0L
            for (i in orderedFull.indices) {
                val d = orderedFull[i].duration * 60L
                if (elapsed + d > offsetSec) {
                    cycleIndex = i
                    posInLoop = offsetSec - elapsed
                    break
                }
                elapsed += d
            }

            // Do not start the wraparound on the item that just played.
            val lastPlayed = blocks.lastOrNull()?.item?.id ?: yesterdayLastItemId
            if (orderedFull.size > 1 && lastPlayed != null && orderedFull[cycleIndex].id == lastPlayed) {
                cycleIndex = (cycleIndex + 1) % orderedFull.size
                posInLoop = 0
            }

            var idx = cycleIndex
            var offsetInItem = posInLoop
            while (t < dayEnd) {
                val item = orderedFull[idx % orderedFull.size]
                val fullDur = item.duration * 60L
                if (fullDur <= 0) {
                    idx += 1
                    offsetInItem = 0
                    continue
                }
                val remainingInItem = fullDur - offsetInItem
                val remainingDay = dayEnd - t
                val playSec = minOf(remainingInItem, remainingDay)
                if (playSec <= 0) {
                    idx += 1
                    offsetInItem = 0
                    continue
                }
                val end = t + playSec
                blocks.add(Block(item, t, end))
                t = end
                if (offsetInItem + playSec >= fullDur) {
                    idx += 1
                    offsetInItem = 0
                } else {
                    offsetInItem += playSec
                }
            }
        }
        return blocks
    }
}

/** One entry in a channel's guide. */
data class ScheduleEntry(
    val block: Block,
    val isNowPlaying: Boolean,
) {
    val item: MediaItem get() = block.item
    val startUnix: Long get() = block.startUnix
    val endUnix: Long get() = block.endUnix
}

/** What a channel is showing now, as the guide needs it. Port of ChannelSchedule. */
data class ChannelSchedule(
    val entries: List<ScheduleEntry>,
    val nowPlaying: ScheduleEntry?,
    val upNext: ScheduleEntry?,
    /** Seconds into the current program. */
    val elapsedSeconds: Long,
) {
    /** True while [nowUnix] is inside the current program. A stale schedule fails this. */
    fun isCurrent(nowUnix: Long): Boolean {
        val np = nowPlaying ?: return false
        return np.startUnix <= nowUnix && nowUnix < np.endUnix
    }
}

/**
 * Builds a channel's schedule from its packed days. Caches each day per channel, since the
 * guide asks for the same days many times. Invalidate with [clear] after the pool changes.
 */
class ChannelScheduler(
    private val zone: ZoneId,
    private val history: AiredHistory = NoHistory,
    private val requirePublished: Boolean = false,
) {
    private val dayCache = HashMap<String, List<Block>>()
    private val published = HashMap<Int, java.util.TreeMap<Long, List<Block>>>()

    /**
     * A day the Schedule Service published. It is filed under its own first second and found by its
     * own start and end, so this TV's idea of the station's zone plays no part.
     */
    @Synchronized fun installPublished(channelId: Int, blocks: List<Block>) {
        if (blocks.isEmpty()) return
        published.getOrPut(channelId) { java.util.TreeMap() }[blocks.first().startUnix] = blocks
    }

    @Synchronized fun clearPublished() = published.clear()

    /** Forgets published days that ended before [unix]. */
    @Synchronized fun dropPublishedBefore(unix: Long) {
        published.values.forEach { days -> days.values.removeIf { it.last().endUnix <= unix } }
    }

    private fun publishedDay(channelId: Int, unix: Long): List<Block>? =
        published[channelId]?.floorEntry(unix)?.value?.takeIf { unix < it.last().endUnix }

    @Synchronized fun clear() = dayCache.clear()

    /** The blocks of the local day containing [unix], for one channel's pool. */
    @Synchronized fun dayBlocks(channelId: Int, pool: List<MediaItem>, isPremiere: Boolean, unix: Long): List<Block> {
        publishedDay(channelId, unix)?.let { return it }
        if (requirePublished) return emptyList()
        val dayStart = LocalDays.startOfDayUnix(unix, zone)
        val key = "$channelId|$dayStart|${pool.size}|${pool.firstOrNull()?.id}|${pool.lastOrNull()?.id}"
        return dayCache.getOrPut(key) {
            val yesterdayStart = dayStart - 86400
            val yKey = LocalDays.dayKey(yesterdayStart, zone)
            val programs = DailyPacker.packDay(
                pool = pool.filter { it.duration > 0 },
                dayStartUnix = dayStart,
                dayNumber = LocalDays.dayNumber(unix, zone),
                channelId = channelId,
                isPremiereChannel = isPremiere,
                yesterdayAiredKeys = history.airedKeys(channelId, yKey),
                yesterdayLastItemId = history.lastAired(channelId, yKey),
            )
            val packed = DailyPacker.withBumpers(programs, dayStart, channelId = channelId)
            history.record(channelId, LocalDays.dayKey(unix, zone), packed.filterNot { it.isBumper }.map { it.item.id })
            packed
        }
    }

    /** Blocks that overlap [fromUnix, toUnix), across every local day in the range. */
    fun blocksInRange(channelId: Int, pool: List<MediaItem>, isPremiere: Boolean, fromUnix: Long, toUnix: Long): List<Block> {
        if (requirePublished) return synchronized(this) {
            published[channelId]?.headMap(toUnix, false)?.values.orEmpty()
                .flatMap { day -> day.filter { it.endUnix > fromUnix && it.startUnix < toUnix } }
        }
        val out = ArrayList<Block>()
        var cursor = LocalDays.startOfDayUnix(fromUnix, zone)
        val endDay = LocalDays.startOfDayUnix(toUnix, zone)
        while (cursor <= endDay) {
            // Swift asks for the day at cursor + 1 hour, which lands inside that local day.
            for (b in dayBlocks(channelId, pool, isPremiere, cursor + 3600)) {
                if (b.endUnix > fromUnix && b.startUnix < toUnix) out.add(b)
            }
            cursor = nextDayStart(cursor)
        }
        return out.sortedBy { it.startUnix }
    }

    /**
     * The guide window: 1-hour lookback for Catch-Up plus 24-hour forward horizon.
     */
    fun schedule(channelId: Int, pool: List<MediaItem>, isPremiere: Boolean, nowUnix: Long): ChannelSchedule? {
        val windowStart = (nowUnix / 1800) * 1800 - 3600
        val windowEnd = windowStart + 86400 + 3600
        val blocks = blocksInRange(channelId, pool, isPremiere, windowStart, windowEnd)
        if (blocks.isEmpty()) return null

        val entries = blocks
            .filter { it.endUnix > windowStart && it.startUnix < windowEnd }
            .map { ScheduleEntry(it, isNowPlaying = it.startUnix <= nowUnix && nowUnix < it.endUnix) }
        val nowIdx = entries.indexOfFirst { it.isNowPlaying }
        val nowEntry = entries.getOrNull(nowIdx)
        val upNext = if (nowIdx >= 0) entries.getOrNull(nowIdx + 1) else null
        val elapsed = if (nowEntry != null) maxOf(0L, nowUnix - nowEntry.startUnix) else 0L
        return ChannelSchedule(entries, nowEntry, upNext, elapsed)
    }

    private fun nextDayStart(dayStart: Long): Long {
        return LocalDays.dayStartFor(LocalDays.broadcastDate(dayStart, zone).plusDays(1), zone)
    }
}
