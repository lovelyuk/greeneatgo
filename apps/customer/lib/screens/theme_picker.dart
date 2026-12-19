import 'package:flutter/material.dart';

import '../theme/app_colors.dart';
import '../theme/app_theme_controller.dart';

/// 내정보 → 화면 테마. Lists every look with a small preview; picking one redraws the whole app in it.
Future<void> showAppThemePicker(BuildContext context) => showModalBottomSheet<void>(
      context: context,
      backgroundColor: AppColors.card,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(18, 18, 18, 14),
          child: SingleChildScrollView(
              child: Column(
            key: const ValueKey('theme-picker'),
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('화면 테마',
                  style: TextStyle(
                      color: AppColors.fg,
                      fontSize: 18,
                      fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              Text('고르면 바로 바뀌고, 이 폰에 저장돼요.',
                  style: TextStyle(
                      color: AppColors.fg2,
                      fontSize: 13,
                      fontWeight: FontWeight.w600)),
              const SizedBox(height: 14),
              // 선택 안 함: the look the restaurant set in its admin page.
              _ThemeOption(
                optionKey: 'auto',
                palette: AppThemeController.restaurantPalette,
                label: '선택 안 함',
                blurb:
                    '식당이 정한 테마를 따라요 (지금: ${AppThemeController.restaurantPalette.label})',
                selected: AppThemeController.followsRestaurant,
                onTap: () async {
                  Navigator.of(sheet).pop();
                  if (!AppThemeController.followsRestaurant) {
                    await AppThemeController.select(null);
                  }
                },
              ),
              for (final palette in AppPalette.all)
                _ThemeOption(
                  optionKey: palette.id,
                  palette: palette,
                  label: palette.label,
                  blurb: palette.blurb,
                  selected: palette.id == AppThemeController.choice,
                  onTap: () async {
                    Navigator.of(sheet).pop();
                    if (palette.id != AppThemeController.choice) {
                      await AppThemeController.select(palette);
                    }
                  },
                ),
            ],
          )),
        ),
      ),
    );

class _ThemeOption extends StatelessWidget {
  const _ThemeOption(
      {required this.optionKey,
      required this.palette,
      required this.label,
      required this.blurb,
      required this.selected,
      required this.onTap});
  final String optionKey;
  final String label;
  final String blurb;
  final AppPalette palette;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 8),
        child: Semantics(
          button: true,
          selected: selected,
          label: '$label 테마',
          child: InkWell(
            key: ValueKey('theme-option-$optionKey'),
            onTap: onTap,
            borderRadius: BorderRadius.circular(16),
            child: Container(
              padding: const EdgeInsets.all(9),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                    color: selected ? AppColors.fg : AppColors.line,
                    width: selected ? 2 : 1),
              ),
              child: Row(
                children: [
                  _Swatch(palette),
                  const SizedBox(width: 14),
                  Expanded(
                    child: ExcludeSemantics(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(label,
                              style: TextStyle(
                                  color: AppColors.fg,
                                  fontSize: 15.5,
                                  fontWeight: FontWeight.w800)),
                          const SizedBox(height: 2),
                          Text(blurb,
                              style: TextStyle(
                                  color: AppColors.fg2,
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w600)),
                        ],
                      ),
                    ),
                  ),
                  if (selected)
                    Icon(Icons.check_circle_rounded,
                        color: AppColors.fg, size: 24),
                ],
              ),
            ),
          ),
        ),
      );
}

/// A tiny picture of the look: its page colour, a card, the primary colour and a line of text.
class _Swatch extends StatelessWidget {
  const _Swatch(this.palette);
  final AppPalette palette;

  @override
  Widget build(BuildContext context) => Container(
        width: 64,
        height: 48,
        padding: const EdgeInsets.all(6),
        decoration: BoxDecoration(
          color: palette.bg,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: palette.line),
        ),
        child: Row(
          children: [
            Expanded(
              child: Container(
                decoration: BoxDecoration(
                  color: palette.card,
                  borderRadius: BorderRadius.circular(5),
                  border: Border.all(color: palette.line),
                ),
                alignment: Alignment.center,
                child: Container(
                    width: 16,
                    height: 4,
                    decoration: BoxDecoration(
                        color: palette.fg,
                        borderRadius: BorderRadius.circular(2))),
              ),
            ),
            const SizedBox(width: 5),
            Container(
              width: 16,
              decoration: BoxDecoration(
                  color: palette.blue, borderRadius: BorderRadius.circular(5)),
            ),
          ],
        ),
      );
}
