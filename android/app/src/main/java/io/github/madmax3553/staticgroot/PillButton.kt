package io.github.madmax3553.staticgroot

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.KeyEvent
import android.widget.TextView

/**
 * The app's one button style: a rounded pill that lights up when the D-pad lands on it. OK presses
 * it. A held OK does not, so the hold that opens Settings cannot also press whatever opens focused.
 */
fun pillButton(context: Context, textValue: String, onClick: (TextView) -> Unit): TextView = TextView(context).apply {
    val density = resources.displayMetrics.density
    fun dp(value: Int) = (value * density).toInt()
    text = textValue
    textSize = 13f
    typeface = resources.getFont(R.font.dmmono_regular)
    gravity = Gravity.CENTER
    isFocusable = true
    isFocusableInTouchMode = true
    setPadding(dp(14), dp(9), dp(14), dp(9))
    fun applyFocusStyle(focused: Boolean) {
        setTextColor(if (focused) Color.rgb(255, 229, 0) else GrootBrand.CYAN)
        background = GradientDrawable().apply {
            cornerRadius = dp(6).toFloat()
            setColor(if (focused) 0xFF1A2234.toInt() else GrootBrand.SURFACE)
            setStroke(dp(if (focused) 2 else 1), if (focused) GrootBrand.CYAN else 0x4429F2FF)
        }
    }
    applyFocusStyle(false)
    setOnFocusChangeListener { _, hasFocus -> applyFocusStyle(hasFocus) }
    setOnClickListener { onClick(this) }
    setOnKeyListener { _, keyCode, event ->
        val ok = keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER
        if (ok && event.action == KeyEvent.ACTION_DOWN) {
            if (event.repeatCount == 0) onClick(this)
            true
        } else false
    }
}
