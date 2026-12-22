import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/main.dart';
import 'package:greeneatgo_customer/theme/app_colors.dart';
import 'package:greeneatgo_customer/theme/app_theme_controller.dart';
import 'package:greeneatgo_customer/widgets/menu_photos.dart';

// Today's buffet menu photos: several per menu, swiped sideways on the home card,
// and shown whole (never cropped) in the full-screen viewer.

final _photos = <String, MemoryImage>{};

Future<void> _makePhotos(WidgetTester tester) async {
  if (_photos.isNotEmpty) return;
  await tester.runAsync(() async {
    // a: wide, b: tall, c: square — a different colour each.
    for (final (name, w, h, color) in [
      ('a', 160, 90, const Color(0xFFB5432E)),
      ('b', 90, 160, const Color(0xFF2E6FB5)),
      ('c', 100, 100, const Color(0xFF3C8F4A)),
    ]) {
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawRect(
          Rect.fromLTWH(0, 0, w.toDouble(), h.toDouble()),
          Paint()..color = color);
      final image = await recorder.endRecording().toImage(w, h);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      _photos['https://img.example/$name.jpg'] =
          MemoryImage(Uint8List.view(bytes!.buffer));
    }
  });
}

ImageProvider _load(String url) =>
    _photos[url] ?? MemoryImage(Uint8List.fromList(const [0, 1, 2]));

const _a = 'https://img.example/a.jpg';
const _b = 'https://img.example/b.jpg';
const _c = 'https://img.example/c.jpg';

Future<void> _show(WidgetTester tester, List<String> urls,
    {String? single}) async {
  await _makePhotos(tester);
  defaultMenuPhotoProvider = _load;
  addTearDown(() => defaultMenuPhotoProvider = NetworkImage.new);
  tester.view.physicalSize = const Size(360, 740);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(
    home: Scaffold(
      backgroundColor: AppColors.bg,
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: todayMenuCardForTest(TodayMenu(
            title: '오늘 뷔페 메뉴',
            menuText: '불고기 · 잡채',
            imageUrl: single,
            imageUrls: urls)),
      ),
    ),
  ));
  await tester.runAsync(() async {
    for (final element in find.byType(Image).evaluate()) {
      await precacheImage((element.widget as Image).image, element,
          onError: (_, __) {});
    }
  });
  await tester.pumpAndSettle();
}

Finder get _viewer => find.byKey(const ValueKey('menu-photo-viewer'));
String _text(String key) =>
    (find.byKey(ValueKey(key)).evaluate().single.widget as Text).data!;

void main() {
  setUp(() => AppThemeController.pin(AppPalette.sunny));

  test('a menu reads every photo, and one photo from a server that knows only one', () {
    final many = TodayMenu.fromJson({
      'title': 't',
      'menu_text': 'm',
      'image_url': _a,
      'image_urls': [_a, _b, _c]
    });
    expect(many.imageUrls, [_a, _b, _c]);
    expect(TodayMenu.fromJson({'image_url': _a}).imageUrls, [_a]);
    expect(TodayMenu.fromJson({'image_url': _a, 'image_urls': []}).imageUrls,
        [_a]);
    expect(TodayMenu.fromJson({'image_url': null}).imageUrls, isEmpty);
    expect(TodayMenu.fromJson({'image_urls': ' '}).imageUrls, isEmpty);
    expect(menuPhotoUrls([_a, ' ', _a, null, 3, _b]), [_a, _b]);
    expect(
        menuPhotoUrls([for (var i = 0; i < 9; i++) 'https://img.example/$i'])
            .length,
        5);
  });

  testWidgets('one photo: 4:3, no counter and no dots, a tap opens it whole',
      (tester) async {
    await _show(tester, const [], single: _a);
    final box = tester.getSize(find.byKey(const ValueKey('menu-photo-pages')));
    expect(box.width / box.height, closeTo(4 / 3, .01));
    expect(box.height, greaterThan(200)); // was a fixed 130
    expect(find.byKey(const ValueKey('menu-photo-count')), findsNothing);
    expect(find.byType(AnimatedContainer), findsNothing);

    await tester.tap(find.byKey(const ValueKey('menu-photo-open')));
    await tester.pumpAndSettle();
    expect(_viewer, findsOneWidget);
    expect(_text('menu-photo-viewer-count'), '');
    final image = tester.widget<Image>(
        find.descendant(of: _viewer, matching: find.byType(Image)));
    expect(image.fit, BoxFit.contain);

    await tester.tap(find.byKey(const ValueKey('menu-photo-close')));
    await tester.pumpAndSettle();
    expect(_viewer, findsNothing);
  });

  testWidgets(
      'several photos: swipe on the card, open on that photo, swipe in the viewer, come back to the last one',
      (tester) async {
    await _show(tester, const [_a, _b, _c]);
    expect(find.text('1 / 3'), findsOneWidget);
    expect(find.byType(AnimatedContainer), findsNWidgets(3));

    await tester.drag(
        find.byKey(const ValueKey('menu-photo-pages')), const Offset(-300, 0));
    await tester.pumpAndSettle();
    expect(find.text('2 / 3'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('menu-photo-open')));
    await tester.pumpAndSettle();
    expect(_text('menu-photo-viewer-count'), '2 / 3');
    // The tall photo is shown whole: its drawn box keeps 90:160 inside the page.
    final shown = tester.widget<Image>(find
        .descendant(of: _viewer, matching: find.byType(Image))
        .first);
    expect(shown.fit, BoxFit.contain);

    await tester.drag(find.byKey(const ValueKey('menu-photo-viewer-pages')),
        const Offset(-300, 0));
    await tester.pumpAndSettle();
    expect(_text('menu-photo-viewer-count'), '3 / 3');
    await tester.drag(find.byKey(const ValueKey('menu-photo-viewer-pages')),
        const Offset(-300, 0)); // already the last one
    await tester.pumpAndSettle();
    expect(_text('menu-photo-viewer-count'), '3 / 3');

    await tester.binding.handlePopRoute(); // the phone's back button
    await tester.pumpAndSettle();
    expect(_viewer, findsNothing);
    expect(find.text('3 / 3'), findsOneWidget);
  });

  testWidgets('the viewer closes on a swipe down, and double tap zooms instead of changing photo',
      (tester) async {
    await _show(tester, const [_a, _b]);
    await tester.tap(find.byKey(const ValueKey('menu-photo-open')));
    await tester.pumpAndSettle();

    final pages = find.byKey(const ValueKey('menu-photo-viewer-pages'));
    final centre = tester.getCenter(pages);
    await tester.tapAt(centre);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(centre);
    await tester.pumpAndSettle();
    final zoom = tester.widget<InteractiveViewer>(find.byType(InteractiveViewer));
    expect(zoom.transformationController!.value.getMaxScaleOnAxis(),
        closeTo(2.5, .01));
    await tester.drag(pages, const Offset(-300, 0)); // zoomed: moves around, stays on 1 / 2
    await tester.pumpAndSettle();
    expect(_text('menu-photo-viewer-count'), '1 / 2');
    await tester.drag(pages, const Offset(0, 400)); // zoomed: does not close
    await tester.pumpAndSettle();
    expect(_viewer, findsOneWidget);

    await tester.tapAt(centre);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(centre);
    await tester.pumpAndSettle();
    await tester.drag(pages, const Offset(0, 400));
    await tester.pumpAndSettle();
    expect(_viewer, findsNothing);
  });

  testWidgets('a photo that fails to load keeps its place and says so', (tester) async {
    await _show(tester, const ['https://img.example/broken.jpg', _a]);
    expect(find.text('사진을 불러오지 못했어요'), findsOneWidget);
    expect(find.text('1 / 2'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('no photo: the card has no photo area', (tester) async {
    await _show(tester, const []);
    expect(find.byKey(const ValueKey('menu-photo-pages')), findsNothing);
    expect(find.text('불고기 · 잡채'), findsOneWidget);
  });

  for (final palette in AppPalette.all) {
    testWidgets('look ${palette.id}: card and viewer draw without overflow',
        (tester) async {
      AppThemeController.pin(palette);
      await _show(tester, const [_a, _b, _c]);
      expect(tester.takeException(), isNull);
      await tester.tap(find.byKey(const ValueKey('menu-photo-open')));
      await tester.pumpAndSettle();
      expect(_viewer, findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }
}
