package ai.offgridmobile

import android.content.Context
import android.content.res.Configuration
import android.hardware.display.DisplayManager
import android.util.DisplayMetrics
import android.view.Display
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Makes a dp true to its own definition: 1/160 inch.
 *
 * Android only treats density as nominal. A phone set to a lower resolution, or sitting between
 * density buckets, ends up with dp larger or smaller than 1/160 inch, so every card, gap and
 * icon comes out the wrong physical size. We measure the panel's real pixels per inch at the
 * resolution in use and hand the app that as its density. Nothing is chosen by hand: a phone
 * whose density is already honest is left as it is.
 */
object UiScale {
  fun wrap(base: Context): Context {
    return try {
      val res = base.resources
      val dm = res.displayMetrics
      val display = (base.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager)
        .getDisplay(Display.DEFAULT_DISPLAY) ?: return base
      val mode = display.mode
      val physicalShort = min(mode.physicalWidth, mode.physicalHeight).toFloat()
      // The whole display at the resolution in use: a split-screen window must not change the density.
      val real = DisplayMetrics()
      @Suppress("DEPRECATION")
      display.getRealMetrics(real)
      val shownShort = min(real.widthPixels, real.heightPixels).toFloat()
      if (physicalShort <= 0f || shownShort <= 0f || dm.xdpi <= 0f || dm.ydpi <= 0f) return base
      val realPpi = ((dm.xdpi + dm.ydpi) / 2f * (shownShort / physicalShort)).roundToInt()
      if (realPpi == dm.densityDpi) return base
      // Only density: a full copy would pin font scale and locale so later system changes never arrive.
      val config = Configuration()
      config.densityDpi = realPpi
      base.createConfigurationContext(config)
    } catch (_: Throwable) {
      base
    }
  }
}
