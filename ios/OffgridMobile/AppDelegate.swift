import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import HotUpdater

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _: UIApplication,
    handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void
  ) {
    // Model downloads keep running in their own background session; iOS wakes the app when they
    // have events. The downloader calls this handler once it has taken them. Anything else is RNFS.
    // Without the call, iOS may penalise the app for not calling the handler promptly.
    if identifier == DownloadManagerModule.backgroundIdentifier {
      DownloadManagerModule.backgroundEventsCompletionHandler = completionHandler
      return
    }
    RNFSBackgroundDownloads.setCompletionHandlerForIdentifier(identifier, completionHandler: completionHandler)
  }

  func application(
    _: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    window = UIWindow(frame: UIScreen.main.bounds)

    factory.startReactNative(
      withModuleName: "OffgridMobile",
      in: window,
      launchOptions: launchOptions
    )

    return true
  }

  /** Links into the app (Share -> Improve's `<bundle id>://improve?text=…`) reach JS's Linking. */
  func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    RCTLinkingManager.application(app, open: url, options: options)
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for _: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    // RCTBundleURLProvider can block scene creation for the full TCP timeout when a device cannot
    // reach the recorded Metro host. Probe it within a fixed bound. A physical-device build made by
    // scripts/ios-device.sh contains an embedded bundle for this fallback.
    let provider = RCTBundleURLProvider.sharedSettings()
    let (host, port) = Self.metroHostAndPort(provider)
    if Self.metroAnswers(host: host, port: port, within: 2.0),
       let metroURL = provider.jsBundleURL(forBundleRoot: "index") {
      return metroURL
    }
    // A host saved from an older "Configure Bundler" outlives the network it was set on and hid the
    // address this build was made for (ip.txt, e.g. the Mac's Tailscale address). Try that one too,
    // and keep it once it answers.
    if let bundled = Self.bundledMetroLocation(),
       case let (bundledHost, bundledPort) = Self.resolveMetroHostAndPort(configuredLocation: nil, bundledLocation: bundled),
       bundledHost != host,
       Self.metroAnswers(host: bundledHost, port: bundledPort, within: 2.0) {
      provider.jsLocation = "\(bundledHost):\(bundledPort)"
      if let metroURL = provider.jsBundleURL(forBundleRoot: "index") {
        return metroURL
      }
    }

    let embeddedURL = Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    // Running the embedded bundle, the "Connect to Metro" banner has nothing to connect to; it sat
    // over the top of every screen and every hand-test screenshot. Metro-served loads keep it.
    if embeddedURL != nil { RCTDevLoadingViewSetEnabled(false) }
    NSLog(
      "[bundle] Metro at %@:%d did not answer within 2s; %@",
      host,
      port,
      embeddedURL == nil
        ? "no embedded bundle is available"
        : "loading the embedded bundle"
    )
    return embeddedURL
#else
    // The newest over-the-air JS bundle that passed its first launch, or the bundle in the app.
    HotUpdater.bundleURL()
#endif
  }

#if DEBUG
  private final class MetroProbeResult: @unchecked Sendable {
    private let lock = NSLock()
    private var metroIsRunning = false

    func markRunning() {
      lock.lock()
      metroIsRunning = true
      lock.unlock()
    }

    func isRunning() -> Bool {
      lock.lock()
      defer { lock.unlock() }
      return metroIsRunning
    }
  }

  private static func bundledMetroLocation() -> String? {
    Bundle.main.url(forResource: "ip", withExtension: "txt")
      .flatMap { try? String(contentsOf: $0, encoding: .utf8) }
  }

  private static func metroHostAndPort(_ provider: RCTBundleURLProvider) -> (String, Int) {
    resolveMetroHostAndPort(
      configuredLocation: provider.jsLocation,
      bundledLocation: bundledMetroLocation())
  }

  static func resolveMetroHostAndPort(
    configuredLocation: String?, bundledLocation: String?
  ) -> (String, Int) {
    let configured = configuredLocation?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let bundled = bundledLocation?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let location = configured.isEmpty ? (bundled.isEmpty ? "localhost" : bundled) : configured

    let normalized = location.contains("://") ? location : "http://\(location)"
    let components = URLComponents(string: normalized)
    return (components?.host ?? "localhost", components?.port ?? 8081)
  }

  private static func metroAnswers(host: String, port: Int, within seconds: TimeInterval) -> Bool {
    guard let url = URL(string: "http://\(host):\(port)/status") else { return false }

    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = seconds
    configuration.timeoutIntervalForResource = seconds
    let session = URLSession(configuration: configuration)
    let done = DispatchSemaphore(value: 0)
    let result = MetroProbeResult()
    let task = session.dataTask(with: url) { data, response, _ in
      if let http = response as? HTTPURLResponse,
         http.statusCode == 200,
         let data,
         String(data: data, encoding: .utf8)?.contains("packager-status:running") == true {
        result.markRunning()
      }
      done.signal()
    }
    task.resume()
    if done.wait(timeout: .now() + seconds + 0.5) == .timedOut {
      task.cancel()
    }
    session.invalidateAndCancel()
    return result.isRunning()
  }
#endif
}
