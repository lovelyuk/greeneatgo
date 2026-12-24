import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  // Brightness before the QR screen raised it; nil while it is not raised.
  private var savedBrightness: CGFloat?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(
      name: "com.greeneat.greeneatgo/screen_light",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    channel.setMethodCallHandler { [weak self] call, result in
      switch call.method {
      case "hold":
        self?.setScreenLight(true)
        result(nil)
      case "release":
        self?.setScreenLight(false)
        result(nil)
      default:
        result(FlutterMethodNotImplemented)
      }
    }
  }

  // iOS has no per-app brightness: remember the user's value and put it back.
  private func setScreenLight(_ on: Bool) {
    UIApplication.shared.isIdleTimerDisabled = on
    if on {
      if savedBrightness == nil { savedBrightness = UIScreen.main.brightness }
      UIScreen.main.brightness = 1.0
    } else if let saved = savedBrightness {
      UIScreen.main.brightness = saved
      savedBrightness = nil
    }
  }
}
