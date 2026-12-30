import 'dart:ui';

import 'package:flutter/material.dart';

import '../theme/app_colors.dart';
import '../theme/app_theme.dart';

enum TicketState { active, expiring, empty }

enum AmountStyle { neg, plus, muted, plain }

enum MealSlot { lunch, dinner, grant, refund }

/// Home wallet card: split-flap board of the remaining voucher count
/// (design 19 "플립 전광판", color 05 "블루 시그널"). Web `/shop` mirrors it in
/// `PurchaseDashboard.jsx` + `purchase.css` (`.meal-ticket`).
class MealTicketCard extends StatelessWidget {
  const MealTicketCard({
    super.key,
    required this.remainingCountLabel,
    required this.caption,
    required this.monthUsage,
    required this.onTapQr,
    this.onBuyTicket,
    this.couponCountLabel = '-',
    this.pointBalanceLabel = '-',
    this.state = TicketState.active,
    this.top,
    this.balance,
    this.balanceSemantics,
    this.headerLabel = '남은 식권',
    this.notice,
  });

  final String remainingCountLabel;
  final String caption;
  final String monthUsage;
  final VoidCallback onTapQr;
  final VoidCallback? onBuyTicket;
  final String couponCountLabel;
  final String pointBalanceLabel;
  final TicketState state;

  /// Shown above the card header (ledger employees: 회사 / 개인 tabs).
  final Widget? top;

  /// Replaces the big voucher count (ledger employees: company allowance status).
  final Widget? balance;
  final String? balanceSemantics;
  final String headerLabel;

  /// Shown under the count, e.g. why there is no number (the caption is only read aloud).
  final String? notice;

  @override
  Widget build(BuildContext context) {
    final empty = state == TicketState.empty;
    final hasBalance = remainingCountLabel != '-';
    final balanceSemantics = hasBalance ? '$remainingCountLabel장' : '해당 없음';
    final hero = AppPalette.current.hero;
    final solid = hero == AppHero.solid;
    final flip = hero == AppHero.flip;
    // On the solid card everything sits on the primary colour.
    final dim = solid ? AppColors.onPrimary.withValues(alpha: .62) : AppColors.flipDim;
    final strong = solid ? AppColors.onPrimary : AppColors.flipStrong;
    final cardColor = flip
        ? AppColors.bg
        : solid
            ? AppColors.blue
            : AppColors.card;
    final label = TextStyle(
      color: dim,
      fontSize: 11,
      fontWeight: FontWeight.w700,
      letterSpacing: flip ? 3 : 1.2,
    );
    final ticket = hero == AppHero.ticket;
    return Semantics(
      container: true,
      label:
          '${this.balanceSemantics ?? '남은 식권 $balanceSemantics'}, 보유 쿠폰 $couponCountLabel, 보유 포인트 $pointBalanceLabel, $caption, 이번 달 사용 $monthUsage',
      child: Container(
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
        decoration: BoxDecoration(
          color: cardColor,
          border: Border.all(
            color: state == TicketState.expiring
                ? AppColors.gold
                : solid
                    ? AppColors.blue
                    : AppColors.flipBorder,
            width: state == TicketState.expiring ? 2 : 1,
          ),
          borderRadius: BorderRadius.circular(AppRadii.card),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (top != null) top!,
            ExcludeSemantics(
              child: Row(
                children: [
                  Expanded(child: Text('MEAL TICKETS', style: label)),
                  Text(headerLabel, style: label),
                ],
              ),
            ),
            const SizedBox(height: 14),
            if (balance != null)
              ExcludeSemantics(child: balance!)
            else if (!flip)
              ExcludeSemantics(
                child: _PlainBalance(
                  label: remainingCountLabel,
                  hasUnit: hasBalance,
                  color: empty
                      ? dim
                      : solid
                          ? AppColors.onPrimary
                          : hero == AppHero.plain && !AppPalette.current.darkCta
                              ? AppColors.blueSoft
                              : AppColors.fg,
                  unitColor: dim,
                  stamp: ticket,
                ),
              )
            else
            ExcludeSemantics(
              child: Align(
                alignment: Alignment.centerLeft,
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Row(
                    key: const ValueKey('ticket-balance-baseline'),
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
                      for (final (i, ch) in remainingCountLabel.characters.indexed) ...[
                        if (i > 0) const SizedBox(width: 6),
                        _FlipTile(
                          key: ValueKey('ticket-balance-digit-$i'),
                          char: ch,
                          color: empty ? AppColors.flipDim : AppColors.flipDigit,
                        ),
                      ],
                      if (hasBalance) ...[
                        const SizedBox(width: 8),
                        Text(
                          '장',
                          key: const ValueKey('ticket-balance-unit'),
                          textScaler: TextScaler.noScaling,
                          style: TextStyle(
                            color: AppColors.flipDim,
                            fontSize: 16,
                            fontWeight: FontWeight.w700,
                            height: 1,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
            if (notice != null) ...[
              const SizedBox(height: 10),
              ExcludeSemantics(
                child: Text(
                  notice!,
                  key: const ValueKey('ticket-notice'),
                  style: TextStyle(
                      color: strong, fontSize: 13, fontWeight: FontWeight.w700),
                ),
              ),
            ],
            const SizedBox(height: 14),
            Wrap(
              spacing: 14,
              runSpacing: 4,
              children: [
                _FlipMetric(
                  label: '쿠폰',
                  value: couponCountLabel == '-' ? '-' : '$couponCountLabel장',
                  valueKey: const ValueKey('ticket-coupon-count'),
                  dim: dim,
                  strong: strong,
                ),
                _FlipMetric(
                  label: '포인트',
                  value: pointBalanceLabel,
                  valueKey: const ValueKey('ticket-point-balance'),
                  dim: dim,
                  strong: strong,
                ),
                _FlipMetric(
                  label: '이번 달',
                  value: monthUsage,
                  valueKey: const ValueKey('ticket-month-usage'),
                  dim: dim,
                  strong: strong,
                ),
              ],
            ),
            if (ticket) ...[
              const SizedBox(height: 14),
              // The tear line of a paper ticket: the stub below holds the buttons.
              SizedBox(
                height: 2,
                child: CustomPaint(
                    painter: DashedLinePainter(color: AppColors.ticketLine)),
              ),
            ],
            const SizedBox(height: 14),
            Row(
              children: [
                if (onBuyTicket != null) ...[
                  Expanded(
                    child: _TicketActionButton(
                      key: const ValueKey('buy-ticket-button'),
                      onPressed: onBuyTicket!,
                      backgroundColor:
                          solid ? AppColors.card : AppColors.flipTile,
                      foregroundColor:
                          solid ? AppColors.fg : AppColors.flipStrong,
                      borderColor: solid ? null : AppColors.flipBorder,
                      icon: Icons.shopping_bag_outlined,
                      label: '식권 구매',
                    ),
                  ),
                  const SizedBox(width: 8),
                ],
                Expanded(
                  child: _TicketActionButton(
                    key: const ValueKey('use-ticket-qr-button'),
                    onPressed: onTapQr,
                    backgroundColor: solid
                        ? AppColors.fg
                        : empty
                            ? AppColors.flipTile
                            : AppColors.cta,
                    foregroundColor: solid
                        ? AppColors.card
                        : empty
                            ? AppColors.flipStrong
                            : AppColors.onCta,
                    borderColor: empty && !solid ? AppColors.flipBorder : null,
                    icon: Icons.qr_code_rounded,
                    label: 'QR 사용하기',
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// The number of vouchers left as one big figure (the light looks). Fixed size like the flip tiles,
/// and the row shrinks as a whole when the number is long.
class _PlainBalance extends StatelessWidget {
  const _PlainBalance({
    required this.label,
    required this.hasUnit,
    required this.color,
    required this.unitColor,
    this.stamp = false,
  });

  final String label;
  final bool hasUnit;
  final Color color;
  final Color unitColor;

  /// The paper-ticket look prints a round stamp beside the number.
  final bool stamp;

  @override
  Widget build(BuildContext context) => Row(
        children: [
          Expanded(
            child: Align(
              alignment: Alignment.centerLeft,
              child: FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Row(
                  key: const ValueKey('ticket-balance-baseline'),
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.baseline,
                  textBaseline: TextBaseline.alphabetic,
                  children: [
                    Text(
                      label,
                      key: const ValueKey('ticket-balance-number'),
                      textScaler: TextScaler.noScaling,
                      style: TextStyle(
                        color: color,
                        fontSize: 68,
                        fontWeight: FontWeight.w800,
                        height: 1,
                        letterSpacing: -2,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                    if (hasUnit) ...[
                      const SizedBox(width: 6),
                      Text(
                        '장',
                        key: const ValueKey('ticket-balance-unit'),
                        textScaler: TextScaler.noScaling,
                        style: TextStyle(
                          color: unitColor,
                          fontSize: 22,
                          fontWeight: FontWeight.w800,
                          height: 1,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
          if (stamp)
            Transform.rotate(
              angle: -.2,
              child: Container(
                width: 62,
                height: 62,
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(
                      color: AppColors.blue.withValues(alpha: .75), width: 2.5),
                ),
                child: Text(
                  '밥대리\n식권',
                  textAlign: TextAlign.center,
                  textScaler: TextScaler.noScaling,
                  style: TextStyle(
                    color: AppColors.blue.withValues(alpha: .85),
                    fontSize: 12.5,
                    height: 1.15,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
            ),
        ],
      );
}

/// One split-flap tile. Size is fixed (not text-scaled) so the board keeps
/// its proportions; the whole row scales down via FittedBox if needed.
class _FlipTile extends StatelessWidget {
  const _FlipTile({super.key, required this.char, required this.color});

  final String char;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        width: 62,
        height: 84,
        decoration: BoxDecoration(
          color: AppColors.flipTile,
          border: Border.all(color: AppColors.flipBorder),
          borderRadius: BorderRadius.circular(8),
        ),
        child: Stack(
          alignment: Alignment.center,
          children: [
            Text(
              char,
              textScaler: TextScaler.noScaling,
              style: TextStyle(
                color: color,
                fontSize: 56,
                fontWeight: FontWeight.w800,
                height: 1,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
            Positioned(
              left: 0,
              right: 0,
              child: SizedBox(
                height: 1,
                child: ColoredBox(color: AppColors.bg),
              ),
            ),
          ],
        ),
      );
}

class _FlipMetric extends StatelessWidget {
  const _FlipMetric({
    required this.label,
    required this.value,
    required this.valueKey,
    this.dim,
    this.strong,
  });

  final String label;
  final String value;
  final Key valueKey;
  final Color? dim;
  final Color? strong;

  @override
  Widget build(BuildContext context) => Row(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.baseline,
        textBaseline: TextBaseline.alphabetic,
        children: [
          Text(
            label,
            style: TextStyle(
              color: dim ?? AppColors.flipDim,
              fontSize: 12,
              fontWeight: FontWeight.w600,
            ),
          ),
          const SizedBox(width: 3),
          // Wraps (never overflows) when a long month total meets large text.
          Flexible(
            child: Text(
              value,
              key: valueKey,
              style: TextStyle(
                color: strong ?? AppColors.flipStrong,
                fontSize: 12,
                fontWeight: FontWeight.w800,
              ),
            ),
          ),
        ],
      );
}

class _TicketActionButton extends StatelessWidget {
  const _TicketActionButton({
    super.key,
    required this.onPressed,
    required this.backgroundColor,
    required this.foregroundColor,
    required this.icon,
    required this.label,
    this.borderColor,
  });

  final VoidCallback onPressed;
  final Color backgroundColor;
  final Color foregroundColor;
  final Color? borderColor;
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) => SizedBox(
        height: 48,
        child: FilledButton(
          onPressed: onPressed,
          style: FilledButton.styleFrom(
            backgroundColor: backgroundColor,
            foregroundColor: foregroundColor,
            minimumSize: const Size.fromHeight(48),
            maximumSize: const Size.fromHeight(48),
            padding: const EdgeInsets.symmetric(horizontal: 10),
            side: borderColor == null ? null : BorderSide(color: borderColor!),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(AppRadii.button),
            ),
          ),
          // Label shrinks instead of overflowing at large text scales.
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 18, color: foregroundColor),
              const SizedBox(width: 6),
              Flexible(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Text(
                    label,
                    maxLines: 1,
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      );
}

/// Reusable ticket silhouette with opposing semicircular perforation notches.
class TicketClipper extends CustomClipper<Path> {
  const TicketClipper({
    required this.notchY,
    double? cornerRadius,
    this.notchRadius = 11,
  }) : cornerRadius = cornerRadius ?? 22;

  final double notchY;
  final double cornerRadius;
  final double notchRadius;

  @override
  Path getClip(Size size) {
    final radius = cornerRadius;
    final notch = notchRadius;
    final y = notchY.clamp(notch, size.height - notch).toDouble();
    final path = Path()
      ..moveTo(radius, 0)
      ..lineTo(size.width - radius, 0)
      ..quadraticBezierTo(size.width, 0, size.width, radius)
      ..lineTo(size.width, y - notch)
      ..arcToPoint(Offset(size.width, y + notch),
          radius: Radius.circular(notch), clockwise: false)
      ..lineTo(size.width, size.height - radius)
      ..quadraticBezierTo(
          size.width, size.height, size.width - radius, size.height)
      ..lineTo(radius, size.height)
      ..quadraticBezierTo(0, size.height, 0, size.height - radius)
      ..lineTo(0, y + notch)
      ..arcToPoint(Offset(0, y - notch),
          radius: Radius.circular(notch), clockwise: false)
      ..lineTo(0, radius)
      ..quadraticBezierTo(0, 0, radius, 0)
      ..close();
    return path;
  }

  @override
  bool shouldReclip(covariant TicketClipper oldClipper) =>
      notchY != oldClipper.notchY ||
      cornerRadius != oldClipper.cornerRadius ||
      notchRadius != oldClipper.notchRadius;
}

class DashedLinePainter extends CustomPainter {
  DashedLinePainter({
    Color? color,
    this.strokeWidth = 2,
  }) : color = color ?? AppColors.ticketLine;

  final Color color;
  final double strokeWidth;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = strokeWidth;
    const dash = 6.0;
    const gap = 5.0;
    for (double x = 0; x < size.width; x += dash + gap) {
      canvas.drawLine(
        Offset(x, strokeWidth / 2),
        Offset((x + dash).clamp(0, size.width).toDouble(), strokeWidth / 2),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(covariant DashedLinePainter oldDelegate) =>
      color != oldDelegate.color || strokeWidth != oldDelegate.strokeWidth;
}

class StackedCardGroup extends StatelessWidget {
  const StackedCardGroup({super.key, required this.children});
  final List<StackedCard> children;

  @override
  Widget build(BuildContext context) => Column(
        children: [
          for (var i = 0; i < children.length; i++)
            Transform.translate(
              offset: const Offset(0, -14),
              child: Padding(
                padding:
                    EdgeInsets.only(bottom: i == children.length - 1 ? 0 : 0),
                child: children[i],
              ),
            ),
        ],
      );
}

class StackedCard extends StatelessWidget {
  const StackedCard({
    super.key,
    this.leadingIcon,
    required this.title,
    this.subtitle,
    this.trailing,
    this.footer,
  });

  final Widget? leadingIcon;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final Widget? footer;

  @override
  Widget build(BuildContext context) => Container(
        constraints: BoxConstraints(minHeight: footer == null ? 90 : 118),
        padding: const EdgeInsets.fromLTRB(18, 26, 18, 16),
        decoration: BoxDecoration(
          color: AppColors.card,
          borderRadius: BorderRadius.circular(AppRadii.card),
          border: Border.all(color: AppColors.line),
        ),
        child: Column(
          children: [
            Row(
              children: [
                if (leadingIcon != null) ...[
                  leadingIcon!,
                  const SizedBox(width: 12),
                ],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, style: AppTextStyles.cardTitle),
                      if (subtitle != null) ...[
                        const SizedBox(height: 4),
                        Text(subtitle!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppTextStyles.caption),
                      ],
                    ],
                  ),
                ),
                if (trailing != null) ...[
                  const SizedBox(width: 10),
                  trailing!,
                ],
              ],
            ),
            if (footer != null) ...[
              const SizedBox(height: 15),
              footer!,
            ],
          ],
        ),
      );
}

class AppProgressBar extends StatelessWidget {
  const AppProgressBar({
    super.key,
    required this.value,
    required this.leftCaption,
    required this.rightCaption,
  });
  final double value;
  final String leftCaption;
  final String rightCaption;

  @override
  Widget build(BuildContext context) => Column(
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(3),
            child: LinearProgressIndicator(
              value: value.clamp(0, 1),
              minHeight: 6,
              backgroundColor: AppColors.progressTrack,
              valueColor: AlwaysStoppedAnimation(AppColors.blue),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(child: Text(leftCaption, style: AppTextStyles.caption)),
              Text(rightCaption, style: AppTextStyles.caption),
            ],
          ),
        ],
      );
}

class TxListItem extends StatelessWidget {
  const TxListItem({
    super.key,
    required this.slot,
    required this.title,
    required this.subtitle,
    required this.amount,
    required this.style,
    this.showDivider = true,
  });
  final MealSlot slot;
  final String title;
  final String subtitle;
  final String amount;
  final AmountStyle style;
  final bool showDivider;

  Color get _amountColor => switch (style) {
        AmountStyle.neg => AppColors.danger,
        AmountStyle.plus => AppColors.blueSoft,
        AmountStyle.muted => AppColors.fg2,
        AmountStyle.plain => AppColors.fg,
      };

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(vertical: 13),
        decoration: BoxDecoration(
          border: showDivider
              ? Border(top: BorderSide(color: AppColors.lineSoft))
              : null,
        ),
        child: Row(
          children: [
            _SlotBadge(slot: slot),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.body),
                  const SizedBox(height: 4),
                  Text(subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.caption),
                ],
              ),
            ),
            const SizedBox(width: 10),
            Text(amount,
                style: TextStyle(
                    color: _amountColor,
                    fontSize: 14,
                    fontWeight: FontWeight.w800)),
          ],
        ),
      );
}

class _SlotBadge extends StatelessWidget {
  const _SlotBadge({required this.slot});
  final MealSlot slot;

  @override
  Widget build(BuildContext context) {
    final (label, fg, bg) = switch (slot) {
      MealSlot.lunch => (
          '중',
          AppColors.gold,
          AppColors.gold.withValues(alpha: .15)
        ),
      MealSlot.dinner => ('석', AppColors.dinnerText, AppColors.cardHi),
      MealSlot.grant => (
          '＋',
          AppColors.blueSoft,
          AppColors.blue.withValues(alpha: .13)
        ),
      MealSlot.refund => ('↩', AppColors.fg2, AppColors.cardHi),
    };
    return Container(
      width: 36,
      height: 36,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Text(label,
          style:
              TextStyle(color: fg, fontSize: 14, fontWeight: FontWeight.w800)),
    );
  }
}

class SectionHeader extends StatelessWidget {
  const SectionHeader(
      {super.key, required this.title, this.leading, this.onViewAll});
  final String title;
  final Widget? leading;
  final VoidCallback? onViewAll;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 22),
        child: Row(
          children: [
            if (leading != null) ...[
              leading!,
              const SizedBox(width: 8),
            ],
            Expanded(
              child: Text(title,
                  style: TextStyle(
                      color: AppColors.fg,
                      fontSize: 14,
                      fontWeight: FontWeight.w800)),
            ),
            if (onViewAll != null)
              TextButton(
                onPressed: onViewAll,
                style: TextButton.styleFrom(
                  foregroundColor: AppColors.fg2,
                  minimumSize: const Size(48, 48),
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                ),
                child: const Text('전체보기 ›',
                    style:
                        TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
              ),
          ],
        ),
      );
}

class AppTabBar extends StatelessWidget {
  const AppTabBar({
    super.key,
    required this.index,
    required this.onChanged,
    this.items = tabs,
  });
  final int index;
  final ValueChanged<int> onChanged;
  final List<(IconData, String)> items;

  static const tabs = [
    (Icons.home_rounded, '홈'),
    (Icons.shopping_bag_rounded, '구매'),
    (Icons.qr_code_scanner_rounded, 'QR'),
    (Icons.receipt_long_rounded, '내역'),
    (Icons.person_rounded, '내정보'),
  ];

  @override
  Widget build(BuildContext context) => ClipRRect(
        borderRadius: BorderRadius.circular(26),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 14, sigmaY: 14),
          child: Container(
            height: 64,
            decoration: BoxDecoration(
              color: AppColors.card.withValues(alpha: .95),
              borderRadius: BorderRadius.circular(26),
              border: Border.all(color: AppColors.line),
            ),
            child: Row(
              children: [
                for (var i = 0; i < items.length; i++)
                  Expanded(
                    child: Semantics(
                      selected: index == i,
                      label: '${items[i].$2} 탭',
                      button: true,
                      child: InkWell(
                        onTap: () => onChanged(i),
                        child: AppPalette.current.raisedQrTab &&
                                items[i].$2 == 'QR'
                            ? Center(
                                child: Container(
                                  width: 50,
                                  height: 50,
                                  decoration: BoxDecoration(
                                    color: AppColors.brand,
                                    borderRadius: BorderRadius.circular(17),
                                    boxShadow: const [
                                      BoxShadow(
                                          color: Color(0x26000000),
                                          blurRadius: 8,
                                          offset: Offset(0, 3)),
                                    ],
                                  ),
                                  child: Icon(items[i].$1,
                                      size: 26, color: AppColors.onPrimary),
                                ),
                              )
                            : Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          children: [
                            Icon(items[i].$1,
                                size: 21,
                                color: index == i
                                    ? AppColors.blueSoft
                                    : AppColors.fg2.withValues(alpha: .5)),
                            const SizedBox(height: 4),
                            Text(items[i].$2,
                                style: TextStyle(
                                    color: index == i
                                        ? AppColors.blueSoft
                                        : AppColors.fg2.withValues(alpha: .5),
                                    fontSize: 10,
                                    fontWeight: FontWeight.w700)),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
}

class DarkCard extends StatelessWidget {
  const DarkCard(
      {super.key,
      required this.child,
      this.padding = const EdgeInsets.all(18)});
  final Widget child;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) => Container(
        padding: padding,
        decoration: BoxDecoration(
          color: AppColors.card,
          borderRadius: BorderRadius.circular(AppRadii.card),
          border: Border.all(color: AppColors.line),
        ),
        child: child,
      );
}
