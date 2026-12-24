import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/bright_screen.dart';
import 'package:greeneatgo_customer/screens/member_qr_screen.dart';

void main() {
  late List<String> calls;

  setUp(() {
    calls = [];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ScreenLight.channel, (call) async {
      calls.add(call.method);
      return null;
    });
  });
  tearDown(() => TestDefaultBinaryMessengerBinding
      .instance.defaultBinaryMessenger
      .setMockMethodCallHandler(ScreenLight.channel, null));

  Widget qr(Future<int?> Function() balance, {Key? key}) => MemberQrScreen(
        key: key,
        loadCode: (_) async => {
          'code': '81${'0' * 79}',
          'expires_at': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 60,
          'ttl': 60,
        },
        readBalance: balance,
        pollInterval: const Duration(seconds: 1),
      );

  testWidgets('bright while the QR is shown, back to normal once it is used',
      (tester) async {
    var balance = 2;
    await tester.pumpWidget(MaterialApp(home: qr(() async => balance)));
    await tester.pump(const Duration(milliseconds: 600));
    expect(calls, ['hold']);
    balance = 1;
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(milliseconds: 500));
    }
    expect(calls, ['hold', 'release']);
    await tester.pumpWidget(const SizedBox());
    expect(calls, ['hold', 'release']);
  });

  testWidgets('leaving, covering or backgrounding the screen puts it back',
      (tester) async {
    final nav = GlobalKey<NavigatorState>();
    await tester.pumpWidget(
        MaterialApp(navigatorKey: nav, home: qr(() async => 1)));
    await tester.pump();
    nav.currentState!.push(
        MaterialPageRoute<void>(builder: (_) => const Text('camera')));
    await tester.pump(const Duration(milliseconds: 500));
    expect(calls, ['hold', 'release']);
    nav.currentState!.pop();
    await tester.pump(const Duration(milliseconds: 500));
    expect(calls, ['hold', 'release', 'hold']);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    expect(calls.last, 'release');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    expect(calls.last, 'hold');

    await tester.pumpWidget(const SizedBox());
    expect(calls.last, 'release');
    expect(calls.length, 6);
  });

  testWidgets('switching to another QR stays bright', (tester) async {
    await tester.pumpWidget(MaterialApp(
        home: qr(() async => 1, key: const ValueKey('company'))));
    await tester.pump();
    await tester.pumpWidget(MaterialApp(
        home: qr(() async => 1, key: const ValueKey('personal'))));
    await tester.pump();
    expect(calls, ['hold']);
    await tester.pumpWidget(const SizedBox());
    expect(calls, ['hold', 'release']);
  });

  testWidgets('a phone without the handler still shows the QR', (tester) async {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(ScreenLight.channel, null);
    await tester.pumpWidget(MaterialApp(home: qr(() async => 1)));
    await tester.pump();
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(find.byKey(const ValueKey('member-qr-image')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
