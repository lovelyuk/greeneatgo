import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/main.dart';

void main() {
  testWidgets('price and payment line are never cut on a small phone',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(MaterialApp(
      builder: (c, child) => MediaQuery(
          data: MediaQuery.of(c)
              .copyWith(textScaler: const TextScaler.linear(1.5)),
          child: child!),
      home: Scaffold(
        body: VoucherProductCard(
          product: const VoucherProduct(
            id: 'x',
            name: '그린잇식권',
            voucherCount: 100,
            bonusCount: 10,
            unitPrice: 6500,
            discountRate: 0,
            salePrice: 1650000,
            totalCount: 110,
            kiwoomPayMethod: 'BANK',
            isEvent: false,
          ),
          purchaseMode: VoucherPurchaseMode.voucher,
          onBuy: () {},
        ),
      ),
    ));
    expect(tester.takeException(), isNull);
    final card = tester.getRect(find.byType(VoucherProductCard));
    for (final text in ['1,650,000원', '계좌이체 전용 · 보너스 10장']) {
      expect(tester.renderObject<RenderParagraph>(find.text(text))
          .didExceedMaxLines, isFalse);
      expect(tester.getRect(find.text(text)).right, lessThan(card.right));
    }
  });
}
