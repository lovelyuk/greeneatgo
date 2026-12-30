import 'dart:async';

import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'package:shared_preferences/shared_preferences.dart';

import '../company_meal.dart';
import '../load_error.dart';
import '../restaurants.dart';
import '../theme/app_colors.dart';
import '../theme/app_theme.dart';
import '../theme/app_theme_controller.dart';
import 'theme_picker.dart';
import '../widgets/dashboard_components.dart';

typedef AsyncAction = Future<void> Function();
typedef DashboardPageBuilder = Widget Function(VoidCallback close);
typedef PurchaseHistoryLoader = Future<List<Map<String, dynamic>>> Function();
typedef PurchaseOpener = Future<void> Function(Map<String, dynamic> purchase);
typedef RestaurantsLoader = Future<List<Restaurant>> Function();

const selectedRestaurantKey = 'selected_restaurant_id';

class UserDashboardShell extends StatefulWidget {
  const UserDashboardShell({
    super.key,
    required this.data,
    required this.onRefresh,
    required this.onScanQr,
    required this.onBuyVoucher,
    required this.onCoupons,
    required this.onEvents,
    required this.onOpenSettings,
    required this.onOpenInviteCode,
    required this.onAnnouncements,
    required this.onReviews,
    required this.onTerms,
    required this.onPrivacy,
    required this.onSignOut,
    required this.pendingBanner,
    this.todayMenuCard,
    this.partnerBanner,
    this.purchasePageBuilder,
    this.qrPageBuilder,
    this.couponCountFuture,
    this.pointBalance,
    this.onLeaveActionPage,
    this.subsidizedFuture,
    this.purchaseHistoryLoader,
    this.onOpenPurchase,
    this.restaurantsLoader,
  });

  final Map<String, dynamic> data;
  final AsyncAction onRefresh;
  final AsyncAction onScanQr;
  final AsyncAction onBuyVoucher;
  final AsyncAction onCoupons;
  final AsyncAction onEvents;
  final AsyncAction onOpenSettings;
  final AsyncAction onOpenInviteCode;
  final AsyncAction onAnnouncements;
  final AsyncAction onReviews;
  final AsyncAction onTerms;
  final AsyncAction onPrivacy;
  final AsyncAction onSignOut;
  final Widget? pendingBanner;
  final Widget? todayMenuCard;
  final Widget? partnerBanner;
  final DashboardPageBuilder? purchasePageBuilder;
  final DashboardPageBuilder? qrPageBuilder;
  final Future<int>? couponCountFuture;
  final int? pointBalance;

  /// Runs when the purchase or QR tab is left, whichever way; [onRefresh] when not given.
  final AsyncAction? onLeaveActionPage;

  /// Resolves true when the server catalog says this employee buys
  /// subsidized vouchers (purchase_mode 'subsidized'); drives the avatar.
  final Future<bool>? subsidizedFuture;

  /// 내역 → 구매: loads the buyer's paid orders; null hides the 구매 segment.
  final PurchaseHistoryLoader? purchaseHistoryLoader;

  /// Opens the receipt of one bought order.
  final PurchaseOpener? onOpenPurchase;

  /// Restaurants the buyer can use; null hides the restaurant bar and picker.
  final RestaurantsLoader? restaurantsLoader;

  @override
  State<UserDashboardShell> createState() => _UserDashboardShellState();
}

class _UserDashboardShellState extends State<UserDashboardShell> {
  int _index = 0;
  bool _actionInFlight = false;
  List<Restaurant> _restaurants = const [];
  String? _savedRestaurantId;

  Restaurant? get _restaurant =>
      pickRestaurant(_restaurants, _savedRestaurantId);

  @override
  void initState() {
    super.initState();
    unawaited(_loadRestaurants(restoreChoice: true));
  }

  @override
  void didUpdateWidget(UserDashboardShell oldWidget) {
    super.didUpdateWidget(oldWidget);
    // New account data (refresh, purchase, meal): balances per restaurant changed.
    if (!identical(oldWidget.data, widget.data)) unawaited(_loadRestaurants());
  }

  /// A failed load keeps what is shown: the bar is a convenience, never a gate.
  Future<void> _loadRestaurants({bool restoreChoice = false}) async {
    final loader = widget.restaurantsLoader;
    if (loader == null) return;
    String? saved = _savedRestaurantId;
    if (restoreChoice) {
      try {
        saved = (await SharedPreferences.getInstance())
            .getString(selectedRestaurantKey);
      } catch (_) {}
    }
    try {
      final restaurants = await loader();
      if (!mounted) return;
      setState(() {
        _restaurants = restaurants;
        _savedRestaurantId = saved;
      });
      _followRestaurantLook();
    } catch (_) {}
  }

  /// Tell the theme the look of the restaurant on screen. It changes the app only for customers
  /// whose own setting is "선택 안 함", and only when the look really differs.
  void _followRestaurantLook() {
    final restaurant = _restaurant;
    if (restaurant == null) return;
    unawaited(AppThemeController.restaurantChose(restaurant.appTheme));
  }

  Future<void> _pickRestaurant() async {
    if (_restaurants.isEmpty) return;
    final picked = await showRestaurantPicker(
      context,
      restaurants: _restaurants,
      selectedId: _restaurant?.id,
    );
    if (picked == null || !mounted) return;
    setState(() => _savedRestaurantId = picked.id);
    try {
      await (await SharedPreferences.getInstance())
          .setString(selectedRestaurantKey, picked.id);
    } catch (_) {}
    // After the choice is saved: a new look rebuilds the app, and it must come back on this restaurant.
    await AppThemeController.restaurantChose(picked.appTheme);
  }

  Future<void> _runAction(AsyncAction action) async {
    if (_actionInFlight) return;
    setState(() => _actionInFlight = true);
    try {
      await action();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('화면을 열지 못했어요. 잠시 후 다시 시도해 주세요.')),
        );
      }
    } finally {
      if (mounted) setState(() => _actionInFlight = false);
    }
  }

  Future<void> _openActionPage(
    int index,
    DashboardPageBuilder? pageBuilder,
    AsyncAction fallback,
  ) async {
    if (pageBuilder == null) {
      await _runAction(fallback);
      return;
    }
    if (mounted) setState(() => _index = index);
  }

  void _closeActionPage() {
    if (!mounted) return;
    setState(() => _index = 0);
    unawaited(_refreshAfterLeaving());
  }

  /// In the background: buttons stay usable, and a failure leaves the old numbers.
  Future<void> _refreshAfterLeaving() async {
    try {
      await (widget.onLeaveActionPage ?? widget.onRefresh)();
    } catch (_) {}
  }

  List<Map<String, dynamic>> get _transactions {
    final history = widget.data['voucher_use_history'];
    if (history is List && history.isNotEmpty) {
      return history
          .whereType<Map>()
          .map((e) => e.cast<String, dynamic>())
          .toList();
    }
    final recent = widget.data['recent_transactions'];
    if (recent is List) {
      return recent
          .whereType<Map>()
          .map((e) => e.cast<String, dynamic>())
          .toList();
    }
    return const [];
  }

  @override
  Widget build(BuildContext context) {
    final screens = [
      _HomeTab(
        data: widget.data,
        transactions: _transactions,
        pendingBanner: widget.pendingBanner,
        couponCountFuture: widget.couponCountFuture,
        pointBalance: widget.pointBalance,
        subsidizedFuture: widget.subsidizedFuture,
        onScanQr: () => _openActionPage(
          2,
          widget.qrPageBuilder,
          widget.onScanQr,
        ),
        onBuyVoucher: () => _openActionPage(
          1,
          widget.purchasePageBuilder,
          widget.onBuyVoucher,
        ),
        onHistory: () => setState(() => _index = 3),
        onProfile: () => setState(() => _index = 4),
        onCoupons: widget.onCoupons,
        onEvents: widget.onEvents,
        onAnnouncements: widget.onAnnouncements,
        onReviews: widget.onReviews,
        onRefresh: widget.onRefresh,
        todayMenuCard: widget.todayMenuCard,
        partnerBanner: widget.partnerBanner,
        restaurant: _restaurant,
        restaurants: _restaurants,
        onPickRestaurant: _pickRestaurant,
      ),
      if (_index == 1 && widget.purchasePageBuilder != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 78),
          child: widget.purchasePageBuilder!(_closeActionPage),
        )
      else
        const SizedBox.shrink(),
      if (_index == 2 && widget.qrPageBuilder != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 78),
          child: widget.qrPageBuilder!(_closeActionPage),
        )
      else
        const SizedBox.shrink(),
      _HistoryTab(
        transactions: _transactions,
        purchaseHistoryLoader: widget.purchaseHistoryLoader,
        onOpenPurchase: widget.onOpenPurchase,
      ),
      _ProfileTab(
        data: widget.data,
        subsidizedFuture: widget.subsidizedFuture,
        onOpenSettings: widget.onOpenSettings,
        onOpenInviteCode: widget.onOpenInviteCode,
        onBuyVoucher: () => _openActionPage(
          1,
          widget.purchasePageBuilder,
          widget.onBuyVoucher,
        ),
        onCoupons: widget.onCoupons,
        onAnnouncements: widget.onAnnouncements,
        onReviews: widget.onReviews,
        onTerms: widget.onTerms,
        onPrivacy: widget.onPrivacy,
        onSignOut: widget.onSignOut,
      ),
    ];
    return Theme(
      data: Theme.of(context).copyWith(
        scaffoldBackgroundColor: AppColors.bg,
        textTheme: Theme.of(context).textTheme.apply(
              fontFamily: 'Pretendard',
              bodyColor: AppColors.fg,
              displayColor: AppColors.fg,
            ),
        colorScheme: ColorScheme.dark(
          primary: AppColors.blue,
          secondary: AppColors.blueSoft,
          surface: AppColors.card,
          error: AppColors.danger,
        ),
      ),
      child: RestaurantScope(
        restaurants: _restaurants,
        selected: _restaurant,
        onPick: _pickRestaurant,
        child: PopScope(
          canPop: _index == 0,
          onPopInvokedWithResult: (didPop, _) {
            if (!didPop && _index != 0) _closeActionPage();
          },
          child: Scaffold(
            backgroundColor: AppColors.bg,
            extendBody: true,
            body: SafeArea(
              bottom: false,
              child: IndexedStack(index: _index, children: screens),
            ),
            bottomNavigationBar: Stack(
              alignment: Alignment.bottomCenter,
              children: [
                // The bar floats over the page. Below its middle nothing of the page may show:
                // otherwise list text is readable beside the phone's own navigation buttons.
                Positioned(
                  left: 0,
                  right: 0,
                  bottom: 0,
                  height: MediaQuery.viewPaddingOf(context).bottom + 14 + 32,
                  child: ColoredBox(
                      key: const ValueKey('tab-bar-backdrop'),
                      color: AppColors.bg),
                ),
                SafeArea(
              minimum: const EdgeInsets.fromLTRB(14, 0, 14, 14),
              child: AppTabBar(
                index: _index,
                onChanged: (value) async {
                  // Vouchers may have been bought or used on the tab being left.
                  if ((_index == 1 || _index == 2) && value != _index) {
                    unawaited(_refreshAfterLeaving());
                  }
                  if (value == 1) {
                    await _openActionPage(
                      1,
                      widget.purchasePageBuilder,
                      widget.onBuyVoucher,
                    );
                  } else if (value == 2) {
                    await _openActionPage(
                      2,
                      widget.qrPageBuilder,
                      widget.onScanQr,
                    );
                  } else {
                    setState(() => _index = value);
                  }
                },
              ),
            ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _HomeTab extends StatelessWidget {
  const _HomeTab({
    required this.data,
    required this.transactions,
    required this.pendingBanner,
    required this.couponCountFuture,
    required this.pointBalance,
    required this.subsidizedFuture,
    required this.onScanQr,
    required this.onBuyVoucher,
    required this.onHistory,
    required this.onProfile,
    required this.onRefresh,
    required this.todayMenuCard,
    required this.partnerBanner,
    required this.onCoupons,
    required this.onEvents,
    required this.onAnnouncements,
    required this.onReviews,
    this.restaurant,
    this.restaurants = const [],
    this.onPickRestaurant,
  });

  final Restaurant? restaurant;
  final List<Restaurant> restaurants;
  final VoidCallback? onPickRestaurant;
  final Map<String, dynamic> data;
  final List<Map<String, dynamic>> transactions;
  final Widget? pendingBanner;
  final Future<int>? couponCountFuture;
  final int? pointBalance;
  final Future<bool>? subsidizedFuture;
  final Widget? todayMenuCard;
  final Widget? partnerBanner;
  final AsyncAction onScanQr;
  final AsyncAction onBuyVoucher;
  final VoidCallback onHistory;
  final VoidCallback onProfile;
  final AsyncAction onRefresh;
  final AsyncAction onCoupons;
  final AsyncAction onEvents;
  final AsyncAction onAnnouncements;
  final AsyncAction onReviews;

  @override
  Widget build(BuildContext context) {
    final displayName = _text(data['display_name'], fallback: '사용자');
    final company =
        data['company'] is Map ? _text((data['company'] as Map)['name']) : '';
    final isVoucher = data['account_type'] == 'voucher';
    final voucherBalance = _integer(data['voucher_balance']);
    final monthUsed = _integer(data['month_used']);
    final monthVoucherUses = transactions
        .where((tx) =>
            _isCurrentMonth(tx['created_at']) &&
            (tx['kind'] == 'voucher_use' || tx.containsKey('voucher_id')))
        .toList();
    final fallbackMonthVoucherAmount = monthVoucherUses.fold<int>(
        0, (sum, tx) => sum + _integer(tx['amount']).abs());
    final monthVoucherCount = data.containsKey('voucher_month_used_count')
        ? _integer(data['voucher_month_used_count'])
        : monthVoucherUses.length;
    final monthVoucherAmount = data.containsKey('voucher_month_used_amount')
        ? _integer(data['voucher_month_used_amount'])
        : fallbackMonthVoucherAmount;
    final ticketLabel = isVoucher ? '$voucherBalance' : '-';
    final ticketCaption =
        isVoucher ? '보유 식권 · QR 한 번에 1장 사용' : '회사 장부 결제 · 매장 계약 단가 적용';
    // Ledger employees may also hold vouchers bought with their own money.
    final personalBalance = data['personal_voucher_balance'];
    final others = restaurants
        .where((r) => r.id != restaurant?.id && r.voucherBalance > 0)
        .toList();
    final othersCount = others.fold<int>(0, (sum, r) => sum + r.voucherBalance);
    final monthUsage = isVoucher
        ? monthVoucherCount == 0
            ? '사용 내역 없음'
            : '$monthVoucherCount장 · ${_won(monthVoucherAmount)}'
        : monthUsed > 0
            ? _won(monthUsed)
            : '사용 내역 없음';

    return RefreshIndicator(
      color: AppColors.blue,
      backgroundColor: AppColors.card,
      onRefresh: onRefresh,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(18, 8, 18, 96),
        children: [
          _AppHeader(
            role: data['role'],
            subsidizedFuture: subsidizedFuture,
            displayName: displayName,
            subtitle: [company, '밥대리'].where((e) => e.isNotEmpty).join(' · '),
            onProfile: onProfile,
          ),
          if (pendingBanner != null) ...[
            const SizedBox(height: 12),
            pendingBanner!,
          ],
          if (restaurant != null && onPickRestaurant != null) ...[
            const SizedBox(height: 14),
            RestaurantBar(restaurant: restaurant!, onPick: onPickRestaurant!),
          ],
          const SizedBox(height: 16),
          if (!isVoucher && personalBalance is num)
            // Employee: the wallet shows personal vouchers unless the company
            // subsidizes vouchers (then the catalog decides, as before).
            FutureBuilder<bool>(
              future: subsidizedFuture,
              builder: (context, subsidized) => FutureBuilder<int>(
                future: couponCountFuture,
                builder: (context, couponSnapshot) {
                  final personal = subsidized.data != true;
                  final couponLabel =
                      couponSnapshot.connectionState == ConnectionState.done &&
                              couponSnapshot.hasData
                          ? '${couponSnapshot.data}'
                          : '-';
                  // Ledger employee: 회사 / 개인 tabs. Wait for the subsidy check so a
                  // subsidized employee never sees the tabs flash.
                  if (personal &&
                      (subsidizedFuture == null ||
                          (subsidized.connectionState == ConnectionState.done &&
                              !subsidized.hasError))) {
                    return LedgerMealCard(
                      status: CompanyMealStatus.fromMe(data),
                      personalBalance: personalBalance.round(),
                      couponCountLabel: couponLabel,
                      pointBalanceLabel:
                          pointBalance == null ? '-' : _points(pointBalance!),
                      monthUsage: monthUsage,
                      onTapQr: onScanQr,
                      onBuyTicket: onBuyVoucher,
                    );
                  }
                  // Subsidized employee: the vouchers bought with the company's
                  // subsidy (and any of their own) are what the QR spends.
                  final subsidizedHeld = data['subsidized_voucher_balance'];
                  final held = subsidizedHeld is num
                      ? subsidizedHeld.round() + personalBalance.round()
                      : null;
                  return MealTicketCard(
                    remainingCountLabel: personal
                        // Still asking whether the company subsidizes, or no answer: no number
                        // yet. A guess showed the wrong vouchers until the app was restarted.
                        ? '-'
                        : held == null
                            ? ticketLabel
                            : '$held',
                    couponCountLabel: couponSnapshot.connectionState ==
                                ConnectionState.done &&
                            couponSnapshot.hasData
                        ? '${couponSnapshot.data}'
                        : '-',
                    pointBalanceLabel:
                        pointBalance == null ? '-' : _points(pointBalance!),
                    caption: personal
                        ? subsidized.hasError
                            ? '식권 수를 불러오지 못했어요'
                            : '식권 수를 확인하고 있어요'
                        : held == null
                            ? ticketCaption
                            : '보유 식권 · QR 한 번에 1장 사용',
                    notice: personal && subsidized.hasError
                        ? '식권 수를 불러오지 못했어요.\n화면을 아래로 당겨 새로고침해 주세요.'
                        : null,
                    monthUsage: monthUsage,
                    onTapQr: onScanQr,
                    onBuyTicket: onBuyVoucher,
                    state: !personal && held == 0
                        ? TicketState.empty
                        : TicketState.active,
                  );
                },
              ),
            )
          else
            FutureBuilder<int>(
              future: couponCountFuture,
              builder: (context, couponSnapshot) => MealTicketCard(
                remainingCountLabel: ticketLabel,
                couponCountLabel:
                    couponSnapshot.connectionState == ConnectionState.done &&
                            couponSnapshot.hasData
                        ? '${couponSnapshot.data}'
                        : '-',
                pointBalanceLabel:
                    pointBalance == null ? '-' : _points(pointBalance!),
                caption: ticketCaption,
                monthUsage: monthUsage,
                onTapQr: onScanQr,
                onBuyTicket: isVoucher ? onBuyVoucher : null,
                state: isVoucher && voucherBalance == 0
                    ? TicketState.empty
                    : TicketState.active,
              ),
            ),
          if (others.isNotEmpty && onPickRestaurant != null) ...[
            const SizedBox(height: 10),
            Material(
              color: const Color(0xFF0F1524),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(14),
                side: const BorderSide(color: Color(0xFF2B3854)),
              ),
              child: InkWell(
                key: const ValueKey('other-restaurant-vouchers'),
                borderRadius: BorderRadius.circular(14),
                onTap: onPickRestaurant,
                child: Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                  child: Row(children: [
                    Expanded(
                      child: Text('다른 식당 식권 ${others.length}곳 · $othersCount장',
                          style: TextStyle(
                              color: AppColors.flipStrong, fontSize: 13)),
                    ),
                    Text('모두 보기 ›',
                        style: TextStyle(
                            color: AppColors.blueSoft,
                            fontSize: 13,
                            fontWeight: FontWeight.w700)),
                  ]),
                ),
              ),
            ),
          ],
          const SizedBox(height: 16),
          _HomeShortcuts(
            onCoupons: onCoupons,
            onEvents: onEvents,
            onAnnouncements: onAnnouncements,
            onReviews: onReviews,
          ),
          if (todayMenuCard != null) ...[
            const SizedBox(height: 16),
            todayMenuCard!,
          ],
          SectionHeader(title: '최근 이용', onViewAll: onHistory),
          if (transactions.isEmpty)
            const _EmptyState(
              message: '아직 이용 내역이 없어요.\n식당에서 QR로 첫 식사를 결제해 보세요.',
            )
          else
            ...transactions.take(3).toList().asMap().entries.map((entry) {
              final tx = entry.value;
              return TxListItem(
                showDivider: entry.key != 0,
                slot: _slot(tx),
                title: _title(tx),
                subtitle: _transactionSubtitle(tx),
                amount: _amountText(tx),
                style:
                    _isCompanyLedger(tx) ? AmountStyle.muted : AmountStyle.neg,
              );
            }),
          if (partnerBanner != null) partnerBanner!,
        ],
      ),
    );
  }
}

class _HomeShortcuts extends StatelessWidget {
  const _HomeShortcuts({
    required this.onCoupons,
    required this.onEvents,
    required this.onAnnouncements,
    required this.onReviews,
  });

  final AsyncAction onCoupons;
  final AsyncAction onEvents;
  final AsyncAction onAnnouncements;
  final AsyncAction onReviews;

  @override
  Widget build(BuildContext context) {
    final items = <(IconData, String, AsyncAction)>[
      (Icons.confirmation_number_rounded, '쿠폰함', onCoupons),
      (Icons.celebration_rounded, '이벤트', onEvents),
      (Icons.campaign_rounded, '공지사항', onAnnouncements),
      (Icons.rate_review_rounded, '리뷰', onReviews),
    ];
    return DarkCard(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 12),
      child: Row(
        children: [
          for (final item in items)
            Expanded(
              child: InkWell(
                onTap: item.$3,
                borderRadius: BorderRadius.circular(16),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 38,
                        height: 38,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: AppColors.cardHi,
                          borderRadius: BorderRadius.circular(13),
                        ),
                        child:
                            Icon(item.$1, color: AppColors.blueSoft, size: 21),
                      ),
                      const SizedBox(height: 7),
                      FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text(item.$2,
                            maxLines: 1, style: AppTextStyles.caption),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _AppHeader extends StatelessWidget {
  const _AppHeader({
    required this.displayName,
    required this.subtitle,
    required this.onProfile,
    required this.role,
    required this.subsidizedFuture,
  });
  final Object? role;
  final Future<bool>? subsidizedFuture;
  final String displayName;
  final String subtitle;
  final VoidCallback onProfile;

  @override
  Widget build(BuildContext context) => SizedBox(
        height: 60,
        child: Row(
          children: [
            InkWell(
              onTap: onProfile,
              borderRadius: BorderRadius.circular(18),
              child: ProfileAvatar(
                role: role,
                subsidizedFuture: subsidizedFuture,
                size: 44,
                radius: 16,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('$displayName님', style: AppTextStyles.cardTitle),
                  const SizedBox(height: 3),
                  Text(subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.caption),
                ],
              ),
            ),
            IconButton(
              tooltip: '내정보',
              onPressed: onProfile,
              icon: Icon(Icons.menu_rounded, color: AppColors.fg),
            ),
          ],
        ),
      );
}

/// 내역 tab: meals used (사용) and vouchers bought (구매). Bought rows open the
/// receipt again; a chip row narrows either list to one restaurant.
class _HistoryTab extends StatefulWidget {
  const _HistoryTab({
    required this.transactions,
    this.purchaseHistoryLoader,
    this.onOpenPurchase,
  });
  final List<Map<String, dynamic>> transactions;
  final PurchaseHistoryLoader? purchaseHistoryLoader;
  final PurchaseOpener? onOpenPurchase;

  @override
  State<_HistoryTab> createState() => _HistoryTabState();
}

class _HistoryTabState extends State<_HistoryTab> {
  bool _showPurchases = false;
  String? _merchant;
  DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);

  bool get _isCurrentMonth {
    final now = DateTime.now();
    return _month.year == now.year && _month.month == now.month;
  }

  void _moveMonth(int delta) => setState(() {
        _month = DateTime(_month.year, _month.month + delta);
        _merchant = null;
      });

  List<Map<String, dynamic>> _inMonth(List<Map<String, dynamic>> rows) =>
      rows.where((row) {
        final date = DateTime.tryParse(_text(row['created_at']))?.toLocal();
        return date != null &&
            date.year == _month.year &&
            date.month == _month.month;
      }).toList();
  Future<List<Map<String, dynamic>>>? _purchases;

  void _select(bool purchases) {
    setState(() {
      _showPurchases = purchases;
      _merchant = null;
      if (purchases) _purchases ??= widget.purchaseHistoryLoader?.call();
    });
  }

  void _reloadPurchases() => setState(() {
        _purchases = widget.purchaseHistoryLoader?.call();
      });

  List<String> _merchantNames(List<Map<String, dynamic>> rows) {
    final names = <String>[];
    for (final row in rows) {
      final name = _text(row['merchant_name']);
      if (name.isNotEmpty && !names.contains(name)) names.add(name);
    }
    return names;
  }

  List<Map<String, dynamic>> _filtered(List<Map<String, dynamic>> rows) {
    final merchant = _merchant;
    if (merchant == null) return rows;
    return rows
        .where((row) => _text(row['merchant_name']) == merchant)
        .toList();
  }

  @override
  Widget build(BuildContext context) {
    final canShowPurchases = widget.purchaseHistoryLoader != null;
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 22, 18, 112),
      children: [
        Text('이용내역', style: AppTextStyles.screenTitle),
        if (canShowPurchases) ...[
          const SizedBox(height: 16),
          Row(children: [
            _HistorySegment(
              key: const ValueKey('history-segment-usage'),
              label: '사용',
              selected: !_showPurchases,
              onTap: () => _select(false),
            ),
            const SizedBox(width: 8),
            _HistorySegment(
              key: const ValueKey('history-segment-purchases'),
              label: '구매',
              selected: _showPurchases,
              onTap: () => _select(true),
            ),
          ]),
        ],
        if (_showPurchases) ..._purchaseSection() else ..._usageSection(),
      ],
    );
  }

  Widget _merchantChips(List<String> names) => Padding(
        padding: const EdgeInsets.only(top: 12),
        child: SingleChildScrollView(
          key: const ValueKey('history-merchant-chips'),
          scrollDirection: Axis.horizontal,
          child: Row(children: [
            _MerchantChip(
              label: '전체',
              selected: _merchant == null,
              onTap: () => setState(() => _merchant = null),
            ),
            for (final name in names) ...[
              const SizedBox(width: 8),
              _MerchantChip(
                label: name,
                selected: _merchant == name,
                onTap: () => setState(() => _merchant = name),
              ),
            ],
          ]),
        ),
      );

  List<Widget> _usageSection() {
    final monthRows = _inMonth(widget.transactions);
    final names = _merchantNames(monthRows);
    final transactions = _filtered(monthRows);
    // 내 부담: 회사 장부 식사는 회사가 내므로 빼고 센다(사용 건수에는 들어감).
    final total = transactions
        .where((tx) => !_isCompanyLedger(tx))
        .fold<int>(0, (sum, tx) => sum + _integer(tx['amount']).abs());
    final grouped = <String, List<Map<String, dynamic>>>{};
    for (final tx in transactions) {
      grouped.putIfAbsent(_dayLabel(tx['created_at']), () => []).add(tx);
    }
    return [
      const SizedBox(height: 22),
      _MonthSelector(
        month: _month,
        onPrevious: () => _moveMonth(-1),
        onNext: _isCurrentMonth ? null : () => _moveMonth(1),
      ),
      if (names.isNotEmpty) _merchantChips(names),
      const SizedBox(height: 12),
      DarkCard(
        child: Row(
          children: [
            // 서버가 본인 부담분만 보냄(회사 지원금은 웹에서 따로 정산).
            _SummaryCell(label: '사용', value: '${transactions.length}건'),
            const _VerticalLine(),
            _SummaryCell(label: '내 부담', value: _won(total)),
          ],
        ),
      ),
      if (transactions.isEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 16),
          child: _EmptyState(
              message: widget.transactions.isEmpty
                  ? '아직 이용 내역이 없어요.\n식당에서 QR로 첫 식사를 결제해 보세요.'
                  : '${_month.month}월 이용 내역이 없어요.'),
        )
      else
        for (final group in grouped.entries) ...[
          Padding(
            padding: const EdgeInsets.only(top: 22, bottom: 2),
            child: Text(group.key,
                style: AppTextStyles.caption.copyWith(color: AppColors.fg)),
          ),
          for (var i = 0; i < group.value.length; i++)
            TxListItem(
              showDivider: i != 0,
              slot: _slot(group.value[i]),
              title: _title(group.value[i]),
              subtitle: _transactionSubtitle(group.value[i]),
              amount: _amountText(group.value[i]),
              style: _isCompanyLedger(group.value[i])
                  ? AmountStyle.muted
                  : AmountStyle.neg,
            ),
        ],
    ];
  }

  List<Widget> _purchaseSection() => [
        FutureBuilder<List<Map<String, dynamic>>>(
          future: _purchases,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return Padding(
                padding: const EdgeInsets.only(top: 56),
                child: Center(
                    child: CircularProgressIndicator(color: AppColors.blue)),
              );
            }
            if (snapshot.hasError) {
              return Padding(
                padding: const EdgeInsets.only(top: 28),
                child: Column(children: [
                  Text(friendlyLoadError(snapshot.error!),
                      textAlign: TextAlign.center,
                      style: AppTextStyles.caption),
                  const SizedBox(height: 14),
                  OutlinedButton(
                    key: const ValueKey('history-purchases-retry'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppColors.fg,
                      side: BorderSide(color: AppColors.line),
                      shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(14)),
                      textStyle: const TextStyle(
                          fontFamily: 'Pretendard',
                          fontWeight: FontWeight.w700),
                    ),
                    onPressed: _reloadPurchases,
                    child: const Text('다시 시도'),
                  ),
                ]),
              );
            }
            final all = snapshot.data ?? const <Map<String, dynamic>>[];
            final names = _merchantNames(all);
            final purchases = _filtered(all);
            if (all.isEmpty) {
              return const Padding(
                padding: EdgeInsets.only(top: 16),
                child: _EmptyState(
                    message: '아직 구매 내역이 없어요.\n식권을 구매하면 여기에서 영수증을 볼 수 있어요.'),
              );
            }
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (names.isNotEmpty) _merchantChips(names),
                const SizedBox(height: 12),
                for (final purchase in purchases)
                  _PurchaseRow(
                    purchase: purchase,
                    onTap: widget.onOpenPurchase == null ||
                            _text(purchase['order_id']).isEmpty
                        ? null
                        : () async {
                            await widget.onOpenPurchase!(purchase);
                          },
                  ),
              ],
            );
          },
        ),
      ];
}

class _HistorySegment extends StatelessWidget {
  const _HistorySegment(
      {super.key,
      required this.label,
      required this.selected,
      required this.onTap});
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        selected: selected,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(999),
          child: Container(
            constraints: const BoxConstraints(minWidth: 76, minHeight: 40),
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(horizontal: 18),
            decoration: BoxDecoration(
              color: selected ? AppColors.blue : AppColors.card,
              borderRadius: BorderRadius.circular(999),
              border:
                  Border.all(color: selected ? AppColors.blue : AppColors.line),
            ),
            child: Text(label,
                style: TextStyle(
                    color: selected ? AppColors.onPrimary : AppColors.fg2,
                    fontSize: 14.5,
                    fontWeight: FontWeight.w700)),
          ),
        ),
      );
}

class _MerchantChip extends StatelessWidget {
  const _MerchantChip(
      {required this.label, required this.selected, required this.onTap});
  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        selected: selected,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(999),
          child: Container(
            constraints: const BoxConstraints(minHeight: 36),
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(horizontal: 14),
            decoration: BoxDecoration(
              color: selected ? AppColors.paper : AppColors.card,
              borderRadius: BorderRadius.circular(999),
              border: Border.all(
                  color: selected ? AppColors.paper : AppColors.line),
            ),
            child: Text(label,
                style: TextStyle(
                    color: selected ? AppColors.ink : AppColors.fg,
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600)),
          ),
        ),
      );
}

/// One bought order: product, restaurant · time · method, amount, receipt chevron.
class _PurchaseRow extends StatelessWidget {
  const _PurchaseRow({required this.purchase, required this.onTap});
  final Map<String, dynamic> purchase;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final status = _text(purchase['status']);
    final refunded = status == 'refunded' || status == 'refund_processing';
    final details = [
      _text(purchase['merchant_name']),
      _purchaseTime(purchase['approved_at']),
      _text(purchase['method_label']),
    ].where((part) => part.isNotEmpty).join(' · ');
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Material(
        color: AppColors.card,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16),
          side: BorderSide(color: AppColors.line),
        ),
        child: InkWell(
          key: ValueKey('purchase-row-${_text(purchase['order_id'])}'),
          borderRadius: BorderRadius.circular(16),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 13, 10, 13),
            child: Row(children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(children: [
                      Flexible(
                        child: Text(
                            _text(purchase['product_name'], fallback: '식권 구매'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: AppColors.fg,
                                fontSize: 15,
                                fontWeight: FontWeight.w700)),
                      ),
                      if (refunded) ...[
                        const SizedBox(width: 8),
                        Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 8, vertical: 2),
                          decoration: BoxDecoration(
                              color: AppColors.cardHi,
                              borderRadius: BorderRadius.circular(999)),
                          child: Text(
                              status == 'refunded' ? '환불 완료' : '환불 진행 중',
                              style: TextStyle(
                                  color: AppColors.fg2,
                                  fontSize: 11.5,
                                  fontWeight: FontWeight.w700)),
                        ),
                      ],
                    ]),
                    const SizedBox(height: 3),
                    Text(details,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.caption),
                  ],
                ),
              ),
              const SizedBox(width: 10),
              Text(_won(_integer(purchase['amount'])),
                  style: TextStyle(
                      color: refunded ? AppColors.fg2 : AppColors.fg,
                      fontSize: 14.5,
                      fontWeight: FontWeight.w700,
                      decoration:
                          refunded ? TextDecoration.lineThrough : null)),
              if (onTap != null)
                Icon(Icons.chevron_right_rounded,
                    color: AppColors.fg2, size: 22),
            ]),
          ),
        ),
      ),
    );
  }
}

String _purchaseTime(Object? raw) {
  final parsed = DateTime.tryParse('${raw ?? ''}');
  if (parsed == null) return '';
  final date = parsed.isUtc ? parsed.toLocal() : parsed;
  String two(int number) => number.toString().padLeft(2, '0');
  return '${date.month}.${two(date.day)} ${two(date.hour)}:${two(date.minute)}';
}

// Kept only as a legacy data presentation reference; the dashboard no longer
// exposes a ledger tab or route.
// ignore: unused_element
class _LedgerTab extends StatelessWidget {
  const _LedgerTab({required this.data});
  final Map<String, dynamic> data;

  @override
  Widget build(BuildContext context) {
    final monthUsed = _integer(data['month_used']);
    final isEmployee = data['account_type'] == 'ledger';
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 22, 18, 112),
      children: [
        Text('장부', style: AppTextStyles.screenTitle),
        const SizedBox(height: 22),
        Container(
          height: 208,
          padding: const EdgeInsets.all(22),
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [AppColors.blue, AppColors.blueSoft],
            ),
            borderRadius: BorderRadius.circular(22),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('${DateTime.now().month}월 미정산 금액',
                  style: AppTextStyles.caption.copyWith(color: AppColors.fg)),
              const Spacer(),
              Text(isEmployee ? _won(monthUsed) : '-',
                  style: AppTextStyles.heroNumber),
              const SizedBox(height: 10),
              Text(
                isEmployee
                    ? '실제 이용 누적 · 회사 정산 주기에 따라 확정'
                    : '장부 계정에만 제공되는 정보예요.',
                style: AppTextStyles.caption.copyWith(color: AppColors.fg),
              ),
            ],
          ),
        ),
        const SizedBox(height: 22),
        const DarkCard(child: _SettlementTimeline()),
        const SectionHeader(title: '지난 정산'),
        const _EmptyState(message: '확정된 지난 정산 정보가 아직 제공되지 않아요.'),
      ],
    );
  }
}

class _SettlementTimeline extends StatelessWidget {
  const _SettlementTimeline();

  @override
  Widget build(BuildContext context) {
    const items = [
      ('이용 누적 중', '이번 달 실제 이용 금액이 쌓이고 있어요.'),
      ('정산 확정', '회사 정산이 확정되면 표시됩니다.'),
      ('결제 완료', '결제 완료 정보가 제공되면 표시됩니다.'),
    ];
    return Column(
      children: [
        for (var i = 0; i < items.length; i++)
          IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 22,
                  child: Column(
                    children: [
                      Container(
                        width: 14,
                        height: 14,
                        decoration: BoxDecoration(
                          color: i == 0 ? AppColors.blue : AppColors.timeline,
                          shape: BoxShape.circle,
                        ),
                      ),
                      if (i < items.length - 1)
                        Expanded(
                          child: Container(width: 2, color: AppColors.timeline),
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Padding(
                    padding:
                        EdgeInsets.only(bottom: i == items.length - 1 ? 0 : 22),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(items[i].$1, style: AppTextStyles.cardTitle),
                        const SizedBox(height: 4),
                        Text(items[i].$2, style: AppTextStyles.caption),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class _ProfileTab extends StatelessWidget {
  const _ProfileTab({
    required this.data,
    required this.subsidizedFuture,
    required this.onOpenSettings,
    required this.onOpenInviteCode,
    required this.onBuyVoucher,
    required this.onCoupons,
    required this.onAnnouncements,
    required this.onReviews,
    required this.onTerms,
    required this.onPrivacy,
    required this.onSignOut,
  });
  final Map<String, dynamic> data;
  final Future<bool>? subsidizedFuture;
  final AsyncAction onOpenSettings;
  final AsyncAction onOpenInviteCode;
  final AsyncAction onBuyVoucher;
  final AsyncAction onCoupons;
  final AsyncAction onAnnouncements;
  final AsyncAction onReviews;
  final AsyncAction onTerms;
  final AsyncAction onPrivacy;
  final AsyncAction onSignOut;

  @override
  Widget build(BuildContext context) {
    final name = _text(data['display_name'], fallback: '사용자');
    final company =
        data['company'] is Map ? _text((data['company'] as Map)['name']) : '';
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 22, 18, 112),
      children: [
        Text('내정보', style: AppTextStyles.screenTitle),
        const SizedBox(height: 24),
        Row(
          children: [
            ProfileAvatar(
              role: data['role'],
              subsidizedFuture: subsidizedFuture,
              size: 56,
              radius: 20,
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(name,
                      style: TextStyle(
                          color: AppColors.fg,
                          fontSize: 19,
                          fontWeight: FontWeight.w800)),
                  const SizedBox(height: 4),
                  Text(company.isEmpty ? _roleLabel(data['role']) : company,
                      style: AppTextStyles.caption),
                ],
              ),
            ),
          ],
        ),
        const SizedBox(height: 24),
        _SettingGroup(rows: [
          _SettingRow('휴대폰 번호', _text(data['phone'], fallback: '-')),
          const _SettingRow('인증수단', '휴대폰'),
          _SettingRow(
              '결제수단', data['account_type'] == 'ledger' ? '회사 장부' : '식권'),
        ]),
        const SizedBox(height: 12),
        _SettingGroup(rows: [
          _SettingRow('결제 알림', '켜짐', onTap: onOpenSettings),
          _SettingRow(
              '화면 테마',
              AppThemeController.followsRestaurant
                  ? '선택 안 함'
                  : AppPalette.current.label,
              onTap: () => showAppThemePicker(context)),
          _SettingRow('초대코드 입력', '', onTap: onOpenInviteCode),
        ]),
        const SizedBox(height: 12),
        _SettingGroup(rows: [
          _SettingRow('쿠폰함', '', onTap: onCoupons),
          _SettingRow('식권 상품', '', onTap: onBuyVoucher),
          _SettingRow('공지사항', '', onTap: onAnnouncements),
          _SettingRow('구매 인증 리뷰', '', onTap: onReviews),
        ]),
        const SizedBox(height: 12),
        _SettingGroup(rows: [
          _SettingRow('개인정보 처리방침', '', onTap: onPrivacy),
          _SettingRow('이용약관', '', onTap: onTerms),
          const _AppVersionRow(),
          // App Store 5.1.1(v): account deletion must be easy to find.
          _SettingRow('계정 설정 · 회원 탈퇴', '', onTap: onOpenSettings),
          _SettingRow('로그아웃', '', onTap: onSignOut, danger: true),
        ]),
      ],
    );
  }
}

/// 설치된 앱의 버전(pubspec version → 빌드 번호)을 그대로 보여 준다.
class _AppVersionRow extends StatelessWidget {
  const _AppVersionRow();

  @override
  Widget build(BuildContext context) => FutureBuilder<PackageInfo>(
        future: PackageInfo.fromPlatform(),
        builder: (context, snapshot) {
          final info = snapshot.data;
          return _SettingRow('앱 버전',
              info == null ? '' : '${info.version} (${info.buildNumber})');
        },
      );
}

class _SettingGroup extends StatelessWidget {
  const _SettingGroup({required this.rows});
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) => DarkCard(
        padding: const EdgeInsets.symmetric(horizontal: 18),
        child: Column(
          children: [
            for (var i = 0; i < rows.length; i++) ...[
              rows[i],
              if (i < rows.length - 1)
                Divider(height: 1, color: AppColors.lineSoft),
            ],
          ],
        ),
      );
}

class _SettingRow extends StatelessWidget {
  const _SettingRow(this.label, this.value, {this.onTap, this.danger = false});
  final String label;
  final String value;
  final AsyncAction? onTap;
  final bool danger;

  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: SizedBox(
          height: 58,
          child: Row(
            children: [
              Expanded(
                child: Text(label,
                    style: AppTextStyles.body.copyWith(
                        color: danger ? AppColors.danger : AppColors.fg)),
              ),
              if (value.isNotEmpty) Text(value, style: AppTextStyles.caption),
              if (onTap != null) ...[
                const SizedBox(width: 5),
                Icon(Icons.chevron_right_rounded,
                    color: AppColors.fg2, size: 20),
              ],
            ],
          ),
        ),
      );
}

class _MonthSelector extends StatelessWidget {
  const _MonthSelector({required this.month, this.onPrevious, this.onNext});
  final DateTime month;
  final VoidCallback? onPrevious;
  final VoidCallback? onNext;

  @override
  Widget build(BuildContext context) => SizedBox(
        height: 48,
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            IconButton(
              key: const ValueKey('history-month-previous'),
              tooltip: '이전 달',
              onPressed: onPrevious,
              icon: const Icon(Icons.chevron_left_rounded),
              color: AppColors.fg2,
            ),
            const SizedBox(width: 6),
            Text('${month.year}년 ${month.month}월',
                style: AppTextStyles.cardTitle),
            const SizedBox(width: 6),
            IconButton(
              key: const ValueKey('history-month-next'),
              tooltip: '다음 달',
              onPressed: onNext,
              icon: const Icon(Icons.chevron_right_rounded),
              color: AppColors.fg2,
              disabledColor: AppColors.line,
            ),
          ],
        ),
      );
}

class _SummaryCell extends StatelessWidget {
  const _SummaryCell({required this.label, required this.value});
  final String label;
  final String value;
  @override
  Widget build(BuildContext context) => Expanded(
        child: Column(
          children: [
            Text(label, style: AppTextStyles.caption),
            const SizedBox(height: 8),
            FittedBox(child: Text(value, style: AppTextStyles.cardTitle)),
          ],
        ),
      );
}

class _VerticalLine extends StatelessWidget {
  const _VerticalLine();
  @override
  Widget build(BuildContext context) =>
      SizedBox(height: 38, child: VerticalDivider(color: AppColors.line));
}

class _EmptyState extends StatelessWidget {
  const _EmptyState({required this.message});
  final String message;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 24),
        child: Text(message,
            textAlign: TextAlign.center,
            style: AppTextStyles.caption.copyWith(height: 1.6)),
      );
}

String _text(Object? value, {String fallback = ''}) {
  final text = value?.toString().trim() ?? '';
  return text.isEmpty ? fallback : text;
}

int _integer(Object? value) =>
    value is num ? value.round() : int.tryParse('$value') ?? 0;

String _won(int value) {
  final digits = value.abs().toString();
  final formatted =
      digits.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (match) => ',');
  return '${value < 0 ? '-' : ''}$formatted원';
}

String _points(int value) {
  final digits = value.abs().toString();
  final formatted =
      digits.replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (match) => ',');
  return '${value < 0 ? '-' : ''}${formatted}P';
}

/// 회사 장부로 먹은 식사(회사가 냄): 금액 대신 「회사 장부」만 보여 준다.
bool _isCompanyLedger(Map<String, dynamic> tx) =>
    tx['pay_source'] == 'company' &&
    tx['kind'] != 'voucher_use' &&
    !tx.containsKey('voucher_id');

String _amountText(Map<String, dynamic> tx) =>
    _isCompanyLedger(tx) ? '회사 장부' : '-${_amountLabel(tx)}';

String _amountLabel(Map<String, dynamic> tx) {
  final amount = _integer(tx['amount']).abs();
  if (tx['kind'] == 'voucher_use' || tx.containsKey('voucher_id')) {
    return tx['is_bonus'] == true ? '1장 (보너스)' : '1장';
  }
  return _won(amount);
}

String _title(Map<String, dynamic> tx) {
  final merchant = _text(tx['merchant_name']);
  final title = _text(tx['title'], fallback: '식대 사용');
  return merchant.isEmpty ? title : '$merchant $title';
}

MealSlot _slot(Map<String, dynamic> tx) {
  final date = DateTime.tryParse(_text(tx['created_at']))?.toLocal();
  return (date?.hour ?? 0) < 15 ? MealSlot.lunch : MealSlot.dinner;
}

String _mealLabel(Map<String, dynamic> tx) =>
    _slot(tx) == MealSlot.lunch ? '중식' : '석식';

String _transactionSubtitle(Map<String, dynamic> tx) {
  final parsed = DateTime.tryParse(_text(tx['created_at']))?.toLocal();
  if (parsed == null) return _mealLabel(tx);
  final hour = parsed.hour.toString().padLeft(2, '0');
  final minute = parsed.minute.toString().padLeft(2, '0');
  return '${_mealLabel(tx)} · ${parsed.month}월 ${parsed.day}일 $hour:$minute';
}

bool _isCurrentMonth(Object? raw) {
  final date = DateTime.tryParse(_text(raw))?.toLocal();
  if (date == null) return false;
  final now = DateTime.now();
  return date.year == now.year && date.month == now.month;
}

String _dayLabel(Object? raw) {
  final date = DateTime.tryParse(_text(raw))?.toLocal();
  if (date == null) return '날짜 정보 없음';
  const weekdays = ['월', '화', '수', '목', '금', '토', '일'];
  return '${date.month}월 ${date.day}일 (${weekdays[date.weekday - 1]})';
}

String _roleLabel(Object? raw) => switch ('$raw') {
      'employee' => '회사 임직원',
      'customer' => '일반 사용자',
      _ => '사용자',
    };

enum ProfileAvatarKind { casual, employee, subsidy }

ProfileAvatarKind profileAvatarKind(Object? role, {required bool subsidized}) {
  if (role == 'employee') {
    return subsidized ? ProfileAvatarKind.subsidy : ProfileAvatarKind.employee;
  }
  return ProfileAvatarKind.casual;
}

/// Character avatar (일반 = mint casual, 회사 직원 = shirt/tie/ID badge,
/// 보조금 업체 = ₩ subsidy paper). Same images as web `/brand/avatar_*.png`.
class ProfileAvatar extends StatelessWidget {
  const ProfileAvatar({
    super.key,
    required this.role,
    required this.subsidizedFuture,
    required this.size,
    required this.radius,
  });

  final Object? role;
  final Future<bool>? subsidizedFuture;
  final double size;
  final double radius;

  static const _assets = {
    ProfileAvatarKind.casual: 'assets/brand/avatar_casual.png',
    ProfileAvatarKind.employee: 'assets/brand/avatar_employee.png',
    ProfileAvatarKind.subsidy: 'assets/brand/avatar_subsidy.png',
  };
  static const _labels = {
    ProfileAvatarKind.casual: '일반 사용자',
    ProfileAvatarKind.employee: '회사 직원',
    ProfileAvatarKind.subsidy: '보조금 업체 직원',
  };

  @override
  Widget build(BuildContext context) => FutureBuilder<bool>(
        future: subsidizedFuture,
        builder: (context, snapshot) {
          final kind = profileAvatarKind(role,
              subsidized: snapshot.hasData && snapshot.data == true);
          return ClipRRect(
            key: ValueKey('profile-avatar-${kind.name}'),
            borderRadius: BorderRadius.circular(radius),
            child: Image.asset(
              _assets[kind]!,
              width: size,
              height: size,
              fit: BoxFit.cover,
              semanticLabel: _labels[kind],
              errorBuilder: (_, __, ___) => Container(
                width: size,
                height: size,
                color: AppColors.blue,
              ),
            ),
          );
        },
      );
}
