import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/screens/user_dashboard_shell.dart';
import 'package:greeneatgo_customer/theme/app_colors.dart';
import 'package:greeneatgo_customer/theme/app_theme_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

double _luminance(Color c) {
  double channel(double v) =>
      v <= .03928 ? v / 12.92 : math.pow((v + .055) / 1.055, 2.4).toDouble();
  return .2126 * channel(c.r) + .7152 * channel(c.g) + .0722 * channel(c.b);
}

double _contrast(Color a, Color b) {
  final la = _luminance(a), lb = _luminance(b);
  return (math.max(la, lb) + .05) / (math.min(la, lb) + .05);
}

Widget _home() => UserDashboardShell(
      data: const {
        'display_name': '홍길동',
        'role': 'customer',
        'account_type': 'voucher',
        'voucher_balance': 6,
        'voucher_month_used_count': 0,
        'voucher_month_used_amount': 0,
        'voucher_use_history': [],
      },
      couponCountFuture: Future<int>.value(0),
      pointBalance: 0,
      onRefresh: () async {},
      onScanQr: () async {},
      onBuyVoucher: () async {},
      onCoupons: () async {},
      onEvents: () async {},
      onOpenSettings: () async {},
      onOpenInviteCode: () async {},
      onAnnouncements: () async {},
      onReviews: () async {},
      onTerms: () async {},
      onPrivacy: () async {},
      onSignOut: () async {},
      pendingBanner: null,
    );

void main() {
  setUpAll(() async {
    final loader = FontLoader('Pretendard')
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Regular.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-SemiBold.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Bold.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-ExtraBold.otf'));
    await loader.load();
    await (FontLoader('MaterialIcons')
          ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf')))
        .load();
  });
  tearDown(() {
    AppPalette.current = AppPalette.dark;
    AppThemeController.active.value = AppPalette.dark;
  });

  test('a new install starts in the yellow look; the dark look keeps the shipped colours', () {
    expect(AppPalette.all.first.id, 'sunny');
    expect(AppPalette.all.map((p) => p.id).toSet().length, AppPalette.all.length);
    expect(AppPalette.byId(null).id, 'sunny');
    expect(AppPalette.byId('no-such-look').id, 'sunny');
    expect(AppPalette.byId('ticket').label, '종이 식권');
    expect(AppPalette.dark.bg, const Color(0xFF0A0D14));
    expect(AppPalette.dark.blue, const Color(0xFF2C5FFF));
    expect(AppPalette.dark.isDark, isTrue);
    expect(AppPalette.all.where((p) => p.isDark).length, 1);
  });

  test('every look keeps its text readable', () {
    for (final p in AppPalette.all) {
      expect(_contrast(p.fg, p.bg), greaterThan(7), reason: '${p.id} text on page');
      expect(_contrast(p.fg, p.card), greaterThan(7), reason: '${p.id} text on card');
      expect(_contrast(p.fg2, p.card), greaterThan(4.5), reason: '${p.id} secondary text');
      expect(_contrast(p.blueSoft, p.card), greaterThan(4.5), reason: '${p.id} accent text');
      expect(_contrast(p.ink, p.paper), greaterThan(7), reason: '${p.id} text on the pale block');
      // Button labels are bold and at least 14px.
      expect(_contrast(p.onPrimary, p.blue), greaterThan(3), reason: '${p.id} label on primary');
      final cta = p.darkCta ? p.fg : p.blue;
      final onCta = p.darkCta ? p.card : p.onPrimary;
      expect(_contrast(onCta, cta), greaterThan(3), reason: '${p.id} label on the main action');
    }
  });

  test('the chosen look is saved on the phone and read back at start', () async {
    SharedPreferences.setMockInitialValues({});
    await AppThemeController.load();
    expect(AppPalette.current.id, 'sunny');
    await AppThemeController.select(AppPalette.ticket);
    expect(AppPalette.current.id, 'ticket');
    expect(AppThemeController.active.value.id, 'ticket');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(AppThemeController.prefsKey), 'ticket');

    AppPalette.current = AppPalette.dark;
    await AppThemeController.load();
    expect(AppPalette.current.id, 'ticket');

    SharedPreferences.setMockInitialValues({AppThemeController.prefsKey: 'gone'});
    await AppThemeController.load();
    expect(AppPalette.current.id, 'sunny');
  });

  testWidgets('내정보 → 화면 테마 lists every look and applies the one picked', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.binding.setSurfaceSize(const Size(360, 760));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(ValueListenableBuilder<AppPalette>(
      valueListenable: AppThemeController.active,
      builder: (context, palette, _) => KeyedSubtree(
        key: ValueKey(palette.id),
        child: MaterialApp(home: _home()),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('내정보').last);
    await tester.pumpAndSettle();
    expect(find.text('다크'), findsOneWidget);            // the row shows the look in use

    await tester.tap(find.text('화면 테마'));
    await tester.pumpAndSettle();
    for (final p in AppPalette.all) {
      expect(find.byKey(ValueKey('theme-option-${p.id}')), findsOneWidget);
    }
    await tester.tap(find.byKey(const ValueKey('theme-option-green')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('theme-picker')), findsNothing);
    expect(AppPalette.current.id, 'green');
    expect((await SharedPreferences.getInstance()).getString(AppThemeController.prefsKey), 'green');
    // The app was rebuilt from the top in the new look: back on the home tab, drawn in its colours.
    final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).first);
    expect(scaffold.backgroundColor, AppPalette.green.bg);
    expect(tester.takeException(), isNull);
  });

  for (final palette in AppPalette.all.where((p) => !p.isDark)) {
    testWidgets('home in the ${palette.id} look at 360 wide and text scale 1.3', (tester) async {
      AppPalette.current = palette;
      SharedPreferences.setMockInitialValues({});
      await tester.binding.setSurfaceSize(const Size(360, 640));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(MediaQuery(
        data: const MediaQueryData(textScaler: TextScaler.linear(1.3)),
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          home: RepaintBoundary(key: const Key('look-capture'), child: _home()),
        ),
      ));
      await tester.pumpAndSettle();
      await tester.runAsync(() async {
        for (final element in find.byType(Image).evaluate()) {
          await precacheImage((element.widget as Image).image, element);
        }
      });
      await tester.pumpAndSettle();

      // One big number instead of the split-flap tiles, same actions.
      expect(find.byKey(const ValueKey('ticket-balance-number')), findsOneWidget);
      expect(find.byKey(const ValueKey('ticket-balance-digit-0')), findsNothing);
      expect(find.byKey(const ValueKey('buy-ticket-button')), findsOneWidget);
      expect(find.byKey(const ValueKey('use-ticket-qr-button')), findsOneWidget);
      final qr = tester.widget<FilledButton>(find.descendant(
          of: find.byKey(const ValueKey('use-ticket-qr-button')),
          matching: find.byType(FilledButton)));
      final background = qr.style!.backgroundColor!.resolve({})!;
      final foreground = qr.style!.foregroundColor!.resolve({})!;
      expect(_contrast(foreground, background), greaterThan(3));
      expect(tester.takeException(), isNull);       // no overflow at large text
      await expectLater(find.byKey(const Key('look-capture')),
          matchesGoldenFile('goldens/home_look_${palette.id}_360.png'));
    });
  }
}
