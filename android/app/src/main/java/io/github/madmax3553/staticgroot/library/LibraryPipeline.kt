package io.github.madmax3553.staticgroot.library

import android.content.Context
import android.util.Log
import io.github.madmax3553.staticgroot.BuildConfig
import io.github.madmax3553.staticgroot.channels.ChannelConfigLoader
import io.github.madmax3553.staticgroot.channels.ChannelMemberships
import io.github.madmax3553.staticgroot.channels.ChannelPools
import io.github.madmax3553.staticgroot.channels.ChannelRuntime
import io.github.madmax3553.staticgroot.channels.FilterClock
import io.github.madmax3553.staticgroot.channels.LibrarySource
import io.github.madmax3553.staticgroot.channels.Lineup
import io.github.madmax3553.staticgroot.channels.MediaEnrichment
import io.github.madmax3553.staticgroot.channels.MediaItem
import io.github.madmax3553.staticgroot.enrichment.EnrichmentService
import io.github.madmax3553.staticgroot.enrichment.EnrichmentStore
import io.github.madmax3553.staticgroot.enrichment.MusicEnrichmentService
import io.github.madmax3553.staticgroot.enrichment.MusicEnrichmentStore
import io.github.madmax3553.staticgroot.enrichment.OmdbClient
import io.github.madmax3553.staticgroot.enrichment.TmdbClient
import io.github.madmax3553.staticgroot.jellyfin.CommercialClip
import io.github.madmax3553.staticgroot.jellyfin.CommercialClips
import io.github.madmax3553.staticgroot.jellyfin.HttpUrlJellyfinHttp
import io.github.madmax3553.staticgroot.jellyfin.JellyfinClient
import io.github.madmax3553.staticgroot.jellyfin.JellyfinItem
import io.github.madmax3553.staticgroot.jellyfin.JellyfinMapping
import io.github.madmax3553.staticgroot.jellyfin.LibrarySection
import io.github.madmax3553.staticgroot.schedule.StationClock
import io.github.madmax3553.staticgroot.schedule.SharedStation
import java.io.File
import java.security.MessageDigest
import java.time.ZoneId
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors

/**
 * Loading the Jellyfin library, shared by the launch screen and the background refresher. In
 * Standalone Mode it also turns the library into channels: enrich, build pools, build the lineup.
 * With the Schedule Service on, the service decides the channels and a TV builds none.
 *
 * Blocking calls. Run them on a background thread. [onStatus] receives short progress text
 * and may be ignored.
 */
class LibraryPipeline(private val ctx: Context) {

    /** [complete] is false when a library or a show failed to load and was left out. */
    class Loaded(val items: List<MediaItem>, val commercials: List<CommercialClip>, val complete: Boolean = true)

    /**
     * Every library, from scratch. A library that fails to load is left out, and so are the
     * episodes of a show that fails, so one bad request does not cost the whole launch. Throws
     * when nothing could be loaded.
     */
    fun loadAll(client: JellyfinClient, onStatus: (String) -> Unit = {}): Loaded {
        onStatus("Loading libraries...")
        val items = ArrayList<MediaItem>()
        val commercials = ArrayList<CommercialClip>()
        val sections = client.loadSections()
        Log.i(TAG, "sections=${sections.size}")
        var skipped = 0
        var lastError: Exception? = null
        for (section in sections) {
            try {
                skipped += loadSection(client, section, items, commercials)
            } catch (e: Exception) {
                skipped++
                lastError = e
                Log.w(TAG, "section '${section.title}' failed and was left out (${e.message})")
            }
        }
        if (lastError != null && items.isEmpty()) throw lastError
        applyMusicCache(items)
        return Loaded(items, commercials, complete = skipped == 0)
    }

    /** Adds one library's items. Returns how many of its shows failed and were left out. */
    private fun loadSection(
        client: JellyfinClient, section: LibrarySection,
        items: MutableList<MediaItem>, commercials: MutableList<CommercialClip>,
    ): Int {
        if (CommercialClips.isLibrary(section.title)) {
            client.loadItems(section.id, "Movie,Video,MusicVideo").mapNotNullTo(commercials) {
                CommercialClips.fromItem(it)
            }
            return 0
        }
        if (isShortsSection(section.title)) {
            val raw = client.loadItems(section.id, "Movie,Video,Episode")
            var shortCount = 0
            var trailerCount = 0
            for (clip in raw) {
                val sec = ((clip.RunTimeTicks ?: 0L) + 5_000_000L) / 10_000_000L
                val rawName = clip.Name.orEmpty()
                if (TRAILER_RE.containsMatchIn(rawName) || sec in 15L..210L) {
                    if (sec in 15L..240L) {
                        CommercialClips.fromItem(clip)?.let { commercials.add(it); trailerCount++ }
                    }
                    continue
                }
                mapShortItem(clip)?.let { items.add(it); shortCount++ }
            }
            Log.i(TAG, "section '${section.title}' shorts=$shortCount trailers=$trailerCount (raw=${raw.size})")
            return 0
        }
        Log.i(TAG, "section '${section.title}' collectionType=${section.collectionType} type=${section.type}")
        if (section.type == "show") {
            val series = client.loadSeries(section.id)
            var failed = 0
            val episodes = loadEpisodes(client, series) { show ->
                failed++
                Log.w(TAG, "  episodes of '${show.Name}' failed and were left out")
            }
            items.addAll(episodes)
            Log.i(TAG, "  series=${series.size} episodes loaded=${episodes.size} failed shows=$failed")
            return failed
        }
        val isMusic = section.type == "musicvideo"
        val musicVideoCount = if (isMusic) client.countItems(section.id, "MusicVideo") else 0
        Log.i(TAG, "  isMusic=$isMusic MusicVideo=$musicVideoCount")
        val raw = client.loadMovies(section.id, includeItemTypes = JellyfinMapping.itemTypesFor(isMusic, musicVideoCount))
        val mapped = raw.mapNotNull { JellyfinMapping.toMediaItem(it, isMusicSection = isMusic) }
        Log.i(TAG, "  loaded raw=${raw.size} mapped=${mapped.size} (no runtime dropped: ${raw.size - mapped.size})")
        items.addAll(mapped)
        return 0
    }

    /**
     * Only what Jellyfin saved since [sinceIso], merged into [previous]. A series that changed, or
     * that has a changed episode, is reloaded whole, because its title, year and TMDB id come from
     * the series and every episode carries them. Returns the merged list.
     *
     * It cannot see a deletion; the caller falls back to [loadAll] when item counts fall.
     */
    fun loadChanged(client: JellyfinClient, sinceIso: String, previous: List<MediaItem>): List<MediaItem> {
        val merged = LinkedHashMap<String, MediaItem>(previous.size * 2)
        previous.forEach { merged[it.id] = it }
        for (section in client.loadSections()) {
            if (CommercialClips.isLibrary(section.title)) continue
            if (isShortsSection(section.title)) {
                val raw = client.loadItems(section.id, "Movie,Video,Episode", sinceIso)
                var count = 0
                for (clip in raw) {
                    val sec = ((clip.RunTimeTicks ?: 0L) + 5_000_000L) / 10_000_000L
                    val rawName = clip.Name.orEmpty()
                    if (TRAILER_RE.containsMatchIn(rawName) || sec in 15L..210L) continue
                    mapShortItem(clip)?.let { merged[it.id] = it; count++ }
                }
                Log.i(TAG, "LIBRARY incremental shorts changed=$count")
                continue
            }
            if (section.type == "show") {
                val changedSeries = client.loadSeries(section.id, sinceIso)
                val changedEpisodes = client.loadItems(section.id, "Episode", sinceIso)
                val seriesIds = (changedSeries.map { it.Id } + changedEpisodes.mapNotNull { it.SeriesId }).distinct()
                if (seriesIds.isEmpty()) continue
                val shows = client.loadSeries(section.id).associateBy { it.Id }
                val reload = seriesIds.mapNotNull { shows[it] }
                val episodes = loadEpisodes(client, reload)
                val reloaded = reload.map { it.Id }.toSet()
                merged.values.removeAll { it.seriesId in reloaded }
                episodes.forEach { merged[it.id] = it }
                Log.i(TAG, "LIBRARY incremental series reloaded=${reload.size} episodes=${episodes.size}")
                continue
            }
            val isMusic = section.type == "musicvideo"
            val musicVideoCount = if (isMusic) client.countItems(section.id, "MusicVideo") else 0
            val raw = client.loadMovies(section.id, JellyfinMapping.itemTypesFor(isMusic, musicVideoCount), sinceIso)
            val mapped = raw.mapNotNull { JellyfinMapping.toMediaItem(it, isMusicSection = isMusic) }
            mapped.forEach { merged[it.id] = it }
            Log.i(TAG, "LIBRARY incremental movies changed=${mapped.size}")
        }
        val out = ArrayList(merged.values)
        applyMusicCache(out)
        return out
    }

    /** Music genres, artists and years resolved on earlier launches. */
    private fun applyMusicCache(items: MutableList<MediaItem>) {
        val cached = MusicEnrichmentStore(File(ctx.filesDir, "music_enrichment_cache.json")).load()
        if (cached.isNotEmpty()) {
            for (i in items.indices) items[i] = MusicEnrichmentService.apply(listOf(items[i]), cached).first()
        }
        Log.i(TAG, "MUSIC cached rows=${cached.size}")
    }

    /**
     * A short hash of what Jellyfin told us, the same on every TV that loaded the same library.
     * Left out on purpose: anything this TV derives locally (music years and genres from the
     * MusicBrainz cache, enrichment), which would make two TVs disagree forever.
     */
    fun contentStamp(items: List<MediaItem>): String {
        val md = MessageDigest.getInstance("SHA-256")
        items.map {
            if (it.librarySource == LibrarySource.MUSIC_VIDEO) "${it.id}|${it.title}"
            else "${it.id}|${it.title}|${it.seTag.orEmpty()}|${it.episodeTitle.orEmpty()}|${it.year ?: ""}|${it.tmdbID.orEmpty()}|${it.duration}"
        }.sorted().forEach { md.update(it.toByteArray()); md.update('\n'.code.toByte()) }
        return md.digest().take(12).joinToString("") { "%02x".format(it) }
    }

    /** Episodes for many series at once. Six requests in flight, as a simple cap. */
    /** With [onFailed], a show whose episodes cannot be read is reported and left out. Without it, the failure is thrown. */
    fun loadEpisodes(
        client: JellyfinClient, series: List<JellyfinItem>, onFailed: ((JellyfinItem) -> Unit)? = null,
    ): List<MediaItem> {
        val pool = Executors.newFixedThreadPool(EPISODE_FETCH_THREADS)
        try {
            val futures = series.map { show ->
                show to pool.submit<List<MediaItem>> {
                    client.loadEpisodes(show.Id).mapNotNull { JellyfinMapping.toEpisode(it, show) }
                }
            }
            return futures.flatMap { (show, future) ->
                try {
                    future.get()
                } catch (e: ExecutionException) {
                    if (onFailed == null) throw e.cause ?: e
                    onFailed(show)
                    emptyList()
                }
            }
        } finally {
            pool.shutdownNow()
        }
    }

    /**
     * TMDB and OMDb metadata for the rule filter, from the cache and the network. Never throws:
     * a channel lineup built without enrichment is worse than one built with it, but a launch
     * that cannot finish is worse than both. Skipped without a TMDB key, as on tvOS.
     */
    fun enrich(items: List<MediaItem>, onStatus: (String) -> Unit = {}): Map<String, MediaEnrichment> = try {
        val tmdbKey = BuildConfig.TMDB_API_KEY
        val omdbKey = BuildConfig.OMDB_API_KEY
        val enrichHttp = HttpUrlJellyfinHttp(readTimeoutMs = 15_000)
        val service = EnrichmentService(
            tmdb = if (tmdbKey.isNotBlank()) TmdbClient(enrichHttp, tmdbKey) else null,
            omdb = if (omdbKey.isNotBlank()) OmdbClient(enrichHttp, omdbKey) else null,
            store = EnrichmentStore(File(ctx.filesDir, "enrichment_cache.json")),
            log = { Log.i(TAG, "ENRICHMENT $it") },
        )
        if (tmdbKey.isBlank()) Log.i(TAG, "ENRICHMENT no TMDB key configured, using cache only")
        onStatus("Reading metadata cache…")
        service.enrich(items) { done, total -> onStatus("Fetching metadata $done/$total") }.records
    } catch (e: Exception) {
        Log.w(TAG, "ENRICHMENT failed, building channels without it", e)
        emptyMap()
    }

    /**
     * Standalone Mode only: the guide's channels for the current library. Builds every pool from
     * channels.json, then the lineup (static channels less the seasonal bundles, plus the one
     * in-season channel).
     */
    fun buildChannels(items: List<MediaItem>, zone: ZoneId, onStatus: (String) -> Unit = {}): List<ChannelRuntime> {
        val enrichment = enrich(items, onStatus)
        onStatus("Building ${items.size} items into channels. This can take a while on a TV.")
        val config = ChannelConfigLoader.parse(ctx.assets.open("channels.json").bufferedReader().use { it.readText() })
        val memberships = ChannelMemberships.parse(
            ctx.assets.open("channels-memberships.json").bufferedReader().use { it.readText() },
        )
        val clock = FilterClock(StationClock.nowUnix(), zone)
        val static = ChannelPools.buildAll(config, items, enrichment = enrichment, memberships = memberships, clock = clock)
        return try {
            Lineup.build(config, static, items, emptyList(), clock.now.toLocalDate()).channels
        } catch (e: Exception) {
            Log.w(TAG, "LINEUP failed (${e.javaClass.simpleName}), using the static channels", e)
            static
        }
    }

    private fun isShortsSection(title: String): Boolean = SHORTS_SECTION_RE.containsMatchIn(title)

    /**
     * Maps a clip from a Jellyfin Shorts library so server-scheduled Short blocks resolve cleanly
     * in SharedStation without leaking into regular movie channel pools.
     */
    private fun mapShortItem(clip: JellyfinItem): MediaItem? {
        val base = JellyfinMapping.toMediaItem(clip, isMusicSection = false) ?: return null
        val rawName = clip.Name.orEmpty().ifBlank { "Short" }
        val cleanTitle = rawName
            .replace(SHORT_ID_SUFFIX_RE, "")
            .replace(SHORT_PREFIX_RE, "")
            .trim()
            .ifEmpty { rawName }
        return base.copy(
            title = cleanTitle,
            genres = listOf("Short"),
            year = null,
            titleYear = null,
            tmdbID = null,
            imdbID = null,
        )
    }

    companion object {
        private const val TAG = "StaticGroot"
        private const val EPISODE_FETCH_THREADS = 6
        private val SHORTS_SECTION_RE = Regex("shorts?", RegexOption.IGNORE_CASE)
        private val TRAILER_RE = Regex("trailer", RegexOption.IGNORE_CASE)
        private val SHORT_ID_SUFFIX_RE = Regex("\\s*\\[[A-Za-z0-9_-]{6,}\\]\\s*$")
        private val SHORT_PREFIX_RE = Regex(
            "^(?:Movie Trailer|SciFiShort|ActionCrime|ToonsShort|ComedyShort|DramaShort|Short Film)\\s*[-:]\\s*",
            RegexOption.IGNORE_CASE,
        )
    }
}
