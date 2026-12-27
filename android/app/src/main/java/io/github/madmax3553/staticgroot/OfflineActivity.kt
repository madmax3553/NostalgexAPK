package io.github.madmax3553.staticgroot

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import io.github.madmax3553.staticgroot.jellyfin.ConnectionRoute
import io.github.madmax3553.staticgroot.jellyfin.HttpUrlJellyfinHttp
import io.github.madmax3553.staticgroot.jellyfin.JellyfinClient
import io.github.madmax3553.staticgroot.jellyfin.JellyfinDiscovery
import io.github.madmax3553.staticgroot.jellyfin.JellyfinException
import io.github.madmax3553.staticgroot.schedule.CompanionSettings
import io.github.madmax3553.staticgroot.schedule.SharedStation
import io.github.madmax3553.staticgroot.schedule.StationClock
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The Offline Screen: what a TV shows when it cannot reach the Schedule Service. A looping test
 * card with the time and the status drawn into it, and a recheck that backs off from 30 seconds
 * to 30 minutes. The moment the service answers, the app launches again. Nothing is scheduled
 * here: with the service on, a TV never builds its own days (docs/adr/0001).
 *
 * The clip (scripts/make-offline-clip.sh) leaves three blanks in the same place on both of its
 * cards: a clock window in the ident disc, a caption plate under it, and a clear strip along
 * the bottom. [CardOverlay] fills the first two and the buttons sit in the third, so the
 * positions here and in that script must match.
 */
class OfflineActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private val displaySettings by lazy { DisplaySettings(this) }
    private val timeFormat = SimpleDateFormat("h:mm a", Locale.getDefault())
    private lateinit var player: ExoPlayer
    private lateinit var card: CardOverlay
    private lateinit var countdown: TextView
    private lateinit var switchRoute: TextView
    private var attempt = 0
    private var nextCheckAt = 0L
    private var checking = false
    private var building = false
    /** Opened from Settings to look at the screen. The service is fine; Back returns to the guide. */
    private var testing = false
    private var shown = false

    private val tick = object : Runnable {
        override fun run() {
            if (!shown) return
            render()
            if (!checking && SystemClock.elapsedRealtime() >= nextCheckAt) check()
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        building = intent.getBooleanExtra(EXTRA_BUILDING, false)
        testing = intent.getBooleanExtra(EXTRA_TEST, false)
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        player = ExoPlayer.Builder(this).build().apply {
            setMediaItem(MediaItem.fromUri(Uri.parse("android.resource://$packageName/${R.raw.offline_clip}")))
            repeatMode = Player.REPEAT_MODE_ONE
            prepare()
        }
        root.addView(PlayerView(this).apply { useController = false; isFocusable = false; player = this@OfflineActivity.player },
            FrameLayout.LayoutParams(-1, -1))
        card = CardOverlay(this)
        root.addView(card, FrameLayout.LayoutParams(-1, -1))

        countdown = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.LTGRAY)
            typeface = resources.getFont(R.font.dmmono_regular)
        }
        val retry = pillButton(this, "RETRY NOW") { attempt = 0; check(manual = true) }
        switchRoute = pillButton(this, "SWITCH TO LAN") {
            val alt = displaySettings.connectionRoute.alternate() ?: return@pillButton
            displaySettings.connectionRoute = alt
            attempt = 0
            check(manual = true)
        }.apply { visibility = View.GONE }
        val service = pillButton(this, "SCHEDULE SERVICE") {
            ScheduleServiceDialog.show(this, SessionStore(this).lastServerUrl())
        }
        val strip = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            addView(countdown, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(28) })
            addView(retry, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(12) })
            addView(switchRoute, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(12) })
            addView(service)
        }
        root.addView(strip, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        // The strip is the clip's clear band, the bottom ninth of the picture.
        root.addOnLayoutChangeListener { _, _, top, _, bottom, _, _, _, _ ->
            val band = (bottom - top) / 9
            if (strip.layoutParams.height != band) {
                strip.layoutParams = FrameLayout.LayoutParams(-1, band, Gravity.BOTTOM)
            }
        }
        setContentView(root)
        retry.requestFocus()
        scheduleNext()
    }

    override fun onStart() {
        super.onStart()
        shown = true
        player.play()
        handler.post(tick)
    }

    override fun onStop() {
        shown = false
        handler.removeCallbacks(tick)
        player.pause()
        super.onStop()
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        player.release()
        super.onDestroy()
    }

    private fun scheduleNext() {
        val delay = BACKOFF_SECONDS[attempt.coerceAtMost(BACKOFF_SECONDS.lastIndex)]
        nextCheckAt = SystemClock.elapsedRealtime() + delay * 1000L
        attempt++
    }

    private fun render() {
        timeFormat.timeZone = displaySettings.displayTimeZone(AppSession.stationZone)
        card.time = timeFormat.format(Date(StationClock.nowMs())).uppercase(Locale.getDefault())
        val route = displaySettings.connectionRoute
        when {
            building -> {
                card.caption = "BUILDING THIS WEEK'S SCHEDULE"
                switchRoute.visibility = View.GONE
            }
            route == ConnectionRoute.TAILSCALE -> {
                card.caption = "TAILSCALE UNAVAILABLE - SWITCH TO LAN?"
                switchRoute.text = "SWITCH TO LAN"
                switchRoute.visibility = View.VISIBLE
            }
            route == ConnectionRoute.LAN -> {
                card.caption = "LAN UNAVAILABLE - SWITCH TO TAILSCALE?"
                switchRoute.text = "SWITCH TO TAILSCALE"
                switchRoute.visibility = View.VISIBLE
            }
            else -> {
                card.caption = "SCHEDULE SERVICE NOT REACHABLE"
                switchRoute.visibility = View.GONE
            }
        }
        card.invalidate()
        val left = ((nextCheckAt - SystemClock.elapsedRealtime()) / 1000).coerceAtLeast(0)
        val next = if (checking) "CHECKING…" else "NEXT CHECK ${left / 60}:${"%02d".format(left % 60)}"
        countdown.text = if (testing) "TEST, BACK RETURNS TO THE GUIDE   $next" else next
    }

    /**
     * Asks the service for its clock and channel list. An answer to both means a launch will work.
     * In a test the timed checks are made to fail, so the backoff can be watched; Retry checks for real.
     */
    private fun check(manual: Boolean = false) {
        if (checking) return
        checking = true
        render()
        Thread {
            val state = if (testing && !manual) State.DOWN else probe()
            handler.post {
                checking = false
                if (isDestroyed) return@post
                when (state) {
                    State.UP -> { if (!testing) startActivity(Intent(this, MainActivity::class.java)); finish() }
                    State.BUILDING -> { building = true; scheduleNext(); render() }
                    State.DOWN -> { building = false; scheduleNext(); render() }
                }
            }
        }.apply { isDaemon = true; name = "offline-check" }.start()
    }

    private enum class State { UP, BUILDING, DOWN }

    private fun probe(): State {
        val settings = CompanionSettings(this)
        if (!settings.enabled) return State.UP // switched to Standalone Mode from this screen
        val saved = SessionStore(this).load() ?: return State.UP // signed out: the launch screen handles it
        return try {
            val route = displaySettings.connectionRoute
            val discovered = JellyfinDiscovery.discover(saved.serverUrl, BuildConfig.DEFAULT_JELLYFIN_URLS, route)?.url
            val url = discovered ?: if (route == ConnectionRoute.AUTO) saved.serverUrl else return State.DOWN
            val client = JellyfinClient(url, HttpUrlJellyfinHttp(4_000, 4_000), "offline-check", saved.accessToken, saved.userId)
            val shared = SharedStation(settings.resolveUrl(client.serverUrl), client.stationIdentity())
            AppSession.useStationTime(shared.syncClock(NorthAmericaTimeZone.zoneIds))
            shared.currentSetup()
            State.UP
        } catch (e: JellyfinException) {
            if (e.status == 503) State.BUILDING else State.DOWN
        } catch (e: Exception) {
            Log.w("StaticGroot", "OFFLINE check failed (${e.javaClass.simpleName})")
            State.DOWN
        }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    /** Draws the time and the status into the clip's blank plates, in the clip's own 1280x720 units. */
    private class CardOverlay(context: Context) : View(context) {
        var time = ""
        var caption = ""
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = resources.getFont(R.font.vt323_regular)
            textAlign = Paint.Align.CENTER
        }

        override fun onDraw(canvas: Canvas) {
            // The player fits the clip inside the screen, so find the same rectangle.
            val scale = minOf(width / CLIP_WIDTH, height / CLIP_HEIGHT)
            val left = (width - CLIP_WIDTH * scale) / 2
            val top = (height - CLIP_HEIGHT * scale) / 2
            fun line(text: String, centreY: Float, room: Float, size: Float, colour: Int) {
                paint.textSize = size * scale
                val wide = paint.measureText(text)
                if (wide > room * scale) paint.textSize *= room * scale / wide
                paint.color = colour
                val metrics = paint.fontMetrics
                canvas.drawText(text, left + CENTRE_X * scale,
                    top + centreY * scale - (metrics.ascent + metrics.descent) / 2, paint)
            }
            line(time, CLOCK_Y, 276f, 78f, GrootBrand.CYAN)
            line(caption, CAPTION_Y, 446f, 34f, Color.WHITE)
        }
    }

    companion object {
        const val EXTRA_BUILDING = "building"
        const val EXTRA_TEST = "test"
        /** 30 s, doubling to 30 min, then every 30 min. */
        private val BACKOFF_SECONDS = intArrayOf(30, 60, 120, 240, 480, 960, 1800)
        private const val CLIP_WIDTH = 1280f
        private const val CLIP_HEIGHT = 720f
        private const val CENTRE_X = 640f
        /** Centre of the clock window in the ident disc. */
        private const val CLOCK_Y = 335f
        /** Centre of the caption plate. */
        private const val CAPTION_Y = 566f
    }
}
