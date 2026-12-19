import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/restaurants.dart';
import 'package:greeneatgo_customer/screens/user_dashboard_shell.dart';
import 'package:greeneatgo_customer/theme/app_colors.dart';
import 'package:greeneatgo_customer/theme/app_theme_controller.dart';
import 'package:greeneatgo_customer/theme/restaurant_look.dart';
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

Widget _home({RestaurantsLoader? restaurants}) => UserDashboardShell(
      restaurantsLoader: restaurants,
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
  tearDown(() => AppThemeController.pin(AppPalette.dark));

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
    expect(AppThemeController.followsRestaurant, isTrue);
  });

  test('선택 안 함 follows the look the restaurant chose; an own pick is not moved by it', () async {
    SharedPreferences.setMockInitialValues({});
    await AppThemeController.load();
    expect(AppThemeController.followsRestaurant, isTrue);   // a new install starts on 선택 안 함
    expect(AppPalette.current.id, 'sunny');                 // the restaurant chose nothing: the default look

    await AppThemeController.restaurantChose('ticket');
    expect(AppPalette.current.id, 'ticket');
    expect(AppThemeController.active.value.id, 'ticket');
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(AppThemeController.restaurantPrefsKey), 'ticket');
    expect(prefs.getString(AppThemeController.prefsKey), isNull);

    // The look is there on the next start, before the restaurant list is loaded again.
    AppThemeController.pin(AppPalette.dark);
    await AppThemeController.load();
    expect(AppPalette.current.id, 'ticket');

    // An own pick wins, and the restaurant changing its mind does not touch the screen...
    await AppThemeController.select(AppPalette.green);
    await AppThemeController.restaurantChose('lemon');
    expect(AppPalette.current.id, 'green');
    // ...but is remembered for when the customer goes back to 선택 안 함.
    await AppThemeController.select(null);
    expect(AppPalette.current.id, 'lemon');
    expect(prefs.getString(AppThemeController.prefsKey), isNull);

    // The restaurant goes back to "no choice", or sends something this app version does not know.
    await AppThemeController.restaurantChose(null);
    expect(AppPalette.current.id, 'sunny');
    await AppThemeController.restaurantChose('neon');
    expect(AppPalette.current.id, 'sunny');
  });

  test('at start the restaurant is asked for its look before the first screen: no old look, then a switch', () async {
    // Remembered from last time: ticket. Meanwhile the restaurant changed to green.
    SharedPreferences.setMockInitialValues({AppThemeController.restaurantPrefsKey: 'ticket', 'selected_restaurant_id': 'm2'});
    await AppThemeController.load();
    expect(AppPalette.current.id, 'ticket');
    var calls = 0;
    Future<List<Restaurant>> list() async {
      calls++;
      return const [Restaurant(id: 'm1', name: '다른 식당', appTheme: 'dark'), Restaurant(id: 'm2', name: '그린잇', appTheme: 'green')];
    }

    await syncRestaurantLook(list);
    expect(AppPalette.current.id, 'green');                 // the look of the restaurant the customer picked (m2), not the first one
    expect((await SharedPreferences.getInstance()).getString(AppThemeController.restaurantPrefsKey), 'green');

    // A failed or slow answer keeps the remembered look and never throws.
    await syncRestaurantLook(() async => throw Exception('offline'));
    expect(AppPalette.current.id, 'green');
    await syncRestaurantLook(() => Future<List<Restaurant>>.delayed(const Duration(seconds: 5), () => const []), timeout: const Duration(milliseconds: 20));
    expect(AppPalette.current.id, 'green');
    await syncRestaurantLook(() async => const []);         // an account without a restaurant list
    expect(AppPalette.current.id, 'green');

    // A customer with an own pick is not asked for at all.
    await AppThemeController.select(AppPalette.lemon);
    calls = 0;
    await syncRestaurantLook(list);
    expect(calls, 0);
    expect(AppPalette.current.id, 'lemon');
  });

  testWidgets('the home screen takes the look of the restaurant it loads while on 선택 안 함', (tester) async {
    SharedPreferences.setMockInitialValues({});
    await AppThemeController.load();
    await tester.binding.setSurfaceSize(const Size(360, 760));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    var loads = 0;
    Future<List<Restaurant>> restaurants() async {
      loads++;
      return const [Restaurant(id: 'm1', name: '그린잇', appTheme: 'ticket')];
    }

    await tester.pumpWidget(ValueListenableBuilder<AppPalette>(
      valueListenable: AppThemeController.active,
      builder: (context, palette, _) => KeyedSubtree(
        key: ValueKey(palette.id),
        child: MaterialApp(home: _home(restaurants: restaurants)),
      ),
    ));
    await tester.pumpAndSettle();
    expect(AppPalette.current.id, 'ticket');
    expect(tester.widget<Scaffold>(find.byType(Scaffold).first).backgroundColor, AppPalette.ticket.bg);
    // Rebuilt once in the new look, which loads the list a second time; the same answer changes nothing more.
    expect(loads, 2);
    await tester.tap(find.text('내정보').last);
    await tester.pumpAndSettle();
    expect(find.text('선택 안 함'), findsOneWidget);
    expect(tester.takeException(), isNull);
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
    expect(find.byKey(const ValueKey('theme-option-auto')), findsOneWidget);
    expect(find.textContaining('식당이 정한 테마를 따라요'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('theme-option-green')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('theme-picker')), findsNothing);
    expect(AppPalette.current.id, 'green');
    expect((await SharedPreferences.getInstance()).getString(AppThemeController.prefsKey), 'green');
    // The app was rebuilt from the top in the new look: back on the home tab, drawn in its colours.
    final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).first);
    expect(scaffold.backgroundColor, AppPalette.green.bg);

    // Back to 선택 안 함: the restaurant chose nothing here, so the default look.
    await tester.tap(find.text('내정보').last);
    await tester.pumpAndSettle();
    expect(find.text('화이트 그린'), findsOneWidget);
    await tester.tap(find.text('화면 테마'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const ValueKey('theme-option-auto')));
    await tester.tap(find.byKey(const ValueKey('theme-option-auto')));
    await tester.pumpAndSettle();
    expect(AppThemeController.followsRestaurant, isTrue);
    expect(AppPalette.current.id, 'sunny');
    expect((await SharedPreferences.getInstance()).getString(AppThemeController.prefsKey), isNull);
    expect(tester.takeException(), isNull);
  });

  for (final palette in AppPalette.all.where((p) => !p.isDark)) {
    testWidgets('home in the ${palette.id} look at 360 wide and text scale 1.3', (tester) async {
      AppThemeController.pin(palette);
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
