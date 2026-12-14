package io.github.madmax3553.staticgroot

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import io.github.madmax3553.staticgroot.channels.ChannelRuntime
import io.github.madmax3553.staticgroot.channels.displayTitle
import io.github.madmax3553.staticgroot.schedule.ScheduleEntry
import java.util.concurrent.Executors

/** One player for the tuner and fullscreen. All player access stays on the main thread. */
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
class TunerPlayback(context: Context, private val statusSink: (String, Boolean) -> Unit,
    private val changed: () -> Unit) {
    /** [busy] is true while something is still being attempted, so the guide can show a spinner. */
    private fun status(text: String, busy: Boolean = false) = statusSink(text, busy)
    private val appContext = context.applicationContext
    private val http = DefaultHttpDataSource.Factory()
        .setConnectTimeoutMs(10000).setReadTimeoutMs(15000)
        .setDefaultRequestProperties(AppSession.client?.playbackHeaders().orEmpty())
    val player = ExoPlayer.Builder(context, object : androidx.media3.exoplayer.DefaultRenderersFactory(context) {
        override fun buildVideoRenderers(context: Context, extensionRendererMode: Int,
            mediaCodecSelector: androidx.media3.exoplayer.mediacodec.MediaCodecSelector, enableDecoderFallback: Boolean,
            eventHandler: Handler, eventListener: androidx.media3.exoplayer.video.VideoRendererEventListener,
            allowedVideoJoiningTimeMs: Long, out: java.util.ArrayList<androidx.media3.exoplayer.Renderer>) {
            super.buildVideoRenderers(context, extensionRendererMode, VideoDecoderSelector, enableDecoderFallback,
                eventHandler, eventListener, allowedVideoJoiningTimeMs, out)
        }
    })
        .setMediaSourceFactory(DefaultMediaSourceFactory(context).setDataSourceFactory(http)).build()
    private val handler = Handler(Looper.getMainLooper())
    private val network = Executors.newSingleThreadExecutor()
    private val cleanup = Executors.newSingleThreadExecutor()
    private var generation = 0
    private var active = false
    private var released = false
    private var sessionId: String? = null
    var channel: ChannelRuntime? = null
        private set
    var previousChannel: ChannelRuntime? = null
        private set
    var entry: ScheduleEntry? = null
        private set
    private var pending = false
    private var firstFrame = false
    private var startedAt = 0L
    private var bumperDeadline = 0L
    private val ads = java.util.ArrayDeque<io.github.madmax3553.staticgroot.jellyfin.CommercialClip>()
    var commercialPlaying = false
        private set
    private var commercialDeadline = 0L
    private var learningResolution: io.github.madmax3553.staticgroot.jellyfin.PlaybackResolution? = null
    private var sampleStart = 0L
    private var samplePosition = 0L
    private var startupMs = 0L
    private var observationSent = false
    var paused = false
        private set
    var catchUpMode = false
        private set
    private var pausedAt = 0L
    /** Which file of a disc-stacked movie is loaded, and where it begins in the whole movie. */
    /** Items whose transcode did not start, retried as direct play. Per process, so a restart tries the transcode again. */
    private val directItems = HashSet<String>()
    /** When the current buffering stretch began, 0 when not buffering. A stall is measured from here once frames have played. */
    private var bufferingSince = 0L
    private var partIndex = 0
    private var partStartSeconds = 0L
    /** What the current load asked for, and how far it got, for the failure report. */
    private var loadItemId: String? = null
    private var loadSourceId: String? = null
    private var loadOffsetSeconds = 0L
    private var loadsCompleted = 0
    private var loadedBytes = 0L

    fun setCaptions(enabled: Boolean) {
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(androidx.media3.common.C.TRACK_TYPE_TEXT, !enabled)
            .setPreferredTextLanguage(java.util.Locale.getDefault().language)
            .setSelectUndeterminedTextLanguage(enabled)
            .build()
    }

    fun togglePause() {
        val now = android.os.SystemClock.elapsedRealtime()
        paused = !paused
        if (paused) pausedAt = now else {
            val duration = now - pausedAt
            if (entry?.block?.isBumper == true) {
                bumperDeadline += duration
                commercialDeadline += duration
            }
        }
        player.playWhenReady = !paused
        if (!paused) {
            sampleStart = android.os.SystemClock.elapsedRealtime()
            samplePosition = player.currentPosition
        }
        changed()
    }

    fun returnToLive() {
        catchUpMode = false
        channel?.let { tune(it, force = true) }
    }

    /** Skips a scheduled Short filler block and starts the next full program from 0:00. */
    fun skipShort() {
        val target = channel ?: return
        val current = entry ?: return
        if (!current.block.isShort) return
        val schedule = AppSession.scheduleFor(target, current.endUnix)
        val next = schedule?.entries?.firstOrNull { !it.block.isBumper && !it.block.isShort && it.startUnix >= current.endUnix }
        if (next != null) playCatchUp(target, next.item) else advance()
    }

    /** Catch-Up / Binge Mode: plays [item] from 0:00 outside linear time and auto-advances episodes. */
    fun playCatchUp(target: ChannelRuntime, item: io.github.madmax3553.staticgroot.channels.MediaItem) {
        if (!active || released) return
        val now = io.github.madmax3553.staticgroot.schedule.StationClock.nowUnix()
        generation++
        paused = false
        catchUpMode = true
        val token = generation
        ads.clear()
        commercialPlaying = false
        player.stop()
        endSession()
        if (channel?.id != target.id) previousChannel = channel
        channel = target
        val dur = (item.duration.coerceAtLeast(1) * 60L)
        val block = io.github.madmax3553.staticgroot.schedule.Block(item, now, now + dur)
        entry = ScheduleEntry(block, isNowPlaying = true)
        changed()
        resolve(entry!!, 0L, token)
    }

    /** Moves within the loaded program. Ignored for commercials and bumpers, which are not seekable. */
    fun seekBy(deltaMs: Long) {
        if (commercialPlaying || entry?.block?.isBumper == true || !firstFrame) return
        val duration = player.duration.takeIf { it > 0 } ?: return
        val target = (player.currentPosition + deltaMs).coerceIn(0, duration)
        sampleStart = android.os.SystemClock.elapsedRealtime()
        samplePosition = target
        player.seekTo(target)
        changed()
    }
    val bumperRemainingSeconds: Long
        get() = ((bumperDeadline - (if (paused) pausedAt else android.os.SystemClock.elapsedRealtime()) + 999) / 1000).coerceAtLeast(0)

    fun comingNext(): List<String> {
        val current = entry ?: return emptyList()
        val target = channel ?: return emptyList()
        return AppSession.scheduleFor(target, current.startUnix)?.entries.orEmpty()
            .filter { !it.block.isBumper && it.startUnix >= current.endUnix }.take(3)
            .map { it.item.displayTitle + (it.item.seTag?.let { tag -> "  $tag" } ?: "") }
    }

    init {
        player.addAnalyticsListener(object : AnalyticsListener {
            override fun onLoadStarted(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo,
                mediaLoadData: MediaLoadData) {
                Log.i("StaticGroot", "VIDEO load ${loadEventInfo.uri.lastPathSegment}")
            }
            override fun onLoadCompleted(eventTime: AnalyticsListener.EventTime, loadEventInfo: LoadEventInfo,
                mediaLoadData: MediaLoadData) {
                Log.i("StaticGroot", "VIDEO loaded bytes=${loadEventInfo.bytesLoaded} ms=${loadEventInfo.loadDurationMs}")
                loadsCompleted++
                loadedBytes += loadEventInfo.bytesLoaded
            }
        })
        player.addListener(object : Player.Listener {
            override fun onRenderedFirstFrame() {
                if (!firstFrame) {
                    startupMs = System.currentTimeMillis() - startedAt
                    sampleStart = android.os.SystemClock.elapsedRealtime()
                    samplePosition = player.currentPosition
                }
                firstFrame = true
                if (commercialPlaying) {
                    val duration = currentAdDuration
                    commercialDeadline = minOf(bumperDeadline - 10000,
                        android.os.SystemClock.elapsedRealtime() + duration * 1000)
                }
                status("")
                Log.i("StaticGroot", "VIDEO first frame after ${System.currentTimeMillis() - startedAt}ms")
            }
            override fun onPlaybackStateChanged(state: Int) {
                Log.i("StaticGroot", "VIDEO state=$state positionMs=${player.currentPosition}")
                bufferingSince = if (state == Player.STATE_BUFFERING) System.currentTimeMillis() else 0L
                if (state == Player.STATE_BUFFERING) status("BUFFERING…", busy = true)
                if (state == Player.STATE_READY && firstFrame) status("")
                if (state == Player.STATE_ENDED) {
                    if (commercialPlaying) nextCommercial() else if (!playNextPart()) advance()
                }
            }
            override fun onPlayerError(error: PlaybackException) {
                // Do not log nested exception text: data-source errors can contain token-bearing URLs.
                Log.w("StaticGroot", "VIDEO error=${error.errorCodeName}")
                reportFailure("player_error", error.errorCodeName, error.cause)
                reportObservation("failure")
                if (commercialPlaying) { generation++; commercialPlaying = false; ads.clear(); player.stop(); endSession(); status(""); changed(); return }
                status("PLAYBACK FAILED: ${error.errorCodeName}\nPress OK to retry")
            }
        })
    }

    fun resume() {
        active = true
        channel?.let { tune(it, force = true) }
        handler.removeCallbacks(tick)
        handler.postDelayed(tick, 1000)
    }

    fun suspend() {
        active = false
        generation++
        pending = false
        handler.removeCallbacksAndMessages(null)
        player.stop()
        endSession()
    }

    fun release() {
        suspend()
        released = true
        player.release()
        network.shutdown()
        cleanup.shutdown()
    }

    fun tune(target: ChannelRuntime, force: Boolean = false) {
        if (!active || released) return
        val now = io.github.madmax3553.staticgroot.schedule.StationClock.nowUnix()
        val schedule = AppSession.scheduleFor(target, now)
        val program = schedule?.nowPlaying
        if (!force && !catchUpMode && channel?.id == target.id && entry?.block == program?.block &&
            (pending || player.playbackState != Player.STATE_IDLE)) return
        generation++
        paused = false
        catchUpMode = false
        val token = generation
        ads.clear()
        commercialPlaying = false
        player.stop()
        endSession()
        if (channel?.id != target.id) previousChannel = channel
        channel = target
        AppSession.lastChannelId = target.id
        DisplaySettings(appContext).lastChannelId = target.id
        AppSession.sharedStation?.let { shared -> cleanup.execute { runCatching { shared.select(target.id) } } }
        entry = program
        changed()
        if (program == null) {
            status("OFF AIR\nNo programs available on this channel")
            return
        }
        resolve(program, schedule.elapsedSeconds, token)
    }

    private fun resolve(program: ScheduleEntry, elapsed: Long, token: Int) {
        if (program.block.isBumper) {
            pending = false
            player.stop()
            bumperDeadline = android.os.SystemClock.elapsedRealtime() +
                (program.endUnix - program.startUnix - elapsed).coerceAtLeast(0) * 1000
            ads.clear()
            val assigned = program.block.commercials
            if (assigned.isNotEmpty()) {
                assigned.forEach { clip ->
                    ads.add(io.github.madmax3553.staticgroot.jellyfin.CommercialClip(
                        clip.itemId, "", clip.durationSeconds.toLong()))
                }
            } else {
                ads.addAll(io.github.madmax3553.staticgroot.jellyfin.CommercialClips.fit(
                    AppSession.commercials.shuffled(), bumperRemainingSeconds))
            }
            status("")
            changed()
            handler.removeCallbacks(bumperTick)
            handler.post(bumperTick)
            nextCommercial()
            return
        }
        handler.removeCallbacks(bumperTick)
        // A disc-stacked movie is one program over several files: find the file holding this
        // offset. Everything else resolves to part zero at the same offset it always did.
        val item = program.item
        val at = io.github.madmax3553.staticgroot.channels.MultiPartStack.locate(
            item.parts, program.block.mediaOffsetSeconds + elapsed)
        val sourceId = if (item.parts.size > 1) item.parts[at.partIndex].sourceId else item.mediaSourceId
        loadStream(item.id, at.seekSeconds, token, sourceId, at.partIndex, at.partStartSeconds)
    }

    /**
     * A natural end of one disc of a stacked movie opens the next disc from its start instead of
     * advancing the schedule, as tvOS handlePartEnded does. False when there is no next disc.
     */
    private fun playNextPart(): Boolean {
        val current = entry ?: return false
        if (current.block.isBumper) return false
        val parts = current.item.parts
        val next = partIndex + 1
        if (next >= parts.size) return false
        Log.i("StaticGroot", "MULTI-PART starting part ${next + 1} of ${parts.size}")
        generation++
        player.stop()
        endSession()
        loadStream(current.item.id, 0, generation, parts[next].sourceId, next,
            io.github.madmax3553.staticgroot.channels.MultiPartStack.startOf(parts, next))
        return true
    }

    private fun loadStream(itemId: String, elapsed: Long, token: Int, mediaSourceId: String? = null,
        part: Int = 0, partStart: Long = 0) {
        val client = AppSession.client ?: return
        pending = true
        partIndex = part
        partStartSeconds = partStart
        firstFrame = false
        bufferingSince = 0
        learningResolution = null
        sampleStart = 0
        observationSent = false
        startupMs = 0
        startedAt = System.currentTimeMillis()
        loadItemId = itemId
        loadSourceId = mediaSourceId
        loadOffsetSeconds = elapsed
        loadsCompleted = 0
        loadedBytes = 0
        status("TUNING…", busy = true)
        network.execute {
            try {
                val resolution = client.resolvePlayback(itemId, mediaSourceId, forceDirect = itemId in directItems)
                handler.post {
                    if (token != generation || !active || released) {
                        if (!cleanup.isShutdown) cleanup.execute { runCatching { client.stopPlayback(resolution?.playSessionId) } }
                        return@post
                    }
                    pending = false
                    if (resolution == null) {
                        reportFailure("no_stream", null, null)
                        if (commercialPlaying) { commercialPlaying = false; ads.clear(); status(""); changed(); return@post }
                        status("OFF AIR\nJellyfin offered no playable stream. Press OK to retry")
                        return@post
                    }
                    sessionId = resolution.playSessionId
                    learningResolution = resolution
                    Log.i("StaticGroot", "VIDEO resolved direct=${resolution.isDirectPlay} offsetSeconds=$elapsed")
                    // Jellyfin's HLS playlist starts at zero. Match the measured Swift path:
                    // never send StartTimeTicks; seek client-side for both direct and HLS streams.
                    player.setMediaItem(MediaItem.fromUri(resolution.url),
                        elapsed * 1000)
                    player.prepare()
                    player.playWhenReady = !paused
                }
            } catch (e: Exception) {
                handler.post {
                    if (token == generation && active && !released) {
                        pending = false
                        reportFailure("tune_failed",
                            (e as? io.github.madmax3553.staticgroot.jellyfin.JellyfinException)?.status?.let { "HTTP $it" }, e)
                        if (commercialPlaying) { commercialPlaying = false; ads.clear(); status(""); changed(); return@post }
                        status("COULD NOT TUNE\n${e.message ?: "Request failed"}\nPress OK to retry")
                    }
                }
            }
        }
    }

    /** Natural end joins the next program from its beginning, or next episode in Catch-Up / Binge Mode. */
    private fun advance() {
        val target = channel ?: return
        val current = entry ?: return
        if (catchUpMode) {
            val nextEp = AppSession.nextEpisodeInSeries(current.item)
            if (nextEp != null) {
                playCatchUp(target, nextEp)
            } else {
                returnToLive()
            }
            return
        }
        val schedule = AppSession.scheduleFor(target, current.endUnix)
        val next = schedule?.entries?.firstOrNull { it.startUnix >= current.endUnix }
        if (next == null) { tune(target, true); return }
        generation++
        player.stop()
        commercialPlaying = false
        ads.clear()
        endSession()
        entry = next
        changed()
        val elapsed = io.github.madmax3553.staticgroot.schedule.ProgramBoundary.elapsedInBreak(
            next.block, io.github.madmax3553.staticgroot.schedule.StationClock.nowUnix())
        resolve(entry!!, elapsed, generation)
    }

    private fun endSession() {
        val old = sessionId ?: return
        sessionId = null
        val client = AppSession.client ?: return
        cleanup.execute { runCatching { client.stopPlayback(old) } }
    }

    private val bumperTick = object : Runnable {
        override fun run() {
            if (!active || released || entry?.block?.isBumper != true) return
            if (paused) { handler.postDelayed(this, 250); return }
            if (bumperRemainingSeconds == 0L) { generation++; advance(); return }
            if (commercialPlaying && android.os.SystemClock.elapsedRealtime() >= commercialDeadline) nextCommercial()
            changed()
            handler.postDelayed(this, 250)
        }
    }

    private val tick = object : Runnable {
        override fun run() {
            if (!active || released) return
            if (paused) { handler.postDelayed(this, 1000); return }
            if (!pending && player.playbackState == Player.STATE_BUFFERING &&
                StallWatch.stalled(firstFrame, System.currentTimeMillis() - startedAt,
                    if (bufferingSince > 0) System.currentTimeMillis() - bufferingSince else 0)) {
                reportFailure(if (firstFrame) "stall_rebuffer" else "stall_start", null, null)
                reportObservation("failure")
                player.stop()
                endSession()
                val stalled = entry
                if (stalled != null && !stalled.block.isBumper && !commercialPlaying &&
                    learningResolution?.isDirectPlay == false && directItems.add(stalled.item.id)) {
                    // A transcode that cannot start is a server capacity problem (measured: a 4K
                    // remux at 0.45x real time). Try the file itself once before giving up.
                    Log.i("StaticGroot", "VIDEO transcode did not start, retrying as direct play")
                    val now = io.github.madmax3553.staticgroot.schedule.StationClock.nowUnix()
                    generation++
                    resolve(stalled, (now - stalled.startUnix).coerceAtLeast(0), generation)
                    handler.postDelayed(this, 1000)
                    return
                }
                status("STREAM DID NOT START\nJellyfin media segments stalled. Press OK to retry")
            }
            val current = entry
            if (firstFrame && sampleStart > 0 && !observationSent) {
                if (!player.playWhenReady) {
                    // A user pause is not a server/decoder performance failure.
                    sampleStart = android.os.SystemClock.elapsedRealtime()
                    samplePosition = player.currentPosition
                } else {
                    val wall = android.os.SystemClock.elapsedRealtime() - sampleStart
                    val played = (player.currentPosition - samplePosition).coerceAtLeast(0)
                    if (io.github.madmax3553.staticgroot.jellyfin.PlaybackLearning.sustained(played, wall))
                        reportObservation("success")
                }
            }
            if (!catchUpMode && !commercialPlaying && current != null && !current.block.isBumper && player.isPlaying) {
                val target = channel
                val next = target?.let { AppSession.scheduleFor(it, current.endUnix) }
                    ?.entries?.firstOrNull { it.startUnix >= current.endUnix }
                if (io.github.madmax3553.staticgroot.schedule.ProgramBoundary.shouldInterrupt(
                        current.block, next?.block, partStartSeconds + player.currentPosition / 1000)) advance()
            }
            if (player.isPlaying) Log.d("StaticGroot", "VIDEO playing positionMs=${player.currentPosition} frame=$firstFrame")
            changed()
            handler.postDelayed(this, 1000)
        }
    }

    private fun nextCommercial() {
        generation++
        player.stop()
        endSession()
        pending = false
        commercialPlaying = false
        val next = ads.pollFirst()
        if (next == null || next.durationSeconds + 10 > bumperRemainingSeconds) {
            ads.clear()
            status("")
            changed()
            return
        }
        commercialPlaying = true
        currentAdDuration = next.durationSeconds
        commercialDeadline = android.os.SystemClock.elapsedRealtime() + next.durationSeconds * 1000
        changed()
        loadStream(next.id, 0, generation)
    }
    private var currentAdDuration = 0L

    /** Sends what is known about a failed stream to the shared service. Call before the player is stopped. */
    private fun reportFailure(kind: String, errorCode: String?, cause: Throwable?) {
        val shared = AppSession.sharedStation ?: return
        val now = System.currentTimeMillis()
        val resolution = learningResolution
        val causes = generateSequence(cause) { it.cause }.take(6).map {
            val code = (it as? androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException)?.responseCode
            it.javaClass.simpleName.ifEmpty { "Throwable" } + (code?.let { c -> "($c)" } ?: "")
        }.toList()
        val failure = io.github.madmax3553.staticgroot.jellyfin.PlaybackFailure(
            kind = kind, appVersion = BuildConfig.VERSION_NAME, device = android.os.Build.MODEL.orEmpty().take(64).ifEmpty { "unknown" },
            route = io.github.madmax3553.staticgroot.jellyfin.NetworkRoute.of(AppSession.client?.serverUrl),
            channelId = channel?.id, itemId = loadItemId, mediaSourceId = loadSourceId,
            commercial = commercialPlaying, direct = resolution?.isDirectPlay,
            maxBitrate = resolution?.settings?.maxBitrate, maxHeight = resolution?.settings?.maxHeight,
            offsetSeconds = loadOffsetSeconds.coerceAtLeast(0), errorCode = errorCode, causes = causes,
            sinceTuneMs = (now - startedAt).coerceAtLeast(0), firstFrame = firstFrame,
            bufferingMs = if (bufferingSince > 0) (now - bufferingSince).coerceAtLeast(0) else 0,
            positionMs = player.currentPosition.coerceAtLeast(0), loads = loadsCompleted, loadedBytes = loadedBytes)
        if (!cleanup.isShutdown) cleanup.execute {
            runCatching { shared.reportFailure(failure) }
                .onSuccess { Log.i("StaticGroot", "PLAYBACK failure recorded kind=$kind") }
                .onFailure { Log.w("StaticGroot", "PLAYBACK failure not recorded") }
        }
    }

    private fun reportObservation(outcome: String) {
        val resolution = learningResolution ?: return
        val source = resolution.sourceFingerprint ?: return
        val device = resolution.deviceProfile ?: return
        val itemId = resolution.itemId ?: return
        val shared = AppSession.sharedStation ?: return
        // Report a failure even after a successful initial sample: the server must invalidate
        // a preferred setting that later stalls. Avoid recording the same verdict repeatedly.
        if (observationSent && outcome == "success") return
        observationSent = true
        val wall = if (sampleStart > 0) android.os.SystemClock.elapsedRealtime() - sampleStart else 0
        val played = if (sampleStart > 0) (player.currentPosition - samplePosition).coerceAtLeast(0) else 0
        val sample = io.github.madmax3553.staticgroot.jellyfin.PlaybackObservation(itemId, source, device,
            outcome, resolution.settings, startupMs, played, wall)
        if (outcome == "failure") AppSession.client?.invalidateLearnedPlayback(itemId, source, device)
        if (!cleanup.isShutdown) cleanup.execute {
            runCatching { shared.reportPlayback(sample) }
                .onSuccess { Log.i("StaticGroot", "PLAYBACK profile recorded outcome=$outcome") }
                .onFailure { Log.w("StaticGroot", "PLAYBACK profile not recorded") }
        }
    }
}
