import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:greeneatgo_customer/main.dart';

// App Store Guideline 1.2: every review written by someone else can be
// reported and its author blocked; the user's own review has no such menu.
void main() {
  testWidgets('others\' reviews have 신고하기 / 이 사용자 차단; own review does not',
      (tester) async {
    final reported = <String>[];
    final blocked = <String>[];
    await tester.pumpWidget(MaterialApp(
      home: CommunityContent(
        reviews: true,
        loading: false,
        data: const {
          'items': [
            {
              'id': 'other',
              'author_name': '홍*동님',
              'rating': 1,
              'content': '별로',
              'status': 'visible',
              'is_own': false,
              'created_at': '2026-12-01T03:00:00+00:00'
            },
            {
              'id': 'mine',
              'author_name': '김*님',
              'rating': 5,
              'content': '맛있어요',
              'status': 'visible',
              'is_own': true,
              'created_at': '2026-12-01T03:00:00+00:00'
            },
          ],
          'average_rating': 3.0,
          'review_count': 2,
        },
        reviewable: const [],
        onTabChanged: (_) {},
        onRefresh: () async {},
        onWrite: (_) {},
        onReport: (item) => reported.add(item['id'].toString()),
        onBlock: (item) => blocked.add(item['id'].toString()),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('review-menu-other')), findsOneWidget);
    expect(find.byKey(const ValueKey('review-menu-mine')), findsNothing);

    await tester.tap(find.byKey(const ValueKey('review-menu-other')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('신고하기'));
    await tester.pumpAndSettle();
    expect(reported, ['other']);

    await tester.tap(find.byKey(const ValueKey('review-menu-other')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('이 사용자 차단'));
    await tester.pumpAndSettle();
    expect(blocked, ['other']);
  });
}
