# Local copy of webview_flutter_android 4.13.0

One behaviour change, in two files:

- `android/.../WebViewClientProxyApi.java` `shouldOverrideUrlLoading`: an inner frame's navigation to a
  non-web scheme (intent://, card app schemes) is stopped. Stock behaviour lets the WebView try, which
  replaces the frame with "net::ERR_UNKNOWN_URL_SCHEME" and loses the card page.
- `lib/src/android_webview_controller.dart` `_handleNavigation`: that stopped navigation is reported to
  `onNavigationRequest` with `isMainFrame: false`; the answer is ignored (nothing is loaded).

When upgrading the plugin: copy the new version here and re-apply both edits (scripts are not kept;
search for "greeneatGo").
