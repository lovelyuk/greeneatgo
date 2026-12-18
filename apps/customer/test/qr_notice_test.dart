import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/company_meal.dart';
import 'package:greeneatgo_customer/main.dart' show LedgerPayChoiceScreen;
import 'package:greeneatgo_customer/screens/qr_notice.dart';

class _FakeUser implements User {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

CompanyMealStatus _status(Map<String, dynamic> meal) =>
    CompanyMealStatus.fromMe({'company_meal': meal})!;

// Wednesday 2026-11-25 12:00 KST.
final _noonKst = DateTime.utc(2026, 11, 25, 3);

const _lunchOnly = {
  'windows': [
    {'name': '중식', 'start': '11:30', 'end': '13:30'}
  ],
  'weekend_allowed': true,
};
const _limitReached = {
  'limit_block': {'code': 'MONTHLY_LIMIT', 'message': '이번 달 회사 한도를 모두 사용했어요'},
  'windows': [],
  'weekend_allowed': true,
};

void main() {
  setUpAll(() async {
    final loader = FontLoader('Pretendard')
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Regular.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-SemiBold.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Bold.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-ExtraBold.otf'));
    await loader.load();
    final icons = FontLoader('MaterialIcons')
      ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });

  Future<void> pump(WidgetTester tester, Widget home) async {
    await tester.binding.setSurfaceSize(const Size(360, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: ThemeData(fontFamily: 'Pretendard', brightness: Brightness.dark),
      home: home,
    ));
    await tester.pump();
    await tester.pump();
  }

  Widget ledger({
    required Map<String, dynamic> meal,
    required int personal,
    DateTime? now,
    Future<void> Function()? onBuy,
    Future<Map<String, dynamic>> Function()? loadMe,
  }) =>
      LedgerPayChoiceScreen(
        session: _FakeUser(),
        personalBalance: personal,
        subsidizedFuture: Future.value(false),
        onBuyVoucher: onBuy ?? () async {},
        onClose: () {},
        companyMeal: _status(meal),
        now: () => now ?? _noonKst,
        loadMe: loadMe ??
            () async =>
                {'company_meal': meal, 'personal_voucher_balance': personal},
        loadCompanyCode: (_) async => {
          'code': '81${'7' * 79}',
          'expires_at': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 60,
          'ttl': 60,
        },
        readCompanyUsage: () async => 0,
      );

  testWidgets('company cannot pay, own vouchers held: the reason, and a button to use my own',
      (tester) async {
    // 19:40 KST: outside the lunch window.
    await pump(tester,
        ledger(meal: _lunchOnly, personal: 3, now: DateTime.utc(2026, 11, 25, 10, 40)));
    expect(find.byKey(const ValueKey('company-blocked-notice')), findsOneWidget);
    expect(find.text('지금은 회사 식대를 쓸 수 없어요'), findsOneWidget);
    expect(find.text('사용 시간 · 중식\u00A011:30~13:30'), findsOneWidget);
    expect(find.text('사용 시간이 되면 이 자리에 QR이 나와요.'), findsOneWidget);
    expect(find.text('3장 보유'), findsOneWidget);
    // Nothing was switched for the holder, and no QR of any kind is made.
    expect(find.byKey(const ValueKey('ledger-personal-qr')), findsNothing);
    expect(find.byKey(const ValueKey('ledger-company-qr')), findsNothing);
    expect(find.byKey(const ValueKey('member-qr-image')), findsNothing);
    await expectLater(find.byType(MaterialApp),
        matchesGoldenFile('goldens/qr_notice_company_held_360.png'));

    await tester.tap(find.byKey(const ValueKey('pay-with-personal-voucher')));
    await tester.pump();
    expect(find.byKey(const ValueKey('ledger-personal-qr')), findsOneWidget);
    // On 내 식권 the reason stays as the small line under the choice.
    expect(find.byKey(const ValueKey('pay-source-company-blocked')), findsOneWidget);
    // Back on 회사 장부: the notice again, not a QR.
    await tester.tap(find.byKey(const ValueKey('pay-source-company')));
    await tester.pump();
    expect(find.byKey(const ValueKey('company-blocked-notice')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('company cannot pay, no own vouchers: buy, then pay with what was bought',
      (tester) async {
    var bought = 0;
    await pump(
        tester,
        ledger(
          meal: _limitReached,
          personal: 0,
          onBuy: () async => bought = 2,
          loadMe: () async => {
            'company_meal': _limitReached,
            'personal_voucher_balance': bought,
          },
        ));
    expect(find.byKey(const ValueKey('company-blocked-notice')), findsOneWidget);
    expect(find.text('이번 달 회사 한도를 모두 사용했어요'), findsOneWidget);
    expect(find.text('내 식권을 사 두면 지금 바로 결제할 수 있어요.'), findsOneWidget);
    expect(find.byKey(const ValueKey('pay-with-personal-voucher')), findsNothing);
    await expectLater(find.byType(MaterialApp),
        matchesGoldenFile('goldens/qr_notice_company_none_360.png'));

    await tester.tap(find.byKey(const ValueKey('buy-personal-voucher')));
    await tester.pump();
    await tester.pump();
    // Still the holder's choice after buying.
    expect(find.byKey(const ValueKey('ledger-personal-qr')), findsNothing);
    expect(find.text('2장 보유'), findsOneWidget);
    expect(find.text('내 식권으로는 지금 바로 결제할 수 있어요.'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a limit reached after the home screen loaded: the fresh answer replaces the QR',
      (tester) async {
    await pump(
        tester,
        ledger(
          meal: const {'windows': [], 'weekend_allowed': true},
          personal: 0,
          loadMe: () async =>
              {'company_meal': _limitReached, 'personal_voucher_balance': 0},
        ));
    expect(find.byKey(const ValueKey('ledger-company-qr')), findsNothing);
    expect(find.byKey(const ValueKey('company-blocked-notice')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the fresh answer cannot be read: what the home screen knew stays',
      (tester) async {
    await pump(
        tester,
        ledger(
          meal: const {'windows': [], 'weekend_allowed': true},
          personal: 0,
          loadMe: () async => throw Exception('offline'),
        ));
    expect(find.byKey(const ValueKey('ledger-company-qr')), findsOneWidget);
    expect(find.byKey(const ValueKey('member-qr-image')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('subsidized employee with no vouchers: the notice, and the QR once bought',
      (tester) async {
    var held = 0;
    await pump(
        tester,
        LedgerPayChoiceScreen(
          session: _FakeUser(),
          personalBalance: 0,
          subsidizedBalance: 0,
          subsidizedFuture: Future.value(true),
          onBuyVoucher: () async => held = 2,
          onClose: () {},
          loadMe: () async => {'subsidized_voucher_balance': held},
          loadCompanyCode: (_) async => {
            'code': '81${'7' * 79}',
            'expires_at': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 60,
            'ttl': 60,
          },
          readCompanyUsage: () async => held,
        ));
    expect(find.byKey(const ValueKey('no-voucher-notice')), findsOneWidget);
    expect(find.text('식권이 없어요'), findsOneWidget);
    expect(find.byKey(const ValueKey('member-qr-image')), findsNothing);
    expect(find.byKey(const ValueKey('pay-source-company')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('no-voucher-buy')));
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(find.byKey(const ValueKey('subsidized-company-qr')), findsOneWidget);
    expect(find.byKey(const ValueKey('member-qr-image')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  group('VoucherQrGate', () {
    Widget gate({
      required int? initial,
      required Future<int?> Function() read,
      Future<void> Function()? onBuy,
      VoidCallback? onClose,
    }) =>
        VoucherQrGate(
          initialBalance: initial,
          readBalance: read,
          onBuy: onBuy ?? () async {},
          onClose: onClose ?? () {},
          qrBuilder: (_) => const Scaffold(
              body: Text('QR', key: ValueKey('the-qr'))),
        );

    testWidgets('no vouchers: notice with buy and home; the QR after a purchase',
        (tester) async {
      var held = 0, closed = 0;
      await pump(
          tester,
          gate(
            initial: 0,
            read: () async => held,
            onBuy: () async => held = 1,
            onClose: () => closed++,
          ));
      expect(find.byKey(const ValueKey('no-voucher-notice')), findsOneWidget);
      expect(find.text('식권을 구매하면 이 자리에 QR이 나와요.'), findsOneWidget);
      expect(find.byKey(const ValueKey('the-qr')), findsNothing);
      final buy = tester
          .widget<FilledButton>(find.byKey(const ValueKey('no-voucher-buy')));
      expect(buy.style?.backgroundColor?.resolve({}), const Color(0xFF2C5FFF));
      await expectLater(find.byType(MaterialApp),
          matchesGoldenFile('goldens/qr_notice_no_voucher_360.png'));

      await tester.tap(find.byKey(const ValueKey('qr-notice-home')));
      expect(closed, 1);
      await tester.tap(find.byKey(const ValueKey('no-voucher-buy')));
      await tester.pump();
      await tester.pump();
      expect(find.byKey(const ValueKey('the-qr')), findsOneWidget);
    });

    testWidgets('the home screen said 2 but they are gone: the notice',
        (tester) async {
      await pump(tester, gate(initial: 2, read: () async => 0));
      expect(find.byKey(const ValueKey('no-voucher-notice')), findsOneWidget);
    });

    testWidgets('vouchers held, or the balance cannot be read: the QR',
        (tester) async {
      await pump(tester, gate(initial: 2, read: () async => 2));
      expect(find.byKey(const ValueKey('the-qr')), findsOneWidget);
      await pump(tester, gate(initial: null, read: () async => throw Exception('offline')));
      expect(find.byKey(const ValueKey('the-qr')), findsOneWidget);
    });
  });
}
