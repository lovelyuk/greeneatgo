import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/main.dart' show BrandLoadingScreen;

void main() {
  setUpAll(() async {
    final loader = FontLoader('Pretendard')
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Regular.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-SemiBold.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-Bold.otf'))
      ..addFont(rootBundle.load('assets/fonts/Pretendard-ExtraBold.otf'));
    await loader.load();
    final poster = FontLoader('PretendardPoster')
      ..addFont(rootBundle.load('assets/fonts/PretendardPoster-Black.otf'));
    await poster.load();
  });

  for (final (name, size) in [
    ('360x780', const Size(360, 780)),
    ('360x640', const Size(360, 640)),
  ]) {
    testWidgets('start screen poster at $name', (tester) async {
      await tester.binding.setSurfaceSize(size);
      addTearDown(() => tester.binding.setSurfaceSize(null));
      await tester.pumpWidget(const MaterialApp(
          debugShowCheckedModeBanner: false, home: BrandLoadingScreen()));
      for (final asset in [
        'assets/brand/bapdaeri_logo.png',
        'assets/brand/splash_stroke.png',
        'assets/brand/splash_bowl.png',
      ]) {
        await tester.runAsync(() => precacheImage(
            AssetImage(asset), tester.element(find.byType(BrandLoadingScreen))));
      }
      await tester.pump();
      expect(tester.takeException(), isNull);
      await expectLater(find.byType(MaterialApp),
          matchesGoldenFile('goldens/brand_loading_$name.png'));
    });
  }
}
