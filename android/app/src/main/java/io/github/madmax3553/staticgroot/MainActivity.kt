package io.github.madmax3553.staticgroot

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import io.github.madmax3553.staticgroot.channels.MediaItem
import io.github.madmax3553.staticgroot.channels.isMusicVideo
import io.github.madmax3553.staticgroot.enrichment.DeezerClient
import io.github.madmax3553.staticgroot.enrichment.MusicBrainzClient
import io.github.madmax3553.staticgroot.enrichment.MusicEnrichmentService
import io.github.madmax3553.staticgroot.enrichment.MusicEnrichmentStore
import io.github.madmax3553.staticgroot.jellyfin.AuthResult
import io.github.madmax3553.staticgroot.jellyfin.HttpUrlJellyfinHttp
import io.github.madmax3553.staticgroot.jellyfin.JellyfinClient
import io.github.madmax3553.staticgroot.jellyfin.JellyfinDiscovery
import io.github.madmax3553.staticgroot.jellyfin.JellyfinException
import io.github.madmax3553.staticgroot.library.LibraryMaintenance
import io.github.madmax3553.staticgroot.library.LibraryPipeline
import io.github.madmax3553.staticgroot.schedule.StationClock
import java.io.File
import java.time.ZoneId
import java.util.UUID

/*
 * Launch screen. With a saved session it loads the library and opens the guide, with no sign-in.
 * Without one, or when the server rejects the saved token, it shows sign-in (password or Quick
 * Connect). Plain views, not the final Leanback UI.
 */
class MainActivity : Activity() {

    private val http = HttpUrlJellyfinHttp()
    private lateinit var store: SessionStore
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    @Volatile private var quickConnectCancelled = false

    private val deviceId: String by lazy {
        val prefs = getSharedPreferences("staticgroot", MODE_PRIVATE)
        prefs.getString("device_id", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("device_id", it).apply()
        }
    }

    private var requestedChannelId: Int? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val requestedChannel = intent.getIntExtra("channel_id", -1)
        if (requestedChannel >= 0) {
            requestedChannelId = requestedChannel
            DisplaySettings(this).lastChannelId = requestedChannel
        }
        store = SessionStore(this)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(48), dp(48), dp(48), dp(48))
            gravity = Gravity.TOP
        }
        setContentView(root)
        status = TextView(this).apply { textSize = 18f }

        val saved = store.load()
        if (saved != null) resume(saved) else showSignIn(null)
    }

    override fun onDestroy() {
        quickConnectCancelled = true
        super.onDestroy()
    }

    // MARK: - Resume with the saved session

    private fun resume(saved: SessionStore.Saved) {
        root.removeAllViews()
        root.addView(title("StaticGroot"))
        status = TextView(this).apply { textSize = 18f; text = "Loading your library..." }
        root.addView(status)
        Thread {
            try {
                val route = DisplaySettings(this).connectionRoute
                val discovered = JellyfinDiscovery.discover(saved.serverUrl, BuildConfig.DEFAULT_JELLYFIN_URLS, route)?.url
                val activeUrl = discovered
                    ?: if (route == io.github.madmax3553.staticgroot.jellyfin.ConnectionRoute.AUTO) saved.serverUrl
                    else throw java.io.IOException("${route.label} unreachable")
                if (activeUrl != saved.serverUrl) {
                    Log.i(TAG, "DISCOVERY switched saved server URL to reachable address")
                    store.save(activeUrl, saved.accessToken, saved.userId)
                }
                val client = JellyfinClient(activeUrl, http, deviceId, saved.accessToken, saved.userId)
                loadLibrary(client)
            } catch (e: JellyfinException) {
                if (e.status == 401 || e.status == 403) {
                    store.clearSession()
                    runOnUiThread { showSignIn("Your session has ended. Please sign in again.") }
                } else serverDown(saved, e.message)
            } catch (e: Exception) {
                serverDown(saved, e.message)
            }
        }.start()
    }

    /**
     * Nothing answered. With the Schedule Service on, Jellyfin and the service are the same
     * outage, so the TV waits on the Offline Screen. In Standalone Mode it offers a retry.
     */
    private fun serverDown(saved: SessionStore.Saved, reason: String?) {
        if (io.github.madmax3553.staticgroot.schedule.CompanionSettings(this).enabled) openOffline(building = false)
        else runOnUiThread { showRetry(saved, reason) }
    }

    /** The server did not answer. Offer a retry, route switch if pinned, or sign-in, rather than a dead end. */
    private fun showRetry(saved: SessionStore.Saved, reason: String?) {
        val displaySettings = DisplaySettings(this)
        val route = displaySettings.connectionRoute
        val alt = route.alternate()
        root.removeAllViews()
        root.addView(title("StaticGroot"))
        root.addView(TextView(this).apply {
            textSize = 18f
            text = when (route) {
                io.github.madmax3553.staticgroot.jellyfin.ConnectionRoute.TAILSCALE ->
                    "Tailscale unavailable — switch to LAN?\n${reason.orEmpty()}"
                io.github.madmax3553.staticgroot.jellyfin.ConnectionRoute.LAN ->
                    "LAN unavailable — switch to Tailscale?\n${reason.orEmpty()}"
                io.github.madmax3553.staticgroot.jellyfin.ConnectionRoute.AUTO ->
                    "Could not reach your Jellyfin server at ${saved.serverUrl}.\n${reason.orEmpty()}"
            }
            setPadding(0, 0, 0, dp(16))
        })
        if (alt != null) {
            root.addView(Button(this).apply {
                text = if (alt == io.github.madmax3553.staticgroot.jellyfin.ConnectionRoute.LAN) "Switch to LAN" else "Switch to Tailscale"
                setOnClickListener {
                    displaySettings.connectionRoute = alt
                    resume(saved)
                }
            })
        }
        root.addView(Button(this).apply {
            text = "Retry"
            setOnClickListener { resume(saved) }
        })
        root.addView(Button(this).apply {
            text = "Sign in again"
            setOnClickListener { showSignIn(null) }
        })
        status = TextView(this).apply { textSize = 16f }
        root.addView(status)
    }

    // MARK: - Sign-in screen

    private fun showSignIn(message: String?) {
        root.removeAllViews()
        root.addView(title("Sign in to Jellyfin"))
        val initialServer = store.lastServerUrl().ifBlank {
            JellyfinDiscovery.firstConfiguredUrl(BuildConfig.DEFAULT_JELLYFIN_URLS)
        }
        val server = field("Server address, e.g. http://jellyfin.example:8096").apply {
            setText(initialServer)
        }
        val user = field("Username").apply {
            setText(BuildConfig.DEFAULT_JELLYFIN_USER)
        }
        val password = field("Password", secret = true)
        status = TextView(this).apply {
            textSize = 18f
            setPadding(0, dp(12), 0, 0)
            text = message ?: "Searching for your Jellyfin server…"
        }
        root.addView(server)
        root.addView(user)
        root.addView(password)
        root.addView(Button(this).apply {
            text = "Sign in with password"
            setOnClickListener {
                status.text = "Signing in..."
                val url = server.text.toString()
                val name = user.text.toString()
                val pass = password.text.toString()
                Thread { passwordSignIn(url, name, pass) }.start()
            }
        })
        root.addView(Button(this).apply {
            text = "Sign in with Quick Connect"
            setOnClickListener {
                status.text = "Starting Quick Connect..."
                val url = server.text.toString()
                Thread { quickConnect(url) }.start()
            }
        })
        root.addView(status)
        root.addView(TextView(this).apply {
            textSize = 14f
            setPadding(0, dp(24), 0, 0)
            text = getString(R.string.about_credit)
        })
        Thread {
            val found = JellyfinDiscovery.discover(initialServer, BuildConfig.DEFAULT_JELLYFIN_URLS, DisplaySettings(this).connectionRoute)
            if (found != null) {
                runOnUiThread {
                    if (!isDestroyed && !isFinishing) {
                        val current = server.text.toString().trim()
                        if (current.isEmpty() || current == initialServer) {
                            server.setText(found.url)
                        }
                        if (message == null) {
                            status.text = "Found ${found.name} at ${found.url}"
                        }
                    }
                }
            } else if (message == null) {
                runOnUiThread {
                    if (!isDestroyed && !isFinishing) status.text = ""
                }
            }
        }.start()
    }

    private fun passwordSignIn(url: String, name: String, pass: String) {
        try {
            val auth = JellyfinClient.authenticate(url, name, pass, http, deviceId)
            completeSignIn(url, auth)
        } catch (e: Exception) {
            fail(e)
        }
    }

    /** Shows the code, polls until the user approves it, then signs in. */
    private fun quickConnect(url: String) {
        try {
            quickConnectCancelled = false
            val start = JellyfinClient.quickConnectInitiate(url, http, deviceId)
            runOnUiThread {
                status.text = "Enter code ${start.code} in Jellyfin: Dashboard, then Quick Connect. Waiting..."
            }
            val deadline = System.currentTimeMillis() + QUICK_CONNECT_TIMEOUT_MS
            while (!quickConnectCancelled && System.currentTimeMillis() < deadline) {
                Thread.sleep(QUICK_CONNECT_POLL_MS)
                if (JellyfinClient.quickConnectCheck(url, http, deviceId, start.secret)) {
                    val auth = JellyfinClient.quickConnectAuthenticate(url, http, deviceId, start.secret)
                    completeSignIn(url, auth)
                    return
                }
            }
            if (!quickConnectCancelled) {
                runOnUiThread { status.text = "Quick Connect timed out. Try again." }
            }
        } catch (e: Exception) {
            fail(e)
        }
    }

    /** Saves the session (encrypted), then loads the library and opens the guide. */
    private fun completeSignIn(url: String, auth: AuthResult) {
        val client = JellyfinClient(url, http, deviceId, auth.accessToken, auth.userId)
        store.save(client.serverUrl, auth.accessToken, auth.userId)
        loadLibrary(client)
    }

    // MARK: - Library

    /**
     * Opens the guide. With the Schedule Service on, the channels and every day come from the
     * service and this TV builds nothing (docs/adr/0001). With it off, the TV runs in Standalone
     * Mode and builds its own schedule.
     */
    private fun loadLibrary(client: JellyfinClient) {
        val launchStartMs = System.currentTimeMillis()
        val companion = io.github.madmax3553.staticgroot.schedule.CompanionSettings(this)
        val serviceUrl = if (companion.enabled) companion.resolveUrl(client.serverUrl) else ""
        if (serviceUrl.isBlank()) launchStandalone(client) else launchFromService(client, serviceUrl)
        Log.i(TAG, "LAUNCH complete in ${System.currentTimeMillis() - launchStartMs}ms")
    }

    private fun launchFromService(client: JellyfinClient, serviceUrl: String) {
        val stationId = client.stationIdentity()
        val shared = io.github.madmax3553.staticgroot.schedule.SharedStation(serviceUrl, stationId)
        AppSession.sharedStation = shared
        AppSession.client = client
        say("Reading the schedule…")
        val setup = try {
            AppSession.useStationTime(shared.syncClock(NorthAmericaTimeZone.zoneIds))
            shared.currentSetup()
        } catch (e: JellyfinException) {
            // 503: the service is up but has not built its first week yet.
            Log.w(TAG, "SHARED schedule service not ready at $serviceUrl (${e.message})")
            openOffline(building = e.status == 503)
            return
        }
        val channels = LibraryMaintenance.runtimeChannels(setup)

        val snapshotStore = io.github.madmax3553.staticgroot.schedule.LaunchSnapshotStore(File(filesDir, "launch_snapshot.json"))
        val snapshot = snapshotStore.load(stationId)
        val items: List<MediaItem>
        val commercials: List<io.github.madmax3553.staticgroot.jellyfin.CommercialClip>
        var complete = true
        if (snapshot != null) {
            items = snapshot.items
            commercials = snapshot.commercials
        } else {
            val loaded = pipeline.loadAll(client) { say(it) }
            items = loaded.items
            commercials = loaded.commercials
            complete = loaded.complete
        }
        val lookup = items.associateBy { it.id }

        // Saved days are good only while the service has not rebuilt the schedule since.
        val saved = snapshot?.takeIf { it.library.setupVersion == setup.version }?.publishedDays.orEmpty()
        say("Loading the schedule…")
        val published = HashMap(saved)
        published.putAll(LibraryMaintenance.fetchMissing(shared, channels, saved.keys, LibraryMaintenance.dayKeys(days = 2), lookup))

        AppSession.init(File(filesDir, "day_history"), serviceOn = true)
        for ((key, blocks) in published) {
            AppSession.scheduler!!.installPublished(key.substringBefore('|').toInt(),
                io.github.madmax3553.staticgroot.schedule.SharedStation.resolve(
                    io.github.madmax3553.staticgroot.schedule.SharedDay(blocks), lookup))
        }
        AppSession.commercials = commercials
        AppSession.channels = channels
        AppSession.itemsById = lookup
        val displaySettings = DisplaySettings(this)
        val requested = requestedChannelId
        val selection = if (requested != null) {
            runCatching { shared.select(requested) }
            requested
        } else {
            runCatching { shared.selection() }.getOrNull() ?: displaySettings.lastChannelId
        }
        AppSession.lastChannelId = selection
        if (selection != null) displaySettings.lastChannelId = selection

        val meta = (snapshot?.library ?: io.github.madmax3553.staticgroot.schedule.LibraryMeta()).copy(setupVersion = setup.version)
        if (complete) {
            // A partial load is good for this session only. It is never saved, and nothing checks
            // or refreshes it until the next launch loads the library again.
            LibraryMaintenance.attach(applicationContext, client, snapshotStore, items, commercials, published, meta,
                fresh = snapshot == null)
            LibraryMaintenance.requestSoon()
        } else {
            Log.w(TAG, "LAUNCH library loaded in part; not saved, will load again next launch")
        }
        Log.i(TAG, "SHARED connected url=$serviceUrl zone=${AppSession.stationZoneId} channels=${channels.size} " +
            "gen=${setup.generation} version=${setup.version} days=${published.size} fromSnapshot=${snapshot != null}")
        startMusicEnrichment(items, MusicEnrichmentStore(File(filesDir, "music_enrichment_cache.json")))
        openGuide()
    }

    /** Standalone Mode: no Schedule Service. This TV loads the library, builds channels and packs its own days. */
    private fun launchStandalone(client: JellyfinClient) {
        io.github.madmax3553.staticgroot.schedule.StationClock.clear()
        AppSession.sharedStation = null
        val loaded = pipeline.loadAll(client) { say(it) }
        Log.i(TAG, "MUSIC musicVideos=${loaded.items.count { it.isMusicVideo }}")
        val displaySettings = DisplaySettings(this)
        val zone = NorthAmericaTimeZone.deviceZoneId(this, ZoneId.of("America/Edmonton"))
        AppSession.stationZone = zone
        AppSession.stationZoneId = zone.id
        val channels = pipeline.buildChannels(loaded.items, zone) { say(it) }
        Log.i(TAG, "STANDALONE items=${loaded.items.size} channels=${channels.size} withItems=${channels.count { it.pool.isNotEmpty() }}")
        AppSession.init(File(filesDir, "day_history"), serviceOn = false)
        AppSession.client = client
        AppSession.commercials = loaded.commercials
        AppSession.channels = channels
        AppSession.itemsById = loaded.items.associateBy { it.id }
        AppSession.lastChannelId = displaySettings.lastChannelId
        startMusicEnrichment(loaded.items, MusicEnrichmentStore(File(filesDir, "music_enrichment_cache.json")))
        openGuide()
    }

    private fun say(text: String) = runOnUiThread { status.text = text }

    private fun openGuide() = runOnUiThread {
        startActivity(Intent(this, GuideActivity::class.java))
        finish()
    }

    private fun openOffline(building: Boolean) = runOnUiThread {
        startActivity(Intent(this, OfflineActivity::class.java).putExtra(OfflineActivity.EXTRA_BUILDING, building))
        finish()
    }

    /**
     * MusicBrainz (one request a second) and Deezer for music-video genres, artists and years.
     * One daemon thread for the process, so a second sign-in does not start a second pass. It stops
     * when the process does; progress is saved as it goes and picked up on the next launch.
     */
    private fun startMusicEnrichment(items: List<MediaItem>, store: MusicEnrichmentStore) {
        if (items.none { it.isMusicVideo } || !musicPassRunning.compareAndSet(false, true)) return
        val http = HttpUrlJellyfinHttp(readTimeoutMs = 20_000)
        val agent = "StaticGroot/${BuildConfig.VERSION_NAME} (https://github.com/madmax3553/NostalgexAPK)"
        val service = MusicEnrichmentService(
            musicBrainz = MusicBrainzClient(http, agent),
            deezer = DeezerClient(http, agent),
            store = store,
            log = { Log.i(TAG, "MUSIC $it") },
        )
        Thread {
            try {
                service.enrich(items)
            } catch (e: Exception) {
                Log.w(TAG, "MUSIC enrichment stopped (${e.javaClass.simpleName})")
            } finally {
                musicPassRunning.set(false)
            }
        }.apply { isDaemon = true; name = "music-enrichment"; priority = Thread.MIN_PRIORITY }.start()
    }

    private val pipeline by lazy { LibraryPipeline(applicationContext) }

    private fun fail(e: Exception) {
        Log.w(TAG, "sign-in or load failed", e)
        runOnUiThread { status.text = e.message ?: "Sign-in failed" }
    }

    private fun title(text: String) = TextView(this).apply {
        this.text = text
        textSize = 28f
        setPadding(0, 0, 0, dp(16))
    }

    private fun field(hint: String, secret: Boolean = false) = EditText(this).apply {
        this.hint = hint
        textSize = 18f
        isSingleLine = true
        if (secret) inputType = android.text.InputType.TYPE_CLASS_TEXT or
            android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
    }

    private fun dp(v: Int): Int = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics,
    ).toInt()

    companion object {
        private const val TAG = "StaticGroot"
        private const val QUICK_CONNECT_POLL_MS = 2_000L
        private const val QUICK_CONNECT_TIMEOUT_MS = 5 * 60_000L
        private val musicPassRunning = java.util.concurrent.atomic.AtomicBoolean(false)
    }
}
