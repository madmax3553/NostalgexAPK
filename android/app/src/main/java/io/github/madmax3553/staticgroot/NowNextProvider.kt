package io.github.madmax3553.staticgroot

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import io.github.madmax3553.staticgroot.schedule.LaunchSnapshot
import kotlinx.serialization.json.Json
import java.io.File

/**
 * Lightweight read-only ContentProvider exposing live Now & Next channel metadata from
 * StaticGroot's local launch_snapshot.json so launchers (e.g. Static Launcher) can render
 * Filler Channel cards with zero extra network calls.
 */
class NowNextProvider : ContentProvider() {
    private val json = Json { ignoreUnknownKeys = true }

    override fun onCreate(): Boolean = true

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?
    ): Cursor {
        val cursor = MatrixCursor(COLUMNS)
        val ctx = context ?: return cursor
        val file = File(ctx.filesDir, "launch_snapshot.json")
        if (!file.isFile) return cursor

        val snap = runCatching {
            json.decodeFromString(LaunchSnapshot.serializer(), file.readText())
        }.getOrNull() ?: return cursor

        val nowSec = System.currentTimeMillis() / 1000L
        val itemsById = snap.items.associateBy { it.id }

        // Group published blocks by channelId across saved day keys ("$channelId|$dayKey").
        val blocksByChannel = HashMap<Int, MutableList<io.github.madmax3553.staticgroot.schedule.StoredBlock>>()
        for ((key, blocks) in snap.publishedDays) {
            val chId = key.substringBefore('|').toIntOrNull() ?: continue
            blocksByChannel.getOrPut(chId) { ArrayList() }.addAll(blocks)
        }

        for (ch in snap.channels.sortedBy { it.number }) {
            val blocks = blocksByChannel[ch.id]
                ?.filter { !it.isBumper && it.endUnix > nowSec }
                ?.sortedBy { it.startUnix }
                ?: continue
            val current = blocks.firstOrNull { it.startUnix <= nowSec && it.endUnix > nowSec }
                ?: blocks.firstOrNull()
                ?: continue
            val next = blocks.firstOrNull { it.startUnix >= current.endUnix }

            val nowItem = itemsById[current.itemId]
            val nextItem = next?.let { itemsById[it.itemId] }
            val nowTitle = nowItem?.title ?: continue
            val nowSub = listOfNotNull(nowItem.seTag, nowItem.episodeTitle)
                .filter { it.isNotBlank() }
                .joinToString(" · ")
                .ifBlank { nowItem.year?.toString().orEmpty() }
            val dur = (current.endUnix - current.startUnix).coerceAtLeast(1L)
            val progress = ((nowSec - current.startUnix).toFloat() / dur.toFloat()).coerceIn(0f, 1f)

            cursor.addRow(
                arrayOf(
                    ch.id,
                    ch.number,
                    ch.name,
                    ch.colorHex,
                    nowTitle,
                    nowSub,
                    progress,
                    nextItem?.title.orEmpty(),
                    current.itemId
                )
            )
        }
        return cursor
    }

    override fun getType(uri: Uri): String = "vnd.android.cursor.dir/vnd.staticgroot.channels"
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    companion object {
        val COLUMNS = arrayOf(
            "channel_id",
            "channel_number",
            "channel_name",
            "color_hex",
            "now_title",
            "now_subtitle",
            "now_progress",
            "next_title",
            "now_item_id"
        )
    }
}
