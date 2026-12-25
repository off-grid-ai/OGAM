package ai.offgridmobile

import android.content.Context
import android.content.res.Resources
import android.hardware.display.DisplayManager
import android.util.DisplayMetrics
import android.view.Display
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Sizes text by the panel's real pixels per inch.
 *
 * Android only treats density as nominal. A phone set to a lower resolution, or sitting between
 * density buckets, draws text larger or smaller than its size says. We measure the panel's real
 * pixels per inch at the resolution in use and scale text by that. A phone whose density is
 * already honest is left as it is.
 *
 * Density itself must stay the system's. React Native lays out and draws with the system density
 * whatever a context says, but reads the JS window size from the application context: overriding
 * density there made `Dimensions.get('window')` 450 wide on a screen laid out 360 wide, and
 * everything placed from it (the chat quick settings menu, dropdowns, grids) landed off.
 */
object UiScale {
  /** Applied to the application's resources, where React Native reads its text scale. Safe to repeat. */
  @Suppress("DEPRECATION")
  fun applyTo(resources: Resources, context: Context) {
    val dm = resources.displayMetrics
    val fontScale = resources.configuration.fontScale.takeIf { it > 0f } ?: 1f
    dm.scaledDensity = dm.density * fontScale * realToNominal(dm, context)
  }

  /** The panel's real pixels per inch over the density Android reports; 1 when it cannot be read. */
  private fun realToNominal(dm: DisplayMetrics, context: Context): Float {
    return try {
      val display = (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager)
        .getDisplay(Display.DEFAULT_DISPLAY) ?: return 1f
      val mode = display.mode
      val physicalShort = min(mode.physicalWidth, mode.physicalHeight).toFloat()
      // The whole display at the resolution in use: a split-screen window must not change the scale.
      val real = DisplayMetrics()
      @Suppress("DEPRECATION")
      display.getRealMetrics(real)
      val shownShort = min(real.widthPixels, real.heightPixels).toFloat()
      if (physicalShort <= 0f || shownShort <= 0f || dm.xdpi <= 0f || dm.ydpi <= 0f || dm.densityDpi <= 0) return 1f
      ((dm.xdpi + dm.ydpi) / 2f * (shownShort / physicalShort)).roundToInt() / dm.densityDpi.toFloat()
    } catch (_: Throwable) {
      1f
    }
  }
}
