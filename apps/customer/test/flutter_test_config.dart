import 'dart:async';

import 'package:greeneatgo_customer/theme/app_colors.dart';
import 'package:greeneatgo_customer/theme/app_theme_controller.dart';

/// Every test starts pinned to the dark look: it is the look the existing goldens and colour expectations
/// were written for, and a pinned look is not changed by a restaurant list a screen happens to load.
/// A test of another look sets it itself and puts dark back in a tear-down.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  AppThemeController.pin(AppPalette.dark);
  await testMain();
}
