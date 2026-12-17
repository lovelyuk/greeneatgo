import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:greeneatgo_customer/main.dart';
import 'package:greeneatgo_customer/theme/app_colors.dart';

VoucherProduct _product(String id, String method, {bool event = false}) =>
    VoucherProduct(
      id: id,
      name: '식권 1장',
      voucherCount: 1,
      bonusCount: 0,
      unitPrice: 8000,
      discountRate: 0,
      salePrice: 8000,
      totalCount: 1,
      kiwoomPayMethod: method,
      isEvent: event,
    );

BoxDecoration _decoration(WidgetTester tester, String id) =>
    tester.widget<Container>(find.byKey(ValueKey('voucher-product-$id'))).decoration!
        as BoxDecoration;

void main() {
  testWidgets('bank-transfer-only products are paper tickets, 통합결제 stays blue',
      (tester) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        backgroundColor: AppColors.bg,
        body: ListView(children: [
          for (final product in [
            _product('total', 'TOTAL'),
            _product('bank', 'BANK'),
            _product('bank-event', 'BANK', event: true),
          ])
            VoucherProductCard(
                product: product,
                purchaseMode: VoucherPurchaseMode.voucher,
                onBuy: () {}),
        ]),
      ),
    ));

    final total = _decoration(tester, 'total');
    expect(total.color, isNull);
    expect((total.gradient! as LinearGradient).colors.first,
        const Color(0xFF315DDB));

    for (final id in ['bank', 'bank-event']) {
      final bank = _decoration(tester, id);
      expect(bank.color, AppColors.paper, reason: id);
      expect(bank.gradient, isNull, reason: id);
    }
    // Text on paper is dark, on blue it is white.
    final prices = tester.widgetList<Text>(find.text('8,000원')).toList();
    expect(prices[0].style!.color, Colors.white);
    expect(prices[1].style!.color, AppColors.ink);
    expect(tester.takeException(), isNull);
  });
}
