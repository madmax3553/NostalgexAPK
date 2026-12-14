package io.github.madmax3553.staticgroot

import android.app.Activity
import android.app.AlertDialog
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import io.github.madmax3553.staticgroot.schedule.CompanionSettings
import io.github.madmax3553.staticgroot.schedule.SharedStation

/** The Settings dialog for the Schedule Service: use it or run in Standalone Mode, and where it is. */
object ScheduleServiceDialog {

    fun show(activity: Activity, jellyfinServerUrl: String) {
        val saved = CompanionSettings(activity)
        val defaultUrl = SharedStation.defaultUrl(jellyfinServerUrl)
        val pad = (20 * activity.resources.displayMetrics.density).toInt()
        val box = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, 0, pad, 0) }
        val enabled = CheckBox(activity).apply {
            text = "Use the Schedule Service (${defaultUrl.ifEmpty { "port 8787" }})"
            isChecked = saved.enabled
        }
        val url = EditText(activity).apply {
            hint = "Custom URL override (blank = $defaultUrl)"
            setText(saved.url)
            isSingleLine = true
        }
        box.addView(enabled)
        box.addView(url)
        box.addView(TextView(activity).apply {
            text = "On: every TV airs the schedule the service builds, found at $defaultUrl unless an address is " +
                "entered. Off: Standalone Mode, this TV builds its own schedule. Restart after saving."
        })
        val dialog = AlertDialog.Builder(activity).setTitle("Schedule Service").setView(box)
            .setPositiveButton("Save", null).setNegativeButton("Cancel", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                try {
                    saved.save(url.text.toString(), enabled.isChecked)
                    dialog.dismiss()
                } catch (e: IllegalArgumentException) {
                    url.error = e.message
                }
            }
        }
        dialog.show()
    }
}
