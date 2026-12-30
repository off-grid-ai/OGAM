package ai.offgridmobile

import android.app.Application
import android.content.res.Resources
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.common.JavascriptException
import com.facebook.react.common.assets.ReactFontManager
import com.facebook.react.defaults.DefaultReactHost.getDefaultReactHost
import ai.offgridmobile.crash.JsCrashFrames
import ai.offgridmobile.download.DownloadManagerPackage
import ai.offgridmobile.localdream.LocalDreamPackage
import ai.offgridmobile.pdf.PDFExtractorPackage
import ai.offgridmobile.litert.LiteRTPackage
import ai.offgridmobile.devicememory.DeviceMemoryPackage
import ai.offgridmobile.problemreport.ProblemReportPackage
import ai.offgridmobile.mediashare.MediaSharePackage
import ai.offgridmobile.clipboard.SyncClipboardPackage
import ai.offgridmobile.scribe.ScribeEntryPackage
import ai.offgridmobile.directory.SyncDirectorySourcePackage
import ai.offgridmobile.downloads.SyncDownloadsPackage
import ai.offgridmobile.sync.BlobChannelPackage
import ai.offgridmobile.screenshot.SyncScreenshotPackage
import ai.offgridmobile.sync.MeshResidencyPackage
import ai.offgridmobile.enginepack.EnginePackBoot
import ai.offgridmobile.enginepack.EnginePackPackage
import com.hotupdater.HotUpdater

class MainApplication : Application(), ReactApplication {

  // Every read, because Android resets the metrics when the configuration changes.
  override fun getResources(): Resources {
    val resources = super.getResources()
    // Measuring the display asks this application for its resources again, on the same thread:
    // without this the two call each other until the stack runs out, at every cold start.
    if (scaling.get() == true) return resources
    scaling.set(true)
    try {
      UiScale.applyTo(resources, baseContext)
    } finally {
      scaling.remove()
    }
    return resources
  }
  private val scaling = ThreadLocal<Boolean>()

  override val reactHost: ReactHost by lazy {
    getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // Packages that cannot be autolinked yet can be added manually here, for example:
          add(DownloadManagerPackage())
          add(LocalDreamPackage())
          add(ai.offgridmobile.video.VideoGenerationPackage())
          add(PDFExtractorPackage())
          add(ai.offgridmobile.onnx.OnnxPackage())
          add(LiteRTPackage())
          add(DeviceMemoryPackage())
          add(ai.offgridmobile.systemspeech.SystemSpeechPackage())
          add(ai.offgridmobile.hardwarekeyboard.HardwareKeyboardPackage())
          add(ProblemReportPackage())
          add(MediaSharePackage())
          add(SyncClipboardPackage())
          add(ScribeEntryPackage())
          add(ai.offgridmobile.dictation.DictationKeyboardPackage())
          add(ai.offgridmobile.vault.VaultAutofillPackage())
          add(SyncDirectorySourcePackage())
          add(MeshResidencyPackage())
          add(SyncScreenshotPackage())
          add(SyncDownloadsPackage())
          add(BlobChannelPackage())
          add(ai.offgridmobile.sealedmedia.SealedMediaPackage())
          add(EnginePackPackage())
          add(ai.offgridmobile.enginehost.EngineHostPackage())
          add(ai.offgridmobile.bundledmodel.BundledModelPackage())
          add(ai.offgridmobile.chipprobe.ChipProbePackage())
          add(ai.offgridmobile.reinstall.ReinstallStorePackage())
          add(ai.offgridmobile.playupdate.PlayUpdatePackage())
          // Builds outside Google Play carry the app's own updater (android/appupdate); Play's do not.
          appUpdatePackage()?.let { add(it) }
        },
      // Release builds run the newest over-the-air JS bundle that passed its first launch, or the
      // bundle inside the APK. Debug builds load from Metro.
      jsBundleFilePath = if (BuildConfig.DEBUG) null else HotUpdater.getJSBundleFile(applicationContext),
      // A fatal JS error still crashes the app, as React Native's default does, but with its JS
      // stack as frames so Play Console can show and group it.
      exceptionHandler = { error ->
        throw if (error is JavascriptException) JsCrashFrames.withJsFrames(error) else error
      },
    )
  }

  /** The self-update package, present only when android/appupdate was built in (not on Google Play). */
  private fun appUpdatePackage(): com.facebook.react.ReactPackage? =
    try {
      Class.forName("ai.offgridmobile.appupdate.AppUpdatePackage").getDeclaredConstructor().newInstance()
        as com.facebook.react.ReactPackage
    } catch (_: ClassNotFoundException) {
      null
    }

  override fun onCreate() {
    super.onCreate()
    // The process that only tries a chip (chipprobe) runs the engine by itself.
    if (ai.offgridmobile.chipprobe.ChipProbeService.isProbeProcess(this)) return
    // Before React Native: llama.rn reads the engine-pack folder when it first loads its libraries.
    EnginePackBoot.apply(this)
    // The brand faces as font families, so fontFamily "Geist" + fontWeight picks the right file, as on iOS.
    ReactFontManager.getInstance().addCustomFont(this, "Geist", R.font.geist)
    ReactFontManager.getInstance().addCustomFont(this, "Geist Mono", R.font.geist_mono)
    loadReactNative(this)
  }
}
