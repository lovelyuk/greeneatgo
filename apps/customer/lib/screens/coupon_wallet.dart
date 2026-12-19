import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../load_error.dart';
import '../theme/app_colors.dart';
import '../theme/app_theme.dart';

int _asInt(Object? value) =>
    value is num ? value.round() : double.tryParse('$value')?.round() ?? 0;

double _asDouble(Object? value) =>
    value is num ? value.toDouble() : double.tryParse('$value') ?? 0;

String couponWon(int value) {
  final formatted = value
      .abs()
      .toString()
      .replaceAllMapped(RegExp(r'\B(?=(\d{3})+(?!\d))'), (_) => ',');
  return '${value < 0 ? '-' : ''}$formatted원';
}

class CouponItem {
  const CouponItem({
    required this.id,
    required this.name,
    required this.discountType,
    required this.discountValue,
    this.validFrom,
    this.validUntil,
    this.userCouponId,
    this.source,
  });

  final String id;
  final String name;
  final String discountType;
  final double discountValue;
  final DateTime? validFrom;
  final DateTime? validUntil;
  final String? userCouponId;
  final String? source;

  bool get isIssued => userCouponId != null && userCouponId!.isNotEmpty;
  bool get isPercent => discountType.toLowerCase() == 'percent';
  String get benefit {
    if (!isPercent) return couponWon(discountValue.floor());
    final value = discountValue == discountValue.truncateToDouble()
        ? discountValue.toInt().toString()
        : discountValue
            .toStringAsFixed(2)
            .replaceFirst(RegExp(r'0+$'), '')
            .replaceFirst(RegExp(r'\.$'), '');
    return '$value%';
  }

  String get validityLabel {
    String date(DateTime value) =>
        '${value.year}.${value.month.toString().padLeft(2, '0')}.${value.day.toString().padLeft(2, '0')}';
    if (validFrom != null && validUntil != null) {
      return '${date(validFrom!.toLocal())} – ${date(validUntil!.toLocal())}';
    }
    if (validUntil != null) return '${date(validUntil!.toLocal())}까지';
    return '사용 기한 제한 없음';
  }

  String get dDayLabel {
    if (validUntil == null) return '기한 없음';
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final end = validUntil!.toLocal();
    final days =
        DateTime(end.year, end.month, end.day).difference(today).inDays;
    if (days == 0) return 'D-DAY';
    return days > 0 ? 'D-$days' : '기간 만료';
  }

  factory CouponItem.fromJson(Map<String, dynamic> json) => CouponItem(
        id: '${json['id'] ?? json['coupon_id'] ?? ''}',
        name: '${json['name'] ?? json['title'] ?? '할인 쿠폰'}',
        discountType: '${json['discount_type'] ?? 'fixed'}',
        discountValue: _asDouble(json['discount_value']),
        validFrom: DateTime.tryParse('${json['valid_from'] ?? ''}'),
        validUntil: DateTime.tryParse('${json['valid_until'] ?? ''}'),
        userCouponId:
            (json['user_coupon_id'] ?? json['issued_coupon_id'])?.toString(),
        source: (json['source'] ?? json['issued_source'])?.toString(),
      );
}

class CouponWallet {
  const CouponWallet({
    required this.merchantName,
    required this.items,
    this.issued = const [],
  });
  final String merchantName;
  final List<CouponItem> items;
  final List<CouponItem> issued;

  int get availableCount => items.length + issued.length;

  factory CouponWallet.fromJson(Map<String, dynamic> json) {
    final merchant = json['merchant'];
    final merchantName = merchant is Map
        ? '${merchant['name'] ?? merchant['merchant_name'] ?? ''}'
        : '${merchant ?? ''}';
    List<CouponItem> parse(Object? value, {bool issued = false}) => value
            is List
        ? value
            .whereType<Map>()
            .map((raw) {
              final map = raw.cast<String, dynamic>();
              final nested = map['coupon_snapshot'] ?? map['coupon'];
              final merged = nested is Map
                  ? <String, dynamic>{
                      ...map,
                      ...nested.cast<String, dynamic>(),
                      if (issued) ...{
                        // Outer ids belong to the issuance, not its snapshot.
                        'id': map['coupon_id'],
                        'user_coupon_id': map['id'],
                      },
                    }
                  : <String, dynamic>{
                      ...map,
                      if (issued)
                        'user_coupon_id': map['user_coupon_id'] ?? map['id'],
                    };
              return CouponItem.fromJson(merged);
            })
            .where((item) => item.id.isNotEmpty && (!issued || item.isIssued))
            .toList()
        : const [];
    return CouponWallet(
      merchantName: merchantName.trim().isEmpty ? '그린잇' : merchantName,
      items: parse(json['items']),
      issued: parse(json['issued'], issued: true),
    );
  }
}

class VoucherQuote {
  const VoucherQuote({
    required this.grossAmount,
    required this.couponDiscountAmount,
    required this.pointAmount,
    required this.amount,
    this.quantity = 1,
    this.listAmount,
    this.totalCount,
    this.bonusCount,
    this.companySubsidyAmount = 0,
    this.restaurantSubsidyAmount = 0,
  });

  /// Amount the buyer owes before coupon/points (employee burden for a
  /// subsidized employee, otherwise the listed price x quantity).
  final int grossAmount;
  final int couponDiscountAmount;
  final int pointAmount;
  final int amount;
  final int quantity;

  /// Listed price x quantity. Older servers omit it (then equal to gross).
  final int? listAmount;

  /// Vouchers issued for the whole order, bonuses included.
  final int? totalCount;
  final int? bonusCount;
  final int companySubsidyAmount;
  final int restaurantSubsidyAmount;

  int get subsidyAmount => companySubsidyAmount + restaurantSubsidyAmount;

  factory VoucherQuote.fromJson(Map<String, dynamic> json) => VoucherQuote(
        grossAmount: _asInt(json['gross_amount']),
        couponDiscountAmount: _asInt(json['coupon_discount_amount']),
        pointAmount: _asInt(json['point_amount']),
        amount: _asInt(json['amount'] ?? json['payment_amount']),
        quantity: json['quantity'] == null ? 1 : _asInt(json['quantity']),
        listAmount:
            json['list_amount'] == null ? null : _asInt(json['list_amount']),
        totalCount:
            json['total_count'] == null ? null : _asInt(json['total_count']),
        bonusCount: json['bonus_voucher_count'] == null
            ? null
            : _asInt(json['bonus_voucher_count']),
        companySubsidyAmount: _asInt(json['total_company_subsidy_amount']),
        restaurantSubsidyAmount:
            _asInt(json['total_restaurant_subsidy_amount']),
      );
}

/// Upper bound of the quantity stepper; the server enforces the same cap.
const maxVoucherPurchaseQuantity = 30;

typedef CouponLoader = Future<CouponWallet> Function();
typedef QuoteLoader = Future<VoucherQuote> Function({
  required String productId,
  String? couponId,
  required int pointAmount,
  int quantity,
});
typedef IssuedQuoteLoader = Future<VoucherQuote> Function({
  required String productId,
  String? couponId,
  String? userCouponId,
  required int pointAmount,
  int quantity,
});

class CouponTicketCard extends StatelessWidget {
  const CouponTicketCard({
    super.key,
    required this.coupon,
    required this.merchantName,
    this.selected = false,
    this.onTap,
  });

  final CouponItem coupon;
  final String merchantName;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => Semantics(
        button: onTap != null,
        selected: selected,
        label: '${coupon.name}, ${coupon.benefit} 할인, ${coupon.validityLabel}',
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(22),
          child: ClipPath(
            clipper: const _CouponTicketClipper(),
            child: Container(
              key: ValueKey('coupon-${coupon.id}'),
              height: coupon.isIssued ? 192 : 154,
              decoration: BoxDecoration(
                // A light look paints every coupon in its own primary colour (labels use onPrimary).
                color: AppColors.isDark ? null : AppColors.blue,
                gradient: !AppColors.isDark ? null : LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: coupon.isPercent
                      ? const [Color(0xFF6948EF), Color(0xFF315DDB)]
                      : const [Color(0xFF315DDB), Color(0xFF243B9D)],
                ),
                border: Border.all(
                    color: selected ? AppColors.pick(Colors.white, AppColors.fg) : AppColors.pick(Colors.white24, AppColors.onPrimary.withValues(alpha: .24)),
                    width: selected ? 2 : 1),
              ),
              child: Row(children: [
                SizedBox(
                  width: 60,
                  child: RotatedBox(
                    quarterTurns: 3,
                    child: Center(
                      child: Text('COUPON',
                          style: AppTextStyles.overline.copyWith(
                              color: AppColors.pick(Colors.white70, AppColors.onPrimary.withValues(alpha: .7)), letterSpacing: 2.8)),
                    ),
                  ),
                ),
                Container(width: 1, color: AppColors.pick(Colors.white24, AppColors.onPrimary.withValues(alpha: .24))),
                Expanded(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(18, 16, 16, 14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(children: [
                          Expanded(
                            child: Text(merchantName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                    color: AppColors.pick(Colors.white70, AppColors.onPrimary.withValues(alpha: .7)),
                                    fontSize: 11,
                                    fontWeight: FontWeight.w700)),
                          ),
                          if (coupon.isIssued)
                            Container(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 7, vertical: 3),
                              decoration: BoxDecoration(
                                color: AppColors.pick(Colors.white24, AppColors.onPrimary.withValues(alpha: .24)),
                                borderRadius: BorderRadius.circular(99),
                              ),
                              child: Text(
                                '${coupon.dDayLabel}${coupon.source?.trim().isNotEmpty == true ? ' · ${coupon.source}' : ''}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                    color: AppColors.pick(Colors.white, AppColors.onPrimary),
                                    fontSize: 9,
                                    fontWeight: FontWeight.w700),
                              ),
                            )
                          else if (selected)
                            Icon(Icons.check_circle_rounded,
                                color: AppColors.pick(Colors.white, AppColors.onPrimary), size: 20),
                        ]),
                        const SizedBox(height: 5),
                        Text(coupon.benefit,
                            style: TextStyle(
                                color: AppColors.pick(Colors.white, AppColors.onPrimary),
                                fontSize: 30,
                                height: 1,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -1)),
                        const SizedBox(height: 5),
                        Text(coupon.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: AppColors.pick(Colors.white, AppColors.onPrimary),
                                fontSize: 14,
                                fontWeight: FontWeight.w800)),
                        const Spacer(),
                        Text('유효기간  ${coupon.validityLabel}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: AppColors.pick(Colors.white70, AppColors.onPrimary.withValues(alpha: .7)),
                                fontSize: 10.5,
                                fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                ),
              ]),
            ),
          ),
        ),
      );
}

class _CouponTicketClipper extends CustomClipper<Path> {
  const _CouponTicketClipper();

  @override
  Path getClip(Size size) {
    const radius = 22.0;
    const notch = 9.0;
    const split = 60.0;
    return Path()
      ..moveTo(radius, 0)
      ..lineTo(size.width - radius, 0)
      ..quadraticBezierTo(size.width, 0, size.width, radius)
      ..lineTo(size.width, size.height - radius)
      ..quadraticBezierTo(
          size.width, size.height, size.width - radius, size.height)
      ..lineTo(split + notch, size.height)
      ..arcToPoint(Offset(split - notch, size.height),
          radius: const Radius.circular(notch), clockwise: false)
      ..lineTo(radius, size.height)
      ..quadraticBezierTo(0, size.height, 0, size.height - radius)
      ..lineTo(0, radius)
      ..quadraticBezierTo(0, 0, radius, 0)
      ..lineTo(split - notch, 0)
      ..arcToPoint(const Offset(split + notch, 0),
          radius: const Radius.circular(notch), clockwise: false)
      ..close();
  }

  @override
  bool shouldReclip(covariant CustomClipper<Path> oldClipper) => false;
}

ThemeData _darkTheme(BuildContext context) => Theme.of(context).copyWith(
      scaffoldBackgroundColor: AppColors.bg,
      colorScheme: ColorScheme.dark(
          primary: AppColors.blue,
          secondary: AppColors.blueSoft,
          surface: AppColors.card,
          error: AppColors.danger),
      textTheme: Theme.of(context).textTheme.apply(
          fontFamily: 'Pretendard',
          bodyColor: AppColors.fg,
          displayColor: AppColors.fg),
      appBarTheme: AppBarTheme(
          backgroundColor: AppColors.bg,
          foregroundColor: AppColors.fg,
          surfaceTintColor: Colors.transparent),
    );

class CouponWalletScreen extends StatefulWidget {
  const CouponWalletScreen({super.key, required this.loadCoupons});
  final CouponLoader loadCoupons;

  @override
  State<CouponWalletScreen> createState() => _CouponWalletScreenState();
}

class _CouponWalletScreenState extends State<CouponWalletScreen> {
  late Future<CouponWallet> _wallet = widget.loadCoupons();

  void _reload() => setState(() => _wallet = widget.loadCoupons());

  @override
  Widget build(BuildContext context) => Theme(
        data: _darkTheme(context),
        child: Scaffold(
          appBar: AppBar(title: const Text('쿠폰함')),
          body: SafeArea(
            child: FutureBuilder<CouponWallet>(
              future: _wallet,
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: CircularProgressIndicator());
                }
                if (snapshot.hasError) {
                  return _LoadError(error: snapshot.error, onRetry: _reload);
                }
                final wallet = snapshot.data!;
                return RefreshIndicator(
                  onRefresh: () async {
                    _reload();
                    await _wallet;
                  },
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(18, 8, 18, 32),
                    children: [
                      Text('${wallet.availableCount}장의 쿠폰',
                          style: AppTextStyles.screenTitle),
                      const SizedBox(height: 6),
                      Text('${wallet.merchantName}에서 사용할 수 있어요.',
                          style: AppTextStyles.caption),
                      const SizedBox(height: 22),
                      if (wallet.issued.isNotEmpty) ...[
                        Text('내 쿠폰', style: AppTextStyles.cardTitle),
                        const SizedBox(height: 10),
                        for (final coupon in wallet.issued) ...[
                          CouponTicketCard(
                              coupon: coupon,
                              merchantName: wallet.merchantName),
                          const SizedBox(height: 14),
                        ],
                        Text('공개 쿠폰', style: AppTextStyles.cardTitle),
                        const SizedBox(height: 10),
                      ],
                      if (wallet.items.isEmpty && wallet.issued.isEmpty)
                        const _EmptyCoupons()
                      else
                        for (final coupon in wallet.items) ...[
                          CouponTicketCard(
                              coupon: coupon,
                              merchantName: wallet.merchantName),
                          const SizedBox(height: 14),
                        ],
                    ],
                  ),
                );
              },
            ),
          ),
        ),
      );
}

class CheckoutSelection {
  const CheckoutSelection({
    required this.couponId,
    required this.pointAmount,
    this.userCouponId,
    this.quantity = 1,
  });
  final String? couponId;
  final String? userCouponId;
  final int pointAmount;
  final int quantity;
}

class CheckoutOptionsScreen extends StatefulWidget {
  const CheckoutOptionsScreen({
    super.key,
    required this.productId,
    required this.productName,
    required this.pointBalance,
    required this.loadCoupons,
    required this.loadQuote,
    this.loadIssuedQuote,
    this.unitVoucherCount = 1,
    this.unitBonusCount = 0,
    this.maxQuantity = maxVoucherPurchaseQuantity,
  });

  final String productId;
  final String productName;

  /// Paid and bonus vouchers in one unit of the product (a 10+1 bundle = 10, 1).
  final int unitVoucherCount;
  final int unitBonusCount;
  final int maxQuantity;
  final int pointBalance;
  final CouponLoader loadCoupons;
  final QuoteLoader loadQuote;
  final IssuedQuoteLoader? loadIssuedQuote;

  @override
  State<CheckoutOptionsScreen> createState() => _CheckoutOptionsScreenState();
}

class _CheckoutOptionsScreenState extends State<CheckoutOptionsScreen> {
  final _points = TextEditingController(text: '0');
  CouponWallet? _wallet;
  CouponItem? _coupon;
  VoucherQuote? _quote;
  String? _error;
  String? _couponWarning;
  bool _loadingWallet = true;
  bool _quoting = false;
  int _generation = 0;
  int _quantity = 1;

  int get _pointIntent => int.tryParse(_points.text.replaceAll(',', '')) ?? 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _generation++;
    _points.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loadingWallet = true;
      _error = null;
      _couponWarning = null;
    });
    try {
      _wallet = await widget.loadCoupons();
    } catch (error) {
      if (!mounted) return;
      _wallet = const CouponWallet(merchantName: '식당', items: []);
      _couponWarning = '쿠폰을 불러오지 못했어요. 쿠폰 없이 결제할 수 있어요.';
    }
    if (!mounted) return;
    setState(() => _loadingWallet = false);
    await _requestQuote();
  }

  Future<void> _requestQuote() async {
    final generation = ++_generation;
    final points = _pointIntent.clamp(0, widget.pointBalance).toInt();
    if (points != _pointIntent) {
      _points.text = '$points';
      _points.selection = TextSelection.collapsed(offset: _points.text.length);
    }
    setState(() {
      _quoting = true;
      _quote = null;
      _error = null;
    });
    try {
      final issuedId = _coupon?.userCouponId;
      final quote = issuedId != null && widget.loadIssuedQuote != null
          ? await widget.loadIssuedQuote!(
              productId: widget.productId,
              userCouponId: issuedId,
              pointAmount: points,
              quantity: _quantity)
          : await widget.loadQuote(
              productId: widget.productId,
              couponId: _coupon?.id,
              pointAmount: points,
              quantity: _quantity);
      if (mounted && generation == _generation) setState(() => _quote = quote);
    } catch (error) {
      if (mounted && generation == _generation) {
        setState(() => _error = friendlyLoadError(error));
      }
    } finally {
      if (mounted && generation == _generation) {
        setState(() => _quoting = false);
      }
    }
  }

  void _changeQuantity(int delta) {
    final next = (_quantity + delta).clamp(1, widget.maxQuantity).toInt();
    if (next == _quantity) return;
    setState(() => _quantity = next);
    _scheduleQuote();
  }

  void _onPointChanged(String _) => _scheduleQuote();

  void _scheduleQuote() {
    final generation = ++_generation;
    Future<void>.delayed(const Duration(milliseconds: 350), () {
      if (mounted && generation == _generation) _requestQuote();
    });
    setState(() {
      _quote = null;
      _quoting = true;
    });
  }

  @override
  Widget build(BuildContext context) => Theme(
        data: _darkTheme(context),
        child: Scaffold(
          appBar: AppBar(title: const Text('할인 선택')),
          body: SafeArea(
            child: _loadingWallet
                ? const Center(child: CircularProgressIndicator())
                : ListView(
                    padding: const EdgeInsets.fromLTRB(18, 4, 18, 112),
                    children: [
                      Text(widget.productName,
                          style: AppTextStyles.screenTitle),
                      const SizedBox(height: 5),
                      Text('결제 전에 수량과 쿠폰·포인트를 선택해 주세요.',
                          style: AppTextStyles.caption),
                      const SizedBox(height: 20),
                      _QuantityStepper(
                        quantity: _quantity,
                        max: widget.maxQuantity,
                        voucherCount:
                            (widget.unitVoucherCount + widget.unitBonusCount) *
                                _quantity,
                        bonusCount: widget.unitBonusCount * _quantity,
                        onChanged: _changeQuantity,
                      ),
                      const SizedBox(height: 24),
                      Text('쿠폰', style: AppTextStyles.cardTitle),
                      const SizedBox(height: 10),
                      _NoCouponTile(
                        selected: _coupon == null,
                        onTap: () {
                          setState(() => _coupon = null);
                          _requestQuote();
                        },
                      ),
                      if (_couponWarning != null) ...[
                        const SizedBox(height: 8),
                        Row(children: [
                          Expanded(
                            child: Text(
                              _couponWarning!,
                              key: const Key('coupon-warning'),
                              style: AppTextStyles.caption,
                            ),
                          ),
                          TextButton(
                            onPressed: _load,
                            child: const Text('다시 시도'),
                          ),
                        ]),
                      ],
                      if (_wallet != null)
                        for (final coupon in [
                          ..._wallet!.issued,
                          ..._wallet!.items,
                        ]) ...[
                          const SizedBox(height: 12),
                          CouponTicketCard(
                            coupon: coupon,
                            merchantName: _wallet!.merchantName,
                            selected: _coupon?.id == coupon.id,
                            onTap: () {
                              setState(() => _coupon = coupon);
                              _requestQuote();
                            },
                          ),
                        ],
                      const SizedBox(height: 24),
                      Row(children: [
                        Expanded(
                            child: Text('포인트', style: AppTextStyles.cardTitle)),
                        Text('보유 ${couponWon(widget.pointBalance)}',
                            style: AppTextStyles.caption),
                      ]),
                      const SizedBox(height: 10),
                      TextField(
                        key: const Key('point-entry'),
                        controller: _points,
                        onChanged: _onPointChanged,
                        keyboardType: TextInputType.number,
                        inputFormatters: [
                          FilteringTextInputFormatter.digitsOnly
                        ],
                        decoration: InputDecoration(
                          suffixText: 'P',
                          filled: true,
                          fillColor: AppColors.card,
                          hintText: '0',
                          border: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(16),
                              borderSide:
                                  BorderSide(color: AppColors.line)),
                          suffixIcon: TextButton(
                            key: const Key('max-points'),
                            onPressed: () {
                              _points.text = '${widget.pointBalance}';
                              _points.selection = TextSelection.collapsed(
                                  offset: _points.text.length);
                              _requestQuote();
                            },
                            child: const Text('최대'),
                          ),
                        ),
                      ),
                      const SizedBox(height: 22),
                      _QuoteCard(quote: _quote, loading: _quoting),
                      if (_error != null) ...[
                        const SizedBox(height: 12),
                        Text(_error!,
                            key: const Key('quote-error'),
                            style: TextStyle(color: AppColors.danger)),
                      ],
                    ],
                  ),
          ),
          bottomNavigationBar: _loadingWallet
              ? null
              : SafeArea(
                  minimum: const EdgeInsets.fromLTRB(18, 8, 18, 14),
                  child: SizedBox(
                    height: 54,
                    child: FilledButton(
                      key: const Key('continue-to-payment'),
                      style: FilledButton.styleFrom(
                        backgroundColor: AppColors.blue,
                        foregroundColor: AppColors.onPrimary,
                        disabledBackgroundColor:
                            AppColors.blue.withValues(alpha: .42),
                        disabledForegroundColor: AppColors.fg2,
                      ),
                      onPressed: _quote == null || _quoting
                          ? null
                          : () => Navigator.of(context).pop(CheckoutSelection(
                              couponId: _coupon?.isIssued == true
                                  ? null
                                  : _coupon?.id,
                              userCouponId: _coupon?.userCouponId,
                              pointAmount: _pointIntent,
                              quantity: _quantity)),
                      child: Text(_quote == null
                          ? '금액 확인 중...'
                          : _quote!.amount == 0
                              ? '포인트로 구매하기'
                              : '${couponWon(_quote!.amount)} 결제하기'),
                    ),
                  ),
                ),
        ),
      );
}

class _NoCouponTile extends StatelessWidget {
  const _NoCouponTile({required this.selected, required this.onTap});
  final bool selected;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.card,
        borderRadius: BorderRadius.circular(16),
        child: ListTile(
          key: const Key('no-coupon'),
          onTap: onTap,
          shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: BorderSide(
                  color: selected ? AppColors.blueSoft : AppColors.line)),
          leading: Icon(
              selected ? Icons.check_circle_rounded : Icons.circle_outlined,
              color: selected ? AppColors.blueSoft : AppColors.fg2),
          title: Text('쿠폰 사용 안 함', style: AppTextStyles.body),
        ),
      );
}

class _QuoteCard extends StatelessWidget {
  const _QuoteCard({required this.quote, required this.loading});
  final VoucherQuote? quote;
  final bool loading;
  @override
  Widget build(BuildContext context) => Container(
        key: const Key('server-quote'),
        padding: const EdgeInsets.all(18),
        decoration: BoxDecoration(
            color: AppColors.card,
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: AppColors.line)),
        child: loading || quote == null
            ? const SizedBox(
                height: 88, child: Center(child: CircularProgressIndicator()))
            : Column(children: [
                if (quote!.totalCount != null) ...[
                  _AmountRow(
                      '수량',
                      '${quote!.quantity}개 · 식권 ${quote!.totalCount}장',
                      key: const Key('quote-quantity')),
                  const SizedBox(height: 10),
                ],
                if (quote!.subsidyAmount > 0) ...[
                  _AmountRow('상품 금액',
                      couponWon(quote!.listAmount ?? quote!.grossAmount)),
                  const SizedBox(height: 10),
                  _AmountRow(
                      quote!.restaurantSubsidyAmount > 0
                          ? '회사·식당 지원'
                          : '회사 지원',
                      '-${couponWon(quote!.subsidyAmount)}',
                      accent: true),
                  const SizedBox(height: 10),
                  _AmountRow('직원 부담', couponWon(quote!.grossAmount)),
                ] else
                  _AmountRow('상품 금액', couponWon(quote!.grossAmount)),
                const SizedBox(height: 10),
                _AmountRow(
                    '쿠폰 할인', '-${couponWon(quote!.couponDiscountAmount)}',
                    accent: true),
                const SizedBox(height: 10),
                _AmountRow('포인트 사용', '-${couponWon(quote!.pointAmount)}',
                    accent: true),
                Divider(height: 28, color: AppColors.line),
                _AmountRow('최종 결제', couponWon(quote!.amount), total: true),
              ]),
      );
}

class _QuantityStepper extends StatelessWidget {
  const _QuantityStepper({
    required this.quantity,
    required this.max,
    required this.voucherCount,
    required this.bonusCount,
    required this.onChanged,
  });

  final int quantity;
  final int max;
  final int voucherCount;
  final int bonusCount;
  final ValueChanged<int> onChanged;

  @override
  Widget build(BuildContext context) => Container(
        key: const Key('quantity-stepper'),
        padding: const EdgeInsets.fromLTRB(16, 10, 8, 10),
        decoration: BoxDecoration(
            color: AppColors.card,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: AppColors.line)),
        child: Row(children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('수량', style: AppTextStyles.cardTitle),
                const SizedBox(height: 3),
                Text(
                  bonusCount > 0
                      ? '식권 $voucherCount장 (보너스 $bonusCount장 포함)'
                      : '식권 $voucherCount장',
                  key: const Key('quantity-voucher-count'),
                  style: AppTextStyles.caption,
                ),
              ],
            ),
          ),
          IconButton(
            key: const Key('quantity-decrease'),
            tooltip: '수량 줄이기',
            onPressed: quantity > 1 ? () => onChanged(-1) : null,
            icon: const Icon(Icons.remove_circle_outline_rounded),
            color: AppColors.blueSoft,
            disabledColor: AppColors.fg2.withValues(alpha: .4),
          ),
          SizedBox(
            width: 44,
            child: Text('$quantity',
                key: const Key('quantity-value'),
                textAlign: TextAlign.center,
                semanticsLabel: '수량 $quantity개',
                style: TextStyle(
                    color: AppColors.fg,
                    fontSize: 20,
                    fontWeight: FontWeight.w800)),
          ),
          IconButton(
            key: const Key('quantity-increase'),
            tooltip: '수량 늘리기',
            onPressed: quantity < max ? () => onChanged(1) : null,
            icon: const Icon(Icons.add_circle_outline_rounded),
            color: AppColors.blueSoft,
            disabledColor: AppColors.fg2.withValues(alpha: .4),
          ),
        ]),
      );
}

class _AmountRow extends StatelessWidget {
  const _AmountRow(this.label, this.value,
      {super.key, this.accent = false, this.total = false});
  final String label;
  final String value;
  final bool accent;
  final bool total;
  @override
  Widget build(BuildContext context) => Row(children: [
        Expanded(
            child: Text(label,
                style:
                    total ? AppTextStyles.cardTitle : AppTextStyles.caption)),
        Text(value,
            style: TextStyle(
                color: accent ? AppColors.blueSoft : AppColors.fg,
                fontSize: total ? 20 : 13,
                fontWeight: FontWeight.w800)),
      ]);
}

class _LoadError extends StatelessWidget {
  const _LoadError({required this.error, required this.onRetry});
  final Object? error;
  final VoidCallback onRetry;
  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(friendlyLoadError(error ?? ''),
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.danger)),
            const SizedBox(height: 14),
            OutlinedButton(onPressed: onRetry, child: const Text('다시 불러오기')),
          ]),
        ),
      );
}

class _EmptyCoupons extends StatelessWidget {
  const _EmptyCoupons();
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(vertical: 44, horizontal: 20),
        decoration: BoxDecoration(
            color: AppColors.card,
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: AppColors.line)),
        child: Column(children: [
          Icon(Icons.confirmation_number_outlined,
              color: AppColors.fg2, size: 36),
          const SizedBox(height: 12),
          Text('사용 가능한 쿠폰이 없어요', style: AppTextStyles.cardTitle),
          const SizedBox(height: 5),
          Text('새 쿠폰이 생기면 이곳에 표시됩니다.', style: AppTextStyles.caption),
        ]),
      );
}
