import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/company_meal.dart';
import 'package:greeneatgo_customer/screens/user_dashboard_shell.dart';
import 'package:greeneatgo_customer/subsidy_check.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<void> _noop() async {}

/// SUBSIDY_SHOT: also draw the screen for a look.
Future<void> _picture(WidgetTester tester) async {
  final path = Platform.environment['SUBSIDY_SHOT'];
  if (path == null) return;
  final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(const Key('shot')));
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 2);
    File(path).writeAsBytesSync((await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List());
  });
}

Widget _home(Future<bool> subsidized) => RepaintBoundary(key: const Key('shot'), child: MaterialApp(
      theme: ThemeData(fontFamily: 'Pretendard'),
      home: UserDashboardShell(
        data: const {
          'display_name': '홍길동', 'role': 'employee', 'account_type': 'ledger', 'company': {'name': '가나전자'},
          'voucher_balance': null, 'personal_voucher_balance': 0, 'subsidized_voucher_balance': 7,
          'month_used': 0, 'recent_transactions': [], 'voucher_use_history': [],
        },
        couponCountFuture: Future.value(0),
        pointBalance: 0,
        subsidizedFuture: subsidized,
        onRefresh: _noop, onScanQr: _noop, onBuyVoucher: _noop, onCoupons: _noop, onEvents: _noop,
        onOpenSettings: _noop, onOpenInviteCode: _noop, onAnnouncements: _noop, onReviews: _noop,
        onTerms: _noop, onPrivacy: _noop, onSignOut: _noop, pendingBanner: null,
      ),
    ));

void main() {
  setUp(() => SharedPreferences.setMockInitialValues({}));
  setUpAll(() async {
    final loader = FontLoader('Pretendard')
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Regular.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Bold.otf'));
    await loader.load();
  });

  SubsidyCheck check(Future<bool> Function() ask, {String key = 'k'}) =>
      SubsidyCheck(ask: ask, memoryKey: key, retryDelays: const [Duration.zero, Duration.zero]);

  test('one lost request is asked again', () async {
    var calls = 0;
    final c = check(() async => ++calls == 1 ? throw Exception('offline') : true);
    expect(await c.load(), isTrue);
    expect(calls, 2);
  });

  test('a failure is never kept as "no": the next refresh gets the answer', () async {
    var online = false;
    final c = check(() async => online ? true : throw Exception('offline'));
    await expectLater(c.load(), throwsException);
    expect(c.known, isNull);
    online = true;
    expect(await c.load(), isTrue);
    expect(c.known, isTrue);
  });

  test('offline later: the known answer stands, also after a restart, for this company only', () async {
    var online = true;
    Future<bool> ask() async => online ? true : throw Exception('offline');
    final c = check(ask);
    await c.load();
    await Future<void>.delayed(Duration.zero);
    online = false;
    expect(await c.load(), isTrue);
    final restarted = check(ask);
    expect(await restarted.load(), isTrue);
    expect(restarted.known, isNull, reason: 'remembered, so it is asked again when the app comes back');
    await expectLater(check(ask, key: 'other company').load(), throwsException);
  });

  test('two callers share one question', () async {
    var calls = 0;
    final c = check(() async { calls++; return false; });
    await Future.wait([c.load(), c.load()]);
    expect(calls, 1);
  });

  testWidgets('home: unknown shows a dash and how to retry, then the real count', (tester) async {
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(_home(Future<bool>.error(Exception('offline'))..ignore()));
    await tester.pump();
    await tester.pump();
    expect(find.byType(LedgerMealCard), findsNothing);
    expect(find.textContaining('식권 수를 불러오지 못했어요'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await _picture(tester);
    await tester.pumpWidget(_home(Future.value(true)));
    await tester.pump();
    await tester.pump();
    expect(
        find.descendant(of: find.byKey(const ValueKey('ticket-balance-digit-0')), matching: find.text('7')),
        findsWidgets);
    expect(find.textContaining('불러오지 못했어요'), findsNothing);
    await tester.pumpWidget(_home(Future.value(false)));
    await tester.pump();
    await tester.pump();
    expect(find.byType(LedgerMealCard), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
