import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/screens/purchase_receipt.dart';
import 'package:greeneatgo_customer/screens/user_dashboard_shell.dart';

Map<String, dynamic> _receipt({Map<String, dynamic>? refund, String method = 'CARD', String slipTitle = '카드 매출전표'}) => {
      'summary': {'order_id': 'GE-V-1', 'product_name': '11장 식권', 'merchant_name': '가산 한식뷔페', 'amount': 80000, 'status': refund == null ? 'done' : 'refunded'},
      'completion': {
        'order_id': 'GE-V-1',
        'amount': 80000,
        'payment': {
          'method': method,
          'method_label': method == 'KAKAOPAY' ? '카카오페이' : '카드',
          'approved_at': '2026-11-19T03:08:00+00:00',
          'transaction_id': 'DAOU123',
          'issuer_name': '신한카드',
          'masked_card_number': '5107-37**-****-8900',
          'authorization_number': '30011223',
        },
        'receipts': {'sales_slip_url': 'https://agent.kiwoompay.co.kr/common/slip?x=1', 'cash_receipt_url': null},
      },
      'receipt': {'lookup': {'date': '2026-11-19', 'amount': 80000, 'number': '30011223', 'number_type': 'approval'}},
      'slip_title': slipTitle,
      'refund': refund,
    };

Future<void> _pump(WidgetTester tester, Widget child) async {
  tester.view.physicalSize = const Size(780, 1688);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: child));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('receipt shows the paid order, opens the slip and offers the lookup values', (tester) async {
    final opened = <String>[];
    await _pump(tester, PurchaseReceiptScreen(load: () async => _receipt(), onOpenReceipt: (_, title, url) => opened.add('$title|$url')));
    expect(find.text('결제 영수증'), findsOneWidget);
    expect(find.text('11장 식권'), findsOneWidget);
    expect(find.text('가산 한식뷔페'), findsOneWidget);
    expect(find.text('80,000원'), findsOneWidget);
    expect(find.text('30011223'), findsOneWidget);
    expect(find.byKey(const ValueKey('payment-done-check')), findsNothing);
    expect(find.byKey(const ValueKey('purchase-receipt-refund')), findsNothing);
    await tester.tap(find.byKey(const ValueKey('payment-sales-slip-button')));
    expect(opened, ['카드 매출전표|https://agent.kiwoompay.co.kr/common/slip?x=1']);
    expect(find.textContaining('결제일 2026-11-19'), findsOneWidget);

    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String;
      return null;
    });
    await tester.ensureVisible(find.byKey(const ValueKey('purchase-receipt-copy')));
    await tester.tap(find.byKey(const ValueKey('purchase-receipt-copy')));
    await tester.pump();
    expect(copied, '30011223');
    expect(find.text('승인번호를 복사했어요'), findsOneWidget);
  });

  testWidgets('KakaoPay slip is offered under the server name and a refund is shown', (tester) async {
    await _pump(
        tester,
        PurchaseReceiptScreen(
            load: () async => _receipt(
                method: 'KAKAOPAY',
                slipTitle: '카카오페이 매출전표',
                refund: {'status': 'completed', 'refund_amount': 80000, 'completed_at': '2026-11-20T00:10:00+00:00'})));
    expect(find.text('카카오페이 매출전표 보기'), findsOneWidget);
    expect(find.text('환불 완료된 결제예요'), findsOneWidget);
    expect(find.textContaining('80,000원 ·'), findsOneWidget);
  });

  testWidgets('load failure offers a retry that loads again', (tester) async {
    var calls = 0;
    await _pump(tester, PurchaseReceiptScreen(load: () async {
      calls++;
      if (calls == 1) throw Exception('영수증을 불러오지 못했어요');
      return _receipt();
    }));
    expect(find.text('영수증을 불러오지 못했어요'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('purchase-receipt-retry')));
    await tester.pumpAndSettle();
    expect(calls, 2);
    expect(find.text('11장 식권'), findsOneWidget);
  });

  testWidgets('내역 tab: 구매 segment lists orders, filters by restaurant, opens the receipt', (tester) async {
    final opened = <String>[];
    Future<void> noop() async {}
    await _pump(
        tester,
        UserDashboardShell(
          data: {
            'display_name': '김구매', 'role': 'customer', 'account_type': 'voucher', 'voucher_balance': 3,
            'voucher_use_history': [
              // 사용 목록은 고른 달(처음엔 이번 달)만 보여 준다.
              {'id': 1, 'amount': 8000, 'kind': 'voucher_use', 'title': '식권 사용', 'merchant_name': '가산 한식뷔페', 'created_at': DateTime.now().toUtc().toIso8601String()},
            ],
          },
          onRefresh: noop, onScanQr: noop, onBuyVoucher: noop, onCoupons: noop, onEvents: noop, onOpenSettings: noop,
          onOpenInviteCode: noop, onAnnouncements: noop, onReviews: noop, onTerms: noop, onPrivacy: noop, onSignOut: noop,
          pendingBanner: null,
          purchaseHistoryLoader: () async => [
            {'order_id': 'GE-V-2', 'product_name': '11장 식권', 'merchant_name': '가산 한식뷔페', 'amount': 80000, 'status': 'done', 'method_label': '카드', 'approved_at': '2026-11-19T03:08:00+00:00'},
            {'order_id': 'GE-V-1', 'product_name': '1장 식권', 'merchant_name': '디지털 국수집', 'amount': 7500, 'status': 'refunded', 'method_label': '네이버페이', 'approved_at': '2026-11-18T03:08:00+00:00'},
          ],
          onOpenPurchase: (purchase) async => opened.add('${purchase['order_id']}'),
        ));
    await tester.tap(find.text('내역'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('history-segment-usage')), findsOneWidget);
    // 사용 list carries the restaurant chip row.
    expect(find.byKey(const ValueKey('history-merchant-chips')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('history-segment-purchases')));
    await tester.pumpAndSettle();
    expect(find.text('11장 식권'), findsOneWidget);
    expect(find.text('환불 완료'), findsOneWidget);
    await tester.tap(find.widgetWithText(InkWell, '디지털 국수집').first);
    await tester.pumpAndSettle();
    expect(find.text('11장 식권'), findsNothing);
    expect(find.text('1장 식권'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('purchase-row-GE-V-1')));
    await tester.pumpAndSettle();
    expect(opened, ['GE-V-1']);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('내역 tab: 사용 list shows only the chosen month; arrows move months, not past this month', (tester) async {
    Future<void> noop() async {}
    final now = DateTime.now();
    final lastMonth = DateTime(now.year, now.month - 1, 10, 12);
    await _pump(
        tester,
        UserDashboardShell(
          data: {
            'display_name': '김구매', 'role': 'customer', 'account_type': 'voucher', 'voucher_balance': 3,
            'voucher_use_history': [
              {'id': 1, 'amount': 8000, 'kind': 'voucher_use', 'title': '이번 달 식사', 'merchant_name': '가산 한식뷔페', 'created_at': now.toUtc().toIso8601String()},
              {'id': 2, 'amount': 8000, 'kind': 'voucher_use', 'title': '지난 달 식사', 'merchant_name': '디지털 국수집', 'created_at': lastMonth.toUtc().toIso8601String()},
            ],
          },
          onRefresh: noop, onScanQr: noop, onBuyVoucher: noop, onCoupons: noop, onEvents: noop, onOpenSettings: noop,
          onOpenInviteCode: noop, onAnnouncements: noop, onReviews: noop, onTerms: noop, onPrivacy: noop, onSignOut: noop,
          pendingBanner: null,
        ));
    await tester.tap(find.text('내역'));
    await tester.pumpAndSettle();
    expect(find.text('${now.year}년 ${now.month}월'), findsOneWidget);
    expect(find.text('디지털 국수집'), findsNothing);
    final next = tester.widget<IconButton>(find.byKey(const ValueKey('history-month-next')));
    expect(next.onPressed, isNull);

    await tester.tap(find.byKey(const ValueKey('history-month-previous')));
    await tester.pumpAndSettle();
    final prev = DateTime(now.year, now.month - 1);
    expect(find.text('${prev.year}년 ${prev.month}월'), findsOneWidget);
    expect(find.text('디지털 국수집'), findsWidgets);
    expect(find.text('가산 한식뷔페'), findsNothing);

    await tester.tap(find.byKey(const ValueKey('history-month-previous')));
    await tester.pumpAndSettle();
    expect(find.textContaining('이용 내역이 없어요'), findsOneWidget);
  });

  testWidgets('내역 tab: summary shows only the user\'s share and marks bonus vouchers', (tester) async {
    Future<void> noop() async {}
    final now = DateTime.now().toUtc().toIso8601String();
    await _pump(
        tester,
        UserDashboardShell(
          data: {
            'display_name': '김구매', 'role': 'customer', 'account_type': 'voucher', 'voucher_balance': 3,
            'voucher_use_history': [
              {'id': 1, 'amount': 8000, 'kind': 'voucher_use', 'voucher_id': 'a', 'title': '식권 사용', 'merchant_name': '그린잇', 'created_at': now},
              {'id': 2, 'amount': 0, 'kind': 'voucher_use', 'voucher_id': 'b', 'is_bonus': true, 'title': '식권 사용', 'merchant_name': '그린잇', 'created_at': now},
            ],
          },
          onRefresh: noop, onScanQr: noop, onBuyVoucher: noop, onCoupons: noop, onEvents: noop, onOpenSettings: noop,
          onOpenInviteCode: noop, onAnnouncements: noop, onReviews: noop, onTerms: noop, onPrivacy: noop, onSignOut: noop,
          pendingBanner: null,
        ));
    await tester.tap(find.text('내역'));
    await tester.pumpAndSettle();
    expect(find.text('내 부담'), findsOneWidget);
    expect(find.text('금액'), findsNothing);
    expect(find.text('8,000원'), findsOneWidget);
    expect(find.text('-1장 (보너스)'), findsOneWidget);
  });

  testWidgets('내역 tab: company-ledger meals show 회사 장부, not an amount, and are left out of 내 부담', (tester) async {
    Future<void> noop() async {}
    final now = DateTime.now().toUtc().toIso8601String();
    await _pump(
        tester,
        UserDashboardShell(
          data: {
            'display_name': '김직원', 'role': 'employee', 'account_type': 'ledger',
            'voucher_use_history': [
              {'id': 1, 'amount': 9000, 'kind': 'spend', 'pay_source': 'company', 'title': '중식', 'merchant_name': '그린잇', 'created_at': now},
              {'id': 2, 'amount': 7000, 'kind': 'voucher_use', 'voucher_id': 's1', 'pay_source': 'company', 'title': '보조금 식권 사용', 'merchant_name': '그린잇', 'created_at': now},
            ],
          },
          onRefresh: noop, onScanQr: noop, onBuyVoucher: noop, onCoupons: noop, onEvents: noop, onOpenSettings: noop,
          onOpenInviteCode: noop, onAnnouncements: noop, onReviews: noop, onTerms: noop, onPrivacy: noop, onSignOut: noop,
          pendingBanner: null,
        ));
    await tester.tap(find.text('내역'));
    await tester.pumpAndSettle();
    expect(find.text('회사 장부'), findsOneWidget);
    expect(find.text('-9,000원'), findsNothing);
    expect(find.text('-1장'), findsOneWidget);
    expect(find.text('2건'), findsOneWidget);
    expect(find.text('7,000원'), findsOneWidget);
  });

  testWidgets('내정보 has a visible 계정 설정 · 회원 탈퇴 row that opens account settings', (tester) async {
    var opened = 0;
    Future<void> noop() async {}
    await _pump(
        tester,
        UserDashboardShell(
          data: const {'display_name': '김구매', 'role': 'customer', 'account_type': 'voucher', 'voucher_balance': 3},
          onRefresh: noop, onScanQr: noop, onBuyVoucher: noop, onCoupons: noop, onEvents: noop,
          onOpenSettings: () async => opened++,
          onOpenInviteCode: noop, onAnnouncements: noop, onReviews: noop, onTerms: noop, onPrivacy: noop, onSignOut: noop,
          pendingBanner: null,
        ));
    await tester.tap(find.text('내정보'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('계정 설정 · 회원 탈퇴'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('계정 설정 · 회원 탈퇴'));
    await tester.pumpAndSettle();
    expect(opened, 1);
  });
}
