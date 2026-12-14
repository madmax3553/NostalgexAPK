package io.github.madmax3553.staticgroot.schedule

import android.content.Context
import android.util.Log
import io.github.madmax3553.staticgroot.channels.ChannelDefinition
import io.github.madmax3553.staticgroot.channels.MediaItem
import io.github.madmax3553.staticgroot.jellyfin.HttpUrlJellyfinHttp
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import java.net.URLEncoder
import io.github.madmax3553.staticgroot.jellyfin.LearnedPlayback
import io.github.madmax3553.staticgroot.jellyfin.PlaybackFailure
import io.github.madmax3553.staticgroot.jellyfin.PlaybackObservation

/**
 * Where the Schedule Service is, and whether this TV uses it. By default it is on, found on port
 * 8787 of the signed-in Jellyfin host and identified by the station's SHA-256(serverId|userId)
 * hash. Switched off, the TV runs in Standalone Mode.
 */
class CompanionSettings(context: Context) {
    private val prefs = io.github.madmax3553.staticgroot.SecurePrefs.open(context, "staticgroot_companion")
    val enabled get() = prefs.getBoolean("enabled", true)
    val url get() = prefs.getString("url", "").orEmpty()
    fun resolveUrl(jellyfinServerUrl: String): String =
        url.ifBlank { SharedStation.defaultUrl(jellyfinServerUrl) }
    fun save(url: String, enabled: Boolean = true) {
        val trimmed = url.trim().trimEnd('/')
        require(trimmed.isBlank() || (trimmed.startsWith("http://") || trimmed.startsWith("https://")))
        prefs.edit().putBoolean("enabled", enabled).putString("url", trimmed).apply()
    }
}

@Serializable data class SharedChannel(val id: Int, val name: String, val enabled: Boolean = true,
    val definition: ChannelDefinition)
@Serializable data class StationSetup(val version: Int = 1, val timeZone: String,
    val channels: List<SharedChannel>, val generation: Int = 0)
@Serializable data class StoredBlock(val itemId: String, val startUnix: Long, val endUnix: Long,
    val isBumper: Boolean, val mediaOffsetSeconds: Long, val isMidBreak: Boolean,
    val movieIdentity: String? = null,
    val isShort: Boolean = false,
    val promo: PromoCard? = null,
    val commercials: List<AssignedCommercial> = emptyList())
@Serializable data class SharedDay(val blocks: List<StoredBlock>, val generation: Int = 0)
@Serializable data class LibraryState(val revision: Int = 0, val stamp: String = "", val itemCount: Int = 0,
    val updatedAt: Long = 0)
@Serializable data class Selection(val channelId: Int? = null)
@Serializable private data class LibraryPost(val stamp: String, val itemCount: Int)
/** The Schedule Service's time, the station zone's UTC offset, and the offset of each zone asked for. */
@Serializable data class StationTime(val nowUnixMs: Long, val timeZone: String, val utcOffsetMinutes: Int,
    val zones: Map<String, Int> = emptyMap())

class SharedStation(val base: String, val stationId: String) {
    private val http = HttpUrlJellyfinHttp()
    private val quickHttp = HttpUrlJellyfinHttp(connectTimeoutMs = 4_000, readTimeoutMs = 4_000)
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }
    private val headers = mapOf("Accept" to "application/json")
    private val root = "$base/v1/stations/$stationId"
    private var generation = 0
    val generationNow: Int get() = generation

    /**
     * Reads the service's clock and sets the [StationClock] from it. Throws when the service
     * cannot be reached. Short timeouts: this is also how the app finds out the service is down.
     */
    fun syncClock(zoneIds: Collection<String>): StationTime {
        val sent = android.os.SystemClock.elapsedRealtime()
        val time = json.decodeFromString(StationTime.serializer(),
            quickHttp.get("$root/clock?zones=${zoneIds.joinToString(",")}", headers))
        StationClock.apply(time, sent, android.os.SystemClock.elapsedRealtime())
        return time
    }

    /** The service's view of the library. An older service has no such route and throws. */
    fun library(): LibraryState = json.decodeFromString(LibraryState.serializer(), http.get("$root/library", headers))

    /** Tells the service what this TV loaded. A new stamp raises the revision for every TV. */
    fun postLibrary(stamp: String, itemCount: Int): LibraryState = json.decodeFromString(
        LibraryState.serializer(), http.post("$root/library", headers,
            json.encodeToString(LibraryPost.serializer(), LibraryPost(stamp, itemCount))))

    /** The channel list, its version and the generation. Throws with status 503 until the first week is built. */
    fun currentSetup(): StationSetup = json.decodeFromString(StationSetup.serializer(), http.get("$root/setup", headers))
        .also { generation = it.generation }

    /** A day as the service published it, or null when it has not built that day for that channel. */
    fun storedDay(channelId: Int, dayKey: String): List<StoredBlock>? = try {
        json.decodeFromString(SharedDay.serializer(), http.get("$root/days/$channelId/$dayKey", headers)).blocks
    } catch (e: io.github.madmax3553.staticgroot.jellyfin.JellyfinException) {
        if (e.status == 404) null else throw e
    }

    /** Asks the service to rebuild every week on air from the library as it is now. Takes several seconds. */
    fun rebuildSchedule() { http.post("$root/build-week", headers, "{}") }

    fun selection(): Int? = json.decodeFromString(Selection.serializer(),
        http.get("$root/selection", headers)).channelId

    fun select(id: Int) { http.post("$root/selection", headers,
        json.encodeToString(Selection.serializer(), Selection(id))) }

    fun learnedPlayback(itemId: String, source: String, device: String): LearnedPlayback {
        fun encode(s: String) = URLEncoder.encode(s, "UTF-8")
        return json.decodeFromString(LearnedPlayback.serializer(), http.get(
            "$root/playback?itemId=${encode(itemId)}&source=${encode(source)}&device=${encode(device)}", headers))
    }

    fun reportPlayback(sample: PlaybackObservation) {
        http.post("$root/playback", headers, json.encodeToString(PlaybackObservation.serializer(), sample))
    }

    /** An older service has no such route and throws; the caller ignores it. */
    fun reportFailure(failure: PlaybackFailure) {
        http.post("$root/failures", headers, json.encodeToString(PlaybackFailure.serializer(), failure))
    }

    companion object {
        const val DEFAULT_PORT = 8787
        private const val TAG = "StaticGroot"

        /**
         * Published days are shared, so a program this device cannot see (removed from
         * the library, or hidden from this user) is not rewritten. Its slot goes to a station break
         * instead, and breaks that end up side by side become one. The break's item is only for the
         * coming-next card: the next program still on the schedule, else the previous one. A day with
         * none left resolves to nothing.
         */
        fun resolve(saved: SharedDay, items: Map<String, MediaItem>): List<Block> {
            val present = saved.blocks.filter { !it.isBumper && it.itemId in items }
            if (present.isEmpty()) {
                if (saved.blocks.isNotEmpty()) Log.w(TAG, "SHARED day has no programs this user can see, leaving it off air")
                return emptyList()
            }
            val missing = saved.blocks.filter { it.itemId !in items }.map { it.itemId }.toSet()
            if (missing.isNotEmpty()) Log.w(TAG, "SHARED ${missing.size} published programs unavailable, filling with station breaks")
            val result = ArrayList<Block>()
            for ((index, stored) in saved.blocks.withIndex()) {
                val item = items[stored.itemId]
                val block = if (item != null) {
                    Block(item, stored.startUnix, stored.endUnix, stored.isBumper, stored.mediaOffsetSeconds, stored.isMidBreak,
                        stored.isShort, stored.promo, stored.commercials)
                } else {
                    val standIn = saved.blocks.drop(index + 1).firstOrNull { !it.isBumper && it.itemId in items }
                        ?: present.lastOrNull { it.startUnix < stored.startUnix } ?: present.first()
                    Block(items.getValue(standIn.itemId), stored.startUnix, stored.endUnix, isBumper = true,
                        promo = stored.promo, commercials = stored.commercials)
                }
                val previous = result.lastOrNull()
                if (previous != null && previous.isBumper && !previous.isMidBreak && block.isBumper && !block.isMidBreak) {
                    result[result.lastIndex] = previous.copy(endUnix = block.endUnix)
                } else result.add(block)
            }
            return result
        }

        /** Same host and scheme as the Jellyfin server, port 8787. */
        fun defaultUrl(jellyfinServerUrl: String): String = runCatching {
            val uri = java.net.URI(jellyfinServerUrl.trim())
            val scheme = uri.scheme ?: "http"
            val host = uri.host ?: return ""
            val formattedHost = if (host.contains(":") && !host.startsWith("[")) "[$host]" else host
            "$scheme://$formattedHost:$DEFAULT_PORT"
        }.getOrDefault("")

        /** Same Jellyfin server and user produce the same station; addresses are never published as IDs. */
        fun stationId(serverId: String, userId: String): String = MessageDigest.getInstance("SHA-256")
            .digest("$serverId|$userId".toByteArray()).joinToString("") { "%02x".format(it) }
    }
}
