import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'app_colors.dart';

abstract final class AppTextStyles {
  static TextStyle get ticketNumber => TextStyle(
    fontSize: 50,
    height: .95,
    fontWeight: FontWeight.w800,
    letterSpacing: -2.5,
    color: AppColors.ink,
  );
  static TextStyle get screenTitle => TextStyle(
    fontSize: 20,
    height: 1.2,
    fontWeight: FontWeight.w800,
    letterSpacing: -.4,
    color: AppColors.fg,
  );
  static TextStyle get heroNumber => TextStyle(
    fontSize: 32,
    height: 1.05,
    fontWeight: FontWeight.w800,
    letterSpacing: -.96,
    color: AppColors.fg,
  );
  static TextStyle get cardTitle => TextStyle(
    fontSize: 15,
    fontWeight: FontWeight.w700,
    color: AppColors.fg,
  );
  static TextStyle get body => TextStyle(
    fontSize: 14,
    fontWeight: FontWeight.w600,
    color: AppColors.fg,
  );
  static TextStyle get caption => TextStyle(
    fontSize: 12,
    fontWeight: FontWeight.w600,
    color: AppColors.fg2,
  );
  static TextStyle get overline => TextStyle(
    fontSize: 10.5,
    fontWeight: FontWeight.w800,
    letterSpacing: 2.1,
    color: AppColors.gold,
  );
}

/// Status-bar and navigation-bar icons that read on the active look's page colour.
abstract final class AppSystemUi {
  static SystemUiOverlayStyle get overlay => (AppColors.isDark
          ? SystemUiOverlayStyle.light
          : SystemUiOverlayStyle.dark)
      .copyWith(
    statusBarColor: const Color(0x00000000),
    systemNavigationBarColor: AppColors.bg,
    // Android 15 draws the app behind the navigation buttons and adds its own dark veil unless told not to.
    systemNavigationBarContrastEnforced: false,
    systemNavigationBarIconBrightness:
        AppColors.isDark ? Brightness.light : Brightness.dark,
  );
}

abstract final class AppRadii {
  static double get card => AppPalette.current.cardRadius;
  static double get button => AppPalette.current.buttonRadius;
  static const icon = 12.0;
}
