import 'dart:async';

import 'package:greeneatgo_customer/theme/app_colors.dart';

/// Every test starts in the dark look: it is the look the existing goldens and colour expectations were written for.
/// A test of another look sets `AppPalette.current` itself and puts it back in a tear-down.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  AppPalette.current = AppPalette.dark;
  await testMain();
}
