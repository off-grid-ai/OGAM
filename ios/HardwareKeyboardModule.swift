import Foundation
import GameController

/// Whether a hardware keyboard is connected (an iPad Magic Keyboard, a Smart Keyboard, a Bluetooth
/// one). Asked of GameController, never read from keyboard height: a floating on-screen keyboard
/// reports no height, and its return key must still add a line.
@objc(HardwareKeyboardModule)
class HardwareKeyboardModule: NSObject {

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc
  func isConnected(_ resolve: @escaping RCTPromiseResolveBlock,
                   rejecter reject: @escaping RCTPromiseRejectBlock) {
    resolve(GCKeyboard.coalesced != nil)
  }
}
