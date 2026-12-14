package io.github.madmax3553.staticgroot.library

import android.content.Context
import android.util.Log
import io.github.madmax3553.staticgroot.AppSession
import io.github.madmax3553.staticgroot.NorthAmericaTimeZone
import io.github.madmax3553.staticgroot.channels.ChannelRuntime
import io.github.madmax3553.staticgroot.channels.MediaItem
import io.github.madmax3553.staticgroot.jellyfin.CommercialClip
import io.github.madmax3553.staticgroot.jellyfin.JellyfinClient
import io.github.madmax3553.staticgroot.jellyfin.JellyfinException
import io.github.madmax3553.staticgroot.schedule.LaunchSnapshot
import io.github.madmax3553.staticgroot.schedule.LaunchSnapshotStore
import io.github.madmax3553.staticgroot.schedule.LibraryMeta
import io.github.madmax3553.staticgroot.schedule.LibraryState
import io.github.madmax3553.staticgroot.schedule.SharedDay
import io.github.madmax3553.staticgroot.schedule.SharedStation
import io.github.madmax3553.staticgroot.schedule.StationClock
import io.github.madmax3553.staticgroot.schedule.StationSetup
import io.github.madmax3553.staticgroot.schedule.StoredBlock
import java.time.Instant
import java.time.ZoneOffset
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Keeps a running TV in step with the Schedule Service and with Jellyfin, without a restart.
 *
 * The Schedule Service builds every day of the schedule (docs/adr/0001). A TV only reads it. This
 * object runs after launch, on one low-priority thread, and on each pass:
 *
 *  1. Reads the service: its clock, its channel list, and whether another TV saw the library change.
 *  2. Reloads the library from Jellyfin when something changed, so titles are current. A cheap
 *     count-and-changed-since check first, then only the changed series and films, or the whole
 *     library when that is not enough (a deletion, a first run, three days since the last full load).
 *  3. Reads the days the service has published for the next [HORIZON_DAYS] days.
 *
 * It never builds a day. When the service cannot be reached, [onServiceLost] is called and the
 * passes carry on, so the guide can show the Offline Screen and come back when it answers.
 */
object LibraryMaintenance {

    private const val TAG = "StaticGroot"
    const val HORIZON_DAYS = 7
    private const val FIRST_DELAY_S = 90L
    private const val TICK_S = 15 * 60L
    private const val PROBE_EVERY_S = 60 * 60L
    private const val FULL_RELOAD_S = 3 * 24 * 3600L
    private const val PROBE_OVERLAP_S = 600L
    private const val FETCH_THREADS = 6

    /** Called off the main thread when a pass cannot reach the Schedule Service. */
    @Volatile var onServiceLost: (() -> Unit)? = null

    private class State(
        val ctx: Context,
        val client: JellyfinClient,
        val store: LaunchSnapshotStore,
        var items: List<MediaItem>,
        var commercials: List<CommercialClip>,
        /** Days as the service published them, keyed "channelId|dayKey". */
        val published: HashMap<String, List<StoredBlock>>,
        var meta: LibraryMeta,
        /** True when [items] came straight from Jellyfin at [loadedAtSec] and nothing has verified them since. */
        var justLoaded: Boolean,
        val loadedAtSec: Long,
    ) {
        var lookup: Map<String, MediaItem> = items.associateBy { it.id }
        var serverLib: LibraryState? = null
        var lastProbeAt = 0L
        var forceFull = false
    }

    @Volatile private var state: State? = null
    private var future: ScheduledFuture<*>? = null
    private val executor by lazy {
        Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "library-maintenance").apply { isDaemon = true; priority = Thread.MIN_PRIORITY }
        }
    }

    /**
     * Starts the passes. [fresh] says the items came from Jellyfin moments ago; otherwise they are
     * a saved snapshot's and the first pass checks them. Does nothing in Standalone Mode.
     */
    @Synchronized fun attach(
        ctx: Context, client: JellyfinClient, store: LaunchSnapshotStore,
        items: List<MediaItem>, commercials: List<CommercialClip>,
        published: Map<String, List<StoredBlock>>, meta: LibraryMeta, fresh: Boolean,
    ) {
        if (AppSession.sharedStation == null) return
        val now = nowSec()
        state = State(ctx.applicationContext, client, store, items, commercials, HashMap(published),
            if (fresh) meta.copy(fullLoadAt = now) else meta, justLoaded = fresh, loadedAtSec = if (fresh) now else 0L)
        if (future == null) future = executor.scheduleWithFixedDelay({ tick() }, FIRST_DELAY_S, TICK_S, TimeUnit.SECONDS)
    }

    /** Runs a pass now, off the caller's thread. */
    fun requestSoon() {
        if (state != null) executor.execute { tick() }
    }

    @Synchronized private fun tick() {
        val s = state ?: return
        val shared = AppSession.sharedStation ?: return
        val started = System.currentTimeMillis()
        val setup = try {
            shared.syncClock(NorthAmericaTimeZone.zoneIds)
            shared.currentSetup()
        } catch (e: Exception) {
            Log.w(TAG, "LIBRARY schedule service unreachable (${e.message})")
            onServiceLost?.invoke()
            return
        }
        for ((name, step) in listOf<Pair<String, () -> Unit>>(
            "poll" to { poll(s, shared) }, "refresh" to { refresh(s) }, "days" to { syncDays(s, shared, setup) },
        )) {
            try {
                step()
            } catch (e: Exception) {
                Log.w(TAG, "LIBRARY $name failed (${e.javaClass.simpleName}: ${e.message})")
            }
        }
        Log.i(TAG, "LIBRARY tick done in ${System.currentTimeMillis() - started}ms items=${s.items.size} days=${s.published.size}")
    }

    // MARK: - 1. The Schedule Service's view of the library

    private fun poll(s: State, shared: SharedStation) {
        val lib = try { shared.library() } catch (e: JellyfinException) { s.serverLib = null; return }
        s.serverLib = lib
        if (s.meta.stamp.isNotEmpty() && lib.stamp == s.meta.stamp && lib.revision != s.meta.revision) {
            s.meta = s.meta.copy(revision = lib.revision) // agree on content: take the service's revision
        }
    }

    // MARK: - 2. The library

    private enum class Mode { NONE, INCREMENTAL, FULL }

    private fun refresh(s: State) {
        val pipeline = LibraryPipeline(s.ctx)
        val now = nowSec()
        if (s.meta.stamp.isEmpty()) s.meta = s.meta.copy(stamp = pipeline.contentStamp(s.items))

        if (s.justLoaded) {
            // Items came from Jellyfin at launch. Record what the library looked like, and tell the service.
            val probe = s.client.probeLibrary(null)
            s.meta = s.meta.copy(counts = probe.counts, probeAtIso = iso(s.loadedAtSec - PROBE_OVERLAP_S))
            s.justLoaded = false
            s.lastProbeAt = now
            announce(s, s.meta.stamp, s.items.size)
            saveSnapshot(s)
            return
        }

        val server = s.serverLib
        val serverDiffers = server != null && server.stamp.isNotEmpty() && server.stamp != s.meta.stamp
        val probeDue = now - s.lastProbeAt >= PROBE_EVERY_S
        if (!probeDue && !serverDiffers && !s.forceFull && s.meta.fullLoadAt != 0L) return

        val sinceIso = s.meta.probeAtIso.ifEmpty { null }
        val probeIso = iso(now - PROBE_OVERLAP_S)
        val probe = s.client.probeLibrary(sinceIso)
        s.lastProbeAt = now

        val old = s.meta.counts
        val decreased = old.isNotEmpty() && probe.counts.any { (k, v) -> v < (old[k] ?: 0) }
        val newLibrary = old.isNotEmpty() && probe.counts.keys.any { it !in old }
        val grew = old.isNotEmpty() && probe.counts.any { (k, v) -> v > (old[k] ?: v) }
        val fullDue = s.forceFull || s.meta.fullLoadAt == 0L || now - s.meta.fullLoadAt > FULL_RELOAD_S ||
            sinceIso == null || old.isEmpty()
        val mode = when {
            fullDue || decreased || newLibrary -> Mode.FULL
            probe.changed > 0 || grew -> Mode.INCREMENTAL
            serverDiffers -> Mode.FULL // another TV saw a change this check could not find
            else -> Mode.NONE
        }
        Log.i(TAG, "LIBRARY check mode=$mode changed=${probe.changed} grew=$grew decreased=$decreased " +
            "serverDiffers=$serverDiffers full=$fullDue")

        if (mode == Mode.NONE) {
            s.meta = s.meta.copy(counts = probe.counts, probeAtIso = probeIso)
            saveSnapshot(s)
            return
        }

        var full = mode == Mode.FULL
        var items = s.items
        var commercials = s.commercials
        if (!full) {
            items = try {
                pipeline.loadChanged(s.client, sinceIso!!, s.items)
            } catch (e: Exception) {
                Log.w(TAG, "LIBRARY incremental failed (${e.message}), loading everything")
                full = true
                s.items
            }
        }
        if (full) {
            val loaded = pipeline.loadAll(s.client)
            if (!loaded.complete) {
                // Part of the library did not answer. Keep what this TV has and try again next pass.
                Log.w(TAG, "LIBRARY reload was partial, keeping the current library")
                return
            }
            items = loaded.items
            commercials = loaded.commercials
        }
        s.forceFull = false
        applyItems(s, items, commercials, probe.counts, probeIso, full)
    }

    /** Swaps a new library in, so titles on the published days come from it, and tells the service. */
    private fun applyItems(
        s: State, items: List<MediaItem>, commercials: List<CommercialClip>,
        counts: Map<String, Int>, probeIso: String, full: Boolean,
    ) {
        val stamp = LibraryPipeline(s.ctx).contentStamp(items)
        s.items = items
        s.lookup = items.associateBy { it.id }
        s.commercials = commercials
        s.meta = s.meta.copy(stamp = stamp, counts = counts, probeAtIso = probeIso,
            fullLoadAt = if (full) nowSec() else s.meta.fullLoadAt)
        AppSession.itemsById = s.lookup
        if (full) AppSession.commercials = commercials
        installAll(s)
        announce(s, stamp, items.size)
        saveSnapshot(s)
        AppSession.notifySchedulesUpdated()
        Log.i(TAG, "LIBRARY applied items=${items.size} full=$full stamp=$stamp revision=${s.meta.revision}")
    }

    /** Tells the service what this TV has, or takes its revision when the content already matches. */
    private fun announce(s: State, stamp: String, count: Int) {
        val shared = AppSession.sharedStation ?: return
        val lib = try {
            val current = shared.library()
            if (current.stamp == stamp) current else shared.postLibrary(stamp, count)
        } catch (e: JellyfinException) {
            return
        }
        s.serverLib = lib
        s.meta = s.meta.copy(revision = lib.revision)
    }

    // MARK: - 3. The published days

    private fun syncDays(s: State, shared: SharedStation, setup: StationSetup) {
        val channels = runtimeChannels(setup)
        val rebuilt = setup.version != s.meta.setupVersion
        if (rebuilt) {
            // The service rebuilt the schedule or changed the channel list. Nothing saved is current.
            Log.i(TAG, "LIBRARY schedule changed on the service (version ${s.meta.setupVersion} -> ${setup.version})")
            s.published.clear()
        }
        val fetched = fetchMissing(shared, channels, s.published.keys, dayKeys(), s.lookup)
        if (!rebuilt && fetched.isEmpty() && channels.map { it.id } == AppSession.channels.map { it.id }) {
            dropPast(s)
            return
        }
        s.published.putAll(fetched)
        s.meta = s.meta.copy(setupVersion = setup.version)
        AppSession.channels = channels
        if (rebuilt) AppSession.scheduler?.clearPublished()
        installAll(s)
        dropPast(s)
        saveSnapshot(s)
        AppSession.notifySchedulesUpdated()
        Log.i(TAG, "LIBRARY read ${fetched.size} channel-days from the service, ${channels.size} channels")
    }

    private fun installAll(s: State) {
        val scheduler = AppSession.scheduler ?: return
        for ((key, blocks) in s.published) {
            scheduler.installPublished(key.substringBefore('|').toInt(), SharedStation.resolve(SharedDay(blocks), s.lookup))
        }
    }

    private fun dropPast(s: State) {
        val cutoff = nowSec() - 2 * 3600
        s.published.values.removeIf { it.isEmpty() || it.last().endUnix <= cutoff }
        AppSession.scheduler?.dropPublishedBefore(cutoff)
    }

    /** The channels the service has on air, in guide order. The service decides the list; a TV keeps no pools. */
    fun runtimeChannels(setup: StationSetup): List<ChannelRuntime> =
        setup.channels.filter { it.enabled }.map { ChannelRuntime(it.definition, emptyList()) }.sortedBy { it.number }

    /**
     * The day keys worth asking for: yesterday through the horizon, counted in UTC. The service
     * names its days in station time, so the range is a day wider at each end than it needs to be,
     * and no zone arithmetic is done on the TV.
     */
    fun dayKeys(days: Int = HORIZON_DAYS): List<String> {
        val today = Instant.ofEpochSecond(StationClock.nowUnix()).atOffset(ZoneOffset.UTC).toLocalDate()
        return (-1L..days.toLong()).map { today.plusDays(it).toString() }
    }

    /**
     * Reads from the service every day in [dayKeys] that is not in [have]. A day the service has
     * not built is skipped, and so is a day none of whose programs this TV can see. Throws when
     * the service cannot be reached.
     */
    fun fetchMissing(
        shared: SharedStation, channels: List<ChannelRuntime>, have: Set<String>,
        dayKeys: List<String>, lookup: Map<String, MediaItem>,
    ): Map<String, List<StoredBlock>> {
        val wanted = channels.flatMap { ch -> dayKeys.map { ch.id to it } }.filter { (id, day) -> "$id|$day" !in have }
        if (wanted.isEmpty()) return emptyMap()
        val pool = Executors.newFixedThreadPool(FETCH_THREADS)
        try {
            val tasks = wanted.map { (id, day) -> "$id|$day" to pool.submit(Callable { shared.storedDay(id, day) }) }
            val out = HashMap<String, List<StoredBlock>>()
            for ((key, task) in tasks) {
                val blocks = try { task.get() } catch (e: java.util.concurrent.ExecutionException) { throw e.cause ?: e }
                if (blocks != null && blocks.any { !it.isBumper && it.itemId in lookup }) out[key] = blocks
            }
            return out
        } finally {
            pool.shutdownNow()
        }
    }

    // MARK: - Snapshot

    private fun saveSnapshot(s: State) {
        val shared = AppSession.sharedStation ?: return
        s.store.save(LaunchSnapshot(
            stationId = shared.stationId,
            generation = shared.generationNow,
            timeZone = AppSession.stationZoneId,
            savedAtEpochSeconds = nowSec(),
            lastChannelId = AppSession.lastChannelId,
            channels = AppSession.channels.map { it.definition },
            items = s.items,
            commercials = s.commercials,
            publishedDays = HashMap(s.published),
            library = s.meta,
        ))
    }

    private fun nowSec() = StationClock.nowUnix()
    private fun iso(epochSeconds: Long): String = Instant.ofEpochSecond(epochSeconds).toString()
}
