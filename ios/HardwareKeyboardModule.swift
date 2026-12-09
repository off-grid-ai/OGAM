import Foundation
import GameController
import QuartzCore

/// Whether a hardware keyboard is connected (an iPad Magic Keyboard, a Smart Keyboard, a Bluetooth
/// one). Asked of GameController, never read from keyboard height: a floating on-screen keyboard
/// reports no height, and its return key must still add a line.
@objc(HardwareKeyboardModule)
class HardwareKeyboardModule: NSObject {

  /// How long after a Shift+Return keypress its line break can still be credited to it.
  private static let enterWindow: CFTimeInterval = 0.5

  private var returnPressedAt: CFTimeInterval = 0
  private var returnWithShift = false
  private var connectObserver: NSObjectProtocol?

  override init() {
    super.init()
    DispatchQueue.main.async { [weak self] in
      self?.watch(GCKeyboard.coalesced)
      self?.connectObserver = NotificationCenter.default.addObserver(
        forName: .GCKeyboardDidConnect, object: nil, queue: .main
      ) { [weak self] note in
        self?.watch(note.object as? GCKeyboard)
      }
    }
  }

  deinit {
    if let connectObserver { NotificationCenter.default.removeObserver(connectObserver) }
  }

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc
  var methodQueue: DispatchQueue {
    return .main
  }

  /// Notes each Return pressed on the hardware keyboard and whether Shift was held.
  private func watch(_ keyboard: GCKeyboard?) {
    keyboard?.keyboardInput?.keyChangedHandler = { [weak self] input, _, keyCode, pressed in
      guard pressed, keyCode == .returnOrEnter || keyCode == .keypadEnter else { return }
      self?.returnPressedAt = CACurrentMediaTime()
      self?.returnWithShift = Self.shiftHeld(input)
    }
  }

  private static func shiftHeld(_ input: GCKeyboardInput?) -> Bool {
    guard let input else { return false }
    return input.button(forKeyCode: .leftShift)?.isPressed == true
      || input.button(forKeyCode: .rightShift)?.isPressed == true
  }

  @objc
  func isConnected(_ resolve: @escaping RCTPromiseResolveBlock,
                   rejecter _: @escaping RCTPromiseRejectBlock) {
    resolve(GCKeyboard.coalesced != nil)
  }

  /// Where the Return that just typed a line break came from. With a hardware keyboard attached,
  /// iPadOS shows no on-screen return key, so the Return is the hardware one; Shift is read from the
  /// keyboard now, or from the Return keypress if it was already released.
  @objc
  func lastEnter(_ resolve: @escaping RCTPromiseResolveBlock,
                 rejecter _: @escaping RCTPromiseRejectBlock) {
    let keyboard = GCKeyboard.coalesced
    let recent = CACurrentMediaTime() - returnPressedAt <= Self.enterWindow
    let shift = Self.shiftHeld(keyboard?.keyboardInput) || (recent && returnWithShift)
    resolve(["hardware": keyboard != nil, "shift": shift])
  }
}
