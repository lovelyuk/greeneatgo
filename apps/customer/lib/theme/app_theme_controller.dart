import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'app_colors.dart';

/// Which look the app wears.
///
/// The customer either picks a look, or leaves it on "선택 안 함" and gets the look the restaurant
/// chose in its admin page (no choice there either = the default look). Both the pick and the last
/// look seen from a restaurant are kept on this phone (SharedPreferences), so the first frame after
/// a restart is already right.
abstract final class AppThemeController {
  static const prefsKey = 'app_theme_id';
  static const restaurantPrefsKey = 'app_theme_restaurant';

  /// The app root listens to this and rebuilds itself from the top when it changes.
  static final ValueNotifier<AppPalette> active =
      ValueNotifier<AppPalette>(AppPalette.current);

  /// The customer's own pick. null = "선택 안 함": follow the restaurant.
  static String? choice;

  /// The look of the restaurant on screen, as last told by the server. null = it chose none.
  static String? restaurantTheme;

  static bool get followsRestaurant => choice == null;

  /// What "선택 안 함" shows right now.
  static AppPalette get restaurantPalette => AppPalette.byId(restaurantTheme);

  static AppPalette get _effective =>
      choice == null ? restaurantPalette : AppPalette.byId(choice);

  /// Read the saved state before the first frame. Unknown ids fall back like missing ones.
  static Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      choice = _known(prefs.getString(prefsKey));
      restaurantTheme = _known(prefs.getString(restaurantPrefsKey));
    } catch (_) {
      // No storage: the default look is fine.
      choice = null;
      restaurantTheme = null;
    }
    _apply();
  }

  /// A look, or null for "선택 안 함".
  static Future<void> select(AppPalette? palette) async {
    choice = palette?.id;
    _apply();
    try {
      final prefs = await SharedPreferences.getInstance();
      if (palette == null) {
        await prefs.remove(prefsKey);
      } else {
        await prefs.setString(prefsKey, palette.id);
      }
    } catch (_) {
      // The look still changes for this run.
    }
  }

  /// Called when the restaurant list arrives or another restaurant is picked.
  /// Changes the screen only for customers on "선택 안 함".
  static Future<void> restaurantChose(String? themeId) async {
    final next = _known(themeId);
    if (next == restaurantTheme) return;
    restaurantTheme = next;
    _apply();
    try {
      final prefs = await SharedPreferences.getInstance();
      if (next == null) {
        await prefs.remove(restaurantPrefsKey);
      } else {
        await prefs.setString(restaurantPrefsKey, next);
      }
    } catch (_) {}
  }

  /// Tests: pin one look so nothing a screen loads can change it.
  @visibleForTesting
  static void pin(AppPalette palette) {
    choice = palette.id;
    restaurantTheme = null;
    AppPalette.current = palette;
    active.value = palette;
  }

  static String? _known(String? id) =>
      AppPalette.all.any((palette) => palette.id == id) ? id : null;

  static void _apply() {
    final palette = _effective;
    if (palette.id == AppPalette.current.id) return;
    AppPalette.current = palette;
    active.value = palette;
  }
}
