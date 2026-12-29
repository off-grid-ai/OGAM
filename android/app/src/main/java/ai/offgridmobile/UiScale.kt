package ai.offgridmobile

import android.content.Context
import android.content.res.Resources
import android.hardware.display.DisplayManager
import android.util.DisplayMetrics
import android.view.Display
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Draws text at the size the phone asks for, and never smaller.
 *
 * Android's Display size and Font size are the person's own choice, so both reach the text as they
 * are. Android only treats density as nominal, though: on a panel finer than its default density says,
 * text comes out smaller than its size, so there it is scaled up by the difference. It is never scaled
 * down. That made text tiny on phones whose density is above the panel's real one, and comparing with
 * the density in use, not the default, cancelled the person's Display size.
 *
 * Density itself must stay the system's. React Native lays out and draws with the system density
 * whatever a context says, but reads the JS window size from the application context: overriding
 * density there made `Dimensions.get('window')` 450 wide on a screen laid out 360 wide, and
 * everything placed from it (the chat quick settings menu, dropdowns, grids) landed off.
 */
object UiScale {
  /** Applied to the application's resources, where React Native reads its text scale. Safe to repeat. */
  @Suppress("DEPRECATION")
  fun applyTo(resources: Resources, context: Context, defaultDpi: Int = DisplayMetrics.DENSITY_DEVICE_STABLE) {
    val dm = resources.displayMetrics
    val fontScale = resources.configuration.fontScale.takeIf { it > 0f } ?: 1f
    dm.scaledDensity = dm.density * fontScale * finerThanNominal(context, defaultDpi)
  }

  /**
   * How much finer the panel is than the phone's default density, both at the panel's full resolution;
   * 1 when it is coarser or cannot be read.
   */
  private fun finerThanNominal(context: Context, defaultDpi: Int): Float {
    return try {
      val display = (context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager)
        .getDisplay(Display.DEFAULT_DISPLAY) ?: return 1f
      val panel = DisplayMetrics()
      @Suppress("DEPRECATION")
      display.getRealMetrics(panel)
      if (panel.xdpi <= 0f || panel.ydpi <= 0f || defaultDpi <= 0) return 1f
      max(1f, ((panel.xdpi + panel.ydpi) / 2f).roundToInt() / defaultDpi.toFloat())
    } catch (_: Throwable) {
      1f
    }
  }
}
