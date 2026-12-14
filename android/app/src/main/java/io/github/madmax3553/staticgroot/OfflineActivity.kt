package io.github.madmax3553.staticgroot

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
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
 * card, the time, and a recheck that backs off from 30 seconds to 30 minutes. The moment the
 * service answers, the app launches again. Nothing is scheduled here: with the service on, a TV
 * never builds its own days (docs/adr/0001).
 */
class OfflineActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var player: ExoPlayer
    private lateinit var clock: TextView
    private lateinit var message: TextView
    private lateinit var countdown: TextView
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

        val accent = resources.getFont(R.font.vt323_regular)
        val mono = resources.getFont(R.font.dmmono_regular)
        fun text(size: Float, colour: Int, face: android.graphics.Typeface) = TextView(this).apply {
            textSize = size; setTextColor(colour); typeface = face; gravity = Gravity.CENTER_HORIZONTAL
        }
        clock = text(64f, GrootBrand.CYAN, accent)
        message = text(24f, Color.WHITE, accent)
        countdown = text(15f, Color.LTGRAY, mono)
        val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        val retry = Button(this).apply {
            text = "Retry now"
            setOnClickListener { attempt = 0; check(manual = true) }
        }
        buttons.addView(retry)
        buttons.addView(Button(this).apply {
            text = "Schedule Service settings"
            setOnClickListener { ScheduleServiceDialog.show(this@OfflineActivity, SessionStore(this@OfflineActivity).lastServerUrl()) }
        })
        val panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(32), dp(14), dp(32), dp(14))
            background = GradientDrawable().apply { setColor(0xD916181A.toInt()); cornerRadius = dp(10).toFloat() }
            addView(clock); addView(message); addView(countdown)
            addView(buttons, LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(8) })
        }
        root.addView(panel, FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = dp(40)
        })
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
        val format = SimpleDateFormat("h:mm a", Locale.getDefault()).apply {
            timeZone = DisplaySettings(this@OfflineActivity).displayTimeZone(AppSession.stationZone)
        }
        clock.text = format.format(Date(StationClock.nowMs()))
        message.text = if (building) "Building this week's schedule" else "Schedule Service not reachable"
        val left = ((nextCheckAt - SystemClock.elapsedRealtime()) / 1000).coerceAtLeast(0)
        val next = if (checking) "Checking…" else "Next check in ${left / 60}:${"%02d".format(left % 60)}"
        countdown.text = if (testing) "$next  •  TEST: Back returns to the guide" else next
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
            val url = JellyfinDiscovery.discover(saved.serverUrl, BuildConfig.DEFAULT_JELLYFIN_URLS)?.url ?: saved.serverUrl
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

    companion object {
        const val EXTRA_BUILDING = "building"
        const val EXTRA_TEST = "test"
        /** 30 s, doubling to 30 min, then every 30 min. */
        private val BACKOFF_SECONDS = intArrayOf(30, 60, 120, 240, 480, 960, 1800)
    }
}
