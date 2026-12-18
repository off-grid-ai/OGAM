package ai.offgridmobile.dictation

import android.content.Context
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.provider.Settings
import android.util.TypedValue

/**
 * The app's colours for dictation's own views (the keyboard and the bubble), from @offgrid/design
 * (COLORS_LIGHT / COLORS_DARK): the panel, a key, the mic, the words on it, a link and a press.
 */
class DictationPalette(
    val surface: Int, val key: Int, val borderLight: Int, val text: Int, val textSecondary: Int,
    val primary: Int, val hero: Int, val heroBorder: Int, val onHero: Int, val link: Int, val press: Int,
) {
    companion object {
        private fun rgb(hex: String) = Color.parseColor(hex)
        val LIGHT = DictationPalette(
            surface = rgb("#F5F5F5"), key = rgb("#FFFFFF"), borderLight = rgb("#D4D4D4"), text = rgb("#0A0A0A"),
            textSecondary = rgb("#525252"), primary = rgb("#059669"), hero = rgb("#047857"), heroBorder = rgb("#065F46"),
            onHero = rgb("#FFFFFF"), link = rgb("#047857"), press = Color.argb(31, 0, 0, 0),
        )
        val DARK = DictationPalette(
            surface = rgb("#141414"), key = rgb("#1E1E1E"), borderLight = rgb("#2A2A2A"), text = rgb("#FFFFFF"),
            textSecondary = rgb("#BDBDBD"), primary = rgb("#34D399"), hero = rgb("#217B5A"),
            heroBorder = Color.argb(140, 52, 211, 153), onHero = rgb("#F2FFF8"), link = rgb("#34D399"),
            press = Color.argb(41, 255, 255, 255),
        )

        /** Light or dark, as the phone is. */
        fun of(context: Context): DictationPalette {
            val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
            return if (night) DARK else LIGHT
        }
    }
}

fun Context.dp(value: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()

/** A rounded fill with a hairline edge that ripples where it is pressed. */
fun Context.pressable(fill: Int, edge: Int, press: Int, radius: Float): RippleDrawable {
    val shape = GradientDrawable().apply {
        cornerRadius = radius
        setColor(fill)
        setStroke(1.coerceAtLeast(dp(1) / 2), edge)
    }
    val mask = GradientDrawable().apply { cornerRadius = radius; setColor(Color.WHITE) }
    return RippleDrawable(ColorStateList.valueOf(press), shape, mask)
}

/** True when the person turned animations off (Settings › Accessibility › Remove animations). */
fun Context.animationsOff(): Boolean =
    Settings.Global.getFloat(contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
