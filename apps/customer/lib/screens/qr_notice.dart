import 'package:flutter/material.dart';

import '../theme/app_colors.dart';
import '../theme/app_theme.dart';

/// Shown in the QR's place when a QR would only be refused at the counter:
/// no vouchers left, or the company allowance cannot pay right now. It says
/// why and offers the one thing that helps (buy vouchers / pay with my own).
class QrNoticeScreen extends StatelessWidget {
  const QrNoticeScreen({
    super.key,
    required this.heading,
    required this.actionLabel,
    required this.onAction,
    this.actionKey,
    this.actionCaption,
    this.reason,
    this.body,
    this.hint,
    this.header,
    this.overline = 'MY QR',
    this.title = '내 식권 QR',
    this.icon = Icons.priority_high_rounded,
    this.waiting = false,
    this.onClose,
    this.showHome = false,
  });

  final String heading;

  /// Why, in one short line (meal hours, the limit that was reached).
  final String? reason;
  final String? body;

  /// Small line under the buttons.
  final String? hint;

  final String actionLabel;
  final String? actionCaption;
  final VoidCallback onAction;
  final Key? actionKey;

  /// Shown above the title (ledger employees: the 회사 장부 / 내 식권 choice).
  final Widget? header;
  final String overline;
  final String title;
  final IconData icon;

  /// True: something that passes by itself (gold). False: needs a purchase.
  final bool waiting;
  final VoidCallback? onClose;

  /// Adds a 홈으로 button under the action.
  final bool showHome;

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: AppColors.bg,
        appBar: AppBar(
          backgroundColor: AppColors.bg,
          foregroundColor: AppColors.fg,
          surfaceTintColor: AppColors.bg,
          leading: onClose == null
              ? null
              : IconButton(
                  tooltip: '홈으로',
                  onPressed: onClose,
                  icon: const Icon(Icons.arrow_back_rounded),
                ),
          title: const Text('QR 사용하기'),
        ),
        body: ListView(
          padding: const EdgeInsets.fromLTRB(18, 8, 18, 112),
          children: [
            if (header != null) ...[
              header!,
              const SizedBox(height: 16),
            ],
            Text(overline, style: AppTextStyles.overline),
            const SizedBox(height: 8),
            Text(title, style: AppTextStyles.screenTitle),
            const SizedBox(height: 18),
            Container(
              key: const ValueKey('qr-notice'),
              constraints: const BoxConstraints(minHeight: 236),
              padding: const EdgeInsets.fromLTRB(20, 26, 20, 22),
              decoration: BoxDecoration(
                color: AppColors.card,
                borderRadius: BorderRadius.circular(22),
                border: Border.all(color: AppColors.line),
              ),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Container(
                    width: 58,
                    height: 58,
                    decoration: BoxDecoration(
                      color: waiting
                          ? AppColors.gold.withValues(alpha: 0.16)
                          : AppColors.ticketPurchase,
                      shape: BoxShape.circle,
                    ),
                    child: Icon(icon,
                        color: waiting
                            ? AppColors.gold
                            : AppColors.isDark
                                ? AppColors.fg
                                : AppColors.card,
                        size: 30),
                  ),
                  const SizedBox(height: 14),
                  Text(heading,
                      key: const ValueKey('qr-notice-heading'),
                      textAlign: TextAlign.center,
                      style: TextStyle(
                          color: AppColors.fg,
                          fontSize: 19,
                          fontWeight: FontWeight.w800)),
                  if (reason != null) ...[
                    const SizedBox(height: 12),
                    Container(
                      key: const ValueKey('qr-notice-reason'),
                      padding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 9),
                      decoration: BoxDecoration(
                        color: AppColors.cardHi,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: AppColors.line),
                      ),
                      child: Text(reason!,
                          textAlign: TextAlign.center,
                          style: TextStyle(
                              color: AppColors.fg,
                              fontSize: 13.5,
                              height: 1.4,
                              fontWeight: FontWeight.w700)),
                    ),
                  ],
                  if (body != null) ...[
                    const SizedBox(height: 10),
                    Text(body!,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                            color: AppColors.fg2, fontSize: 13.5, height: 1.5)),
                  ],
                ],
              ),
            ),
            const SizedBox(height: 14),
            SizedBox(
              height: 52,
              child: FilledButton(
                key: actionKey,
                // Explicit blue: the app-wide theme primary is still olive.
                style: FilledButton.styleFrom(
                  backgroundColor: AppColors.blue,
                  foregroundColor: AppColors.onPrimary,
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16)),
                  textStyle: const TextStyle(
                      fontFamily: 'Pretendard',
                      fontSize: 15.5,
                      fontWeight: FontWeight.w800),
                ),
                onPressed: onAction,
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Text(actionLabel),
                    if (actionCaption != null) ...[
                      const SizedBox(width: 6),
                      Text(actionCaption!,
                          style: TextStyle(
                              color: AppColors.onPrimary.withValues(alpha: 0.85),
                              fontSize: 13,
                              fontWeight: FontWeight.w600)),
                    ],
                  ]),
                ),
              ),
            ),
            if (showHome && onClose != null) ...[
              const SizedBox(height: 10),
              SizedBox(
                height: 52,
                child: OutlinedButton(
                  key: const ValueKey('qr-notice-home'),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: AppColors.card,
                    foregroundColor: AppColors.fg,
                    side: BorderSide(color: AppColors.line),
                    shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16)),
                    textStyle: const TextStyle(
                        fontFamily: 'Pretendard',
                        fontSize: 15.5,
                        fontWeight: FontWeight.w800),
                  ),
                  onPressed: onClose,
                  child: const Text('홈으로'),
                ),
              ),
            ],
            if (hint != null) ...[
              const SizedBox(height: 10),
              Text(hint!,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                      color: AppColors.fg2, fontSize: 12.5, height: 1.5)),
            ],
          ],
        ),
      );
}

/// QR tab of someone who pays only with vouchers: the QR while vouchers are
/// held, [QrNoticeScreen] with a purchase button when there are none.
///
/// Decided when the tab opens (from the balance already on screen, then from a
/// fresh read) and again after a purchase. Using the last voucher on this
/// screen keeps the "used" card: it is not swapped for the notice.
class VoucherQrGate extends StatefulWidget {
  const VoucherQrGate({
    super.key,
    required this.initialBalance,
    required this.readBalance,
    required this.onBuy,
    required this.qrBuilder,
    this.onClose,
  });

  /// Vouchers held as far as the caller knows; null when unknown.
  final int? initialBalance;
  final Future<int?> Function() readBalance;
  final Future<void> Function() onBuy;
  final WidgetBuilder qrBuilder;
  final VoidCallback? onClose;

  @override
  State<VoucherQrGate> createState() => _VoucherQrGateState();
}

class _VoucherQrGateState extends State<VoucherQrGate> {
  late bool _empty = (widget.initialBalance ?? 1) <= 0;
  bool _buying = false;

  @override
  void initState() {
    super.initState();
    _judge();
  }

  Future<void> _judge() async {
    int? held;
    try {
      held = await widget.readBalance();
    } catch (_) {
      return; // Unknown: leave what is shown.
    }
    if (!mounted || held == null || (held <= 0) == _empty) return;
    setState(() => _empty = held! <= 0);
  }

  Future<void> _buy() async {
    if (_buying) return;
    _buying = true;
    try {
      await widget.onBuy();
      await _judge();
    } finally {
      _buying = false;
    }
  }

  @override
  Widget build(BuildContext context) => _empty
      ? QrNoticeScreen(
          key: const ValueKey('no-voucher-notice'),
          heading: '식권이 없어요',
          body: '식권을 구매하면 이 자리에 QR이 나와요.',
          actionLabel: '식권 구매하기',
          actionKey: const ValueKey('no-voucher-buy'),
          onAction: _buy,
          onClose: widget.onClose,
          showHome: true,
        )
      : widget.qrBuilder(context);
}
