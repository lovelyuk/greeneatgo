import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'app_colors.dart';

/// Which look the app wears. Kept on this phone only (SharedPreferences), so it needs no account and no server.
abstract final class AppThemeController {
  static const prefsKey = 'app_theme_id';

  /// The app root listens to this and rebuilds itself from the top when it changes.
  static final ValueNotifier<AppPalette> active =
      ValueNotifier<AppPalette>(AppPalette.current);

  /// Read the saved choice before the first frame. A missing or unknown id means the default look.
  static Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      _apply(AppPalette.byId(prefs.getString(prefsKey)));
    } catch (_) {
      // No storage (first frame of a test, a broken install): the default look is fine.
    }
  }

  static Future<void> select(AppPalette palette) async {
    _apply(palette);
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(prefsKey, palette.id);
    } catch (_) {
      // The look still changes for this run.
    }
  }

  static void _apply(AppPalette palette) {
    AppPalette.current = palette;
    active.value = palette;
  }
}
