import 'dart:async';

import 'package:shared_preferences/shared_preferences.dart';

import '../restaurants.dart';
import 'app_theme_controller.dart';

/// Same key the home screen saves the picked restaurant under.
const _selectedRestaurantKey = 'selected_restaurant_id';

/// Ask the server for the look of the customer's restaurant and apply it, while the start screen
/// is still showing. Without this the app opens in the look it remembered and switches a moment
/// later when the restaurant changed its look while the app was closed.
///
/// Does nothing for a customer who picked a look themselves. Never throws and never waits longer
/// than [timeout]: a slow or failed answer keeps the remembered look, and the home screen corrects
/// it when its own restaurant list arrives.
Future<void> syncRestaurantLook(
  Future<List<Restaurant>> Function() loadRestaurants, {
  Duration timeout = const Duration(milliseconds: 2500),
}) async {
  if (!AppThemeController.followsRestaurant) return;
  try {
    final restaurants = await loadRestaurants().timeout(timeout);
    String? saved;
    try {
      saved = (await SharedPreferences.getInstance())
          .getString(_selectedRestaurantKey);
    } catch (_) {}
    final restaurant = pickRestaurant(restaurants, saved);
    if (restaurant == null) return;
    await AppThemeController.restaurantChose(restaurant.appTheme);
  } catch (_) {
    // Keep the remembered look.
  }
}
