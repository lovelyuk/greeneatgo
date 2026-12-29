import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/main.dart';
import 'package:greeneatgo_customer/pending_payment.dart';

void main() {
  test('an open checkout is known until every checkout screen is gone', () {
    final a = Object(), b = Object();
    expect(OpenCheckout.isOpen, isFalse);
    OpenCheckout.opened(a);
    OpenCheckout.opened(a);
    OpenCheckout.opened(b);
    OpenCheckout.closed(a);
    expect(OpenCheckout.isOpen, isTrue);
    OpenCheckout.closed(b);
    OpenCheckout.closed(b);
    expect(OpenCheckout.isOpen, isFalse);
  });

  test('back asks first only while money may be moving', () {
    bool ask({
      bool started = true,
      bool completed = false,
      bool terminated = false,
      bool pending = false,
      bool error = false,
    }) =>
        shouldAskBeforeLeavingCheckout(
          checkoutStarted: started,
          completed: completed,
          terminated: terminated,
          approvalPending: pending,
          showsError: error,
        );

    expect(ask(), isTrue, reason: 'the provider page is on screen');
    expect(ask(pending: true, error: true), isTrue,
        reason: 'waiting for the approval');
    expect(ask(started: false), isFalse, reason: 'order not opened yet');
    expect(ask(completed: true), isFalse);
    expect(ask(terminated: true, error: true), isFalse,
        reason: 'canceled on the provider page');
    expect(ask(error: true), isFalse, reason: 'could not start');
  });

  testWidgets('leave question: stay, leave and a tap outside', (tester) async {
    late BuildContext context;
    await tester.pumpWidget(MaterialApp(home: Builder(builder: (c) {
      context = c;
      return const Scaffold();
    })));

    var answer = showLeaveCheckoutDialog(context);
    await tester.pumpAndSettle();
    expect(find.text('결제를 그만할까요?'), findsOneWidget);
    expect(find.textContaining('이체를 진행 중이라면 나가지 마세요.'), findsOneWidget);
    await tester.tap(find.text('계속 결제하기'));
    await tester.pumpAndSettle();
    expect(await answer, isFalse);

    answer = showLeaveCheckoutDialog(context);
    await tester.pumpAndSettle();
    await tester.tap(find.text('나가기'));
    await tester.pumpAndSettle();
    expect(await answer, isTrue);

    answer = showLeaveCheckoutDialog(context);
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    expect(await answer, isFalse, reason: 'only 나가기 leaves');
  });

  testWidgets('both answers sit side by side, also on a small phone with big text',
      (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 640));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    late BuildContext context;
    await tester.pumpWidget(MaterialApp(
      builder: (c, child) => MediaQuery(
          data: MediaQuery.of(c)
              .copyWith(textScaler: const TextScaler.linear(1.5)),
          child: child!),
      home: Builder(builder: (c) {
        context = c;
        return const Scaffold();
      }),
    ));
    showLeaveCheckoutDialog(context);
    await tester.pumpAndSettle();
    final leave =
        tester.getRect(find.byKey(const ValueKey('leave-checkout-leave')));
    final stay =
        tester.getRect(find.byKey(const ValueKey('leave-checkout-stay')));
    expect(leave.center.dy, stay.center.dy);
    expect(leave.right, lessThan(stay.left));
    expect(stay.width, greaterThan(leave.width));
    expect(tester.takeException(), isNull);
  });
}
