import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// Full brightness and no screen timeout while a QR is held to the counter scanner.
/// Android changes this app's window only; iOS changes the phone and is put back by [release].
class ScreenLight {
  ScreenLight._();

  static const channel = MethodChannel('com.greeneat.greeneatgo/screen_light');

  // Two QR screens can overlap for a moment (회사 장부 <-> 내 식권): the old one
  // leaving must not dim the new one.
  static final _holders = <Object>{};

  static void hold(Object holder) {
    if (_holders.add(holder) && _holders.length == 1) _send('hold');
  }

  static void release(Object holder) {
    if (_holders.remove(holder) && _holders.isEmpty) _send('release');
  }

  static void _send(String method) => unawaited(_invoke(method));

  // The QR works without this, so a phone that refuses is not an error.
  static Future<void> _invoke(String method) async {
    try {
      await channel.invokeMethod<void>(method);
    } on MissingPluginException {
      // Platform without the handler.
    } on PlatformException catch (error) {
      debugPrint('screen light $method failed: ${error.code}');
    }
  }
}

/// Holds [ScreenLight] while [active], this page is on top and the app is in front.
class BrightScreen extends StatefulWidget {
  const BrightScreen({super.key, required this.active, required this.child});
  final bool active;
  final Widget child;

  @override
  State<BrightScreen> createState() => _BrightScreenState();
}

class _BrightScreenState extends State<BrightScreen>
    with WidgetsBindingObserver {
  bool _onTop = true;
  bool _inFront = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _onTop = ModalRoute.of(context)?.isCurrent ?? true;
    _apply();
  }

  @override
  void didUpdateWidget(BrightScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _apply();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _inFront = state == AppLifecycleState.resumed;
    _apply();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    ScreenLight.release(this);
    super.dispose();
  }

  void _apply() => widget.active && _onTop && _inFront
      ? ScreenLight.hold(this)
      : ScreenLight.release(this);

  @override
  Widget build(BuildContext context) => widget.child;
}
