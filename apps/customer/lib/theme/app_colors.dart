import 'package:flutter/material.dart';

/// The home card: split-flap tiles, a plain big number, a paper ticket, or a solid brand-coloured card.
enum AppHero { flip, plain, ticket, solid }

/// One look of the app: every colour the screens use, plus two corner sizes.
/// `dark` holds the values the app shipped with; the light ones give each role a colour that reads on a light page.
/// Names are historical (blue = the primary colour, limeGreen = the sign-in button, paper = the pale brand block).
class AppPalette {
  const AppPalette({
    required this.id,
    required this.label,
    required this.blurb,
    required this.isDark,
    required this.cardRadius,
    required this.buttonRadius,
    required this.hero,
    required this.raisedQrTab,
    required this.darkCta,
    required this.brandHeader,
    required this.navyBase,
    required this.navySurface,
    required this.navySurfaceAlt,
    required this.navyBorder,
    required this.navyBorderStrong,
    required this.limeGreen,
    required this.textOnLime,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
    required this.textPlaceholder,
    required this.textLink,
    required this.spinnerTrack,
    required this.bg,
    required this.card,
    required this.cardHi,
    required this.line,
    required this.lineSoft,
    required this.blue,
    required this.blueSoft,
    required this.paper,
    required this.ink,
    required this.gold,
    required this.fg,
    required this.fg2,
    required this.danger,
    required this.paperMuted,
    required this.ticketLine,
    required this.ticketPurchase,
    required this.flipTile,
    required this.flipBorder,
    required this.flipDigit,
    required this.flipDim,
    required this.flipStrong,
    required this.timeline,
    required this.progressTrack,
    required this.dinnerText,
    required this.paymentBg,
    required this.paymentSurface,
    required this.paymentLine,
    required this.paymentPrimary,
    required this.paymentPrimaryLight,
    required this.paymentCream,
    required this.paymentCreamDark,
    required this.paymentCreamInk,
    required this.paymentMuted,
    required this.paymentDanger,
    required this.onPrimary,
    required this.brand,
  });

  final String id;
  final String label;
  final String blurb;
  final bool isDark;
  final double cardRadius;
  final double buttonRadius;

  /// How the home card shows the number of vouchers left.
  final AppHero hero;

  /// The QR tab is a raised brand-coloured button in the middle of the tab bar.
  final bool raisedQrTab;

  /// The main action is a black pill instead of a primary-coloured button.
  final bool darkCta;

  /// Sign-in and QR screens open with a brand-coloured band at the top.
  final bool brandHeader;
  final Color navyBase;
  final Color navySurface;
  final Color navySurfaceAlt;
  final Color navyBorder;
  final Color navyBorderStrong;
  final Color limeGreen;
  final Color textOnLime;
  final Color textPrimary;
  final Color textSecondary;
  final Color textMuted;
  final Color textPlaceholder;
  final Color textLink;
  final Color spinnerTrack;
  final Color bg;
  final Color card;
  final Color cardHi;
  final Color line;
  final Color lineSoft;
  final Color blue;
  final Color blueSoft;
  final Color paper;
  final Color ink;
  final Color gold;
  final Color fg;
  final Color fg2;
  final Color danger;
  final Color paperMuted;
  final Color ticketLine;
  final Color ticketPurchase;
  final Color flipTile;
  final Color flipBorder;
  final Color flipDigit;
  final Color flipDim;
  final Color flipStrong;
  final Color timeline;
  final Color progressTrack;
  final Color dinnerText;
  final Color paymentBg;
  final Color paymentSurface;
  final Color paymentLine;
  final Color paymentPrimary;
  final Color paymentPrimaryLight;
  final Color paymentCream;
  final Color paymentCreamDark;
  final Color paymentCreamInk;
  final Color paymentMuted;
  final Color paymentDanger;
  final Color onPrimary;
  final Color brand;

  static const sunny = AppPalette(
    id: 'sunny',
    label: '노랑',
    blurb: '밝은 노랑과 검정 버튼',
    isDark: false,
    cardRadius: 26.0,
    buttonRadius: 28.0,
    hero: AppHero.plain,
    raisedQrTab: true,
    darkCta: true,
    brandHeader: true,
    navyBase: Color(0xFFF2EFEB),
    navySurface: Color(0xFFFFFFFF),
    navySurfaceAlt: Color(0xFFF7F4EF),
    navyBorder: Color(0xFFE4DFD8),
    navyBorderStrong: Color(0xFFE6D27A),
    limeGreen: Color(0xFFFADF4B),
    textOnLime: Color(0xFF1A1A1A),
    textPrimary: Color(0xFF1A1A1A),
    textSecondary: Color(0xFF6C6862),
    textMuted: Color(0xFF8F8A83),
    textPlaceholder: Color(0xFFB8B2AA),
    textLink: Color(0xFF6C6862),
    spinnerTrack: Color(0xFFE4DFD8),
    bg: Color(0xFFF2EFEB),
    card: Color(0xFFFFFFFF),
    cardHi: Color(0xFFF7F4EF),
    line: Color(0xFFE4DFD8),
    lineSoft: Color(0xFFEEEAE4),
    blue: Color(0xFFFADF4B),
    blueSoft: Color(0xFF6B5200),
    paper: Color(0xFFFFF3B0),
    ink: Color(0xFF1A1A1A),
    gold: Color(0xFF6B5200),
    fg: Color(0xFF1A1A1A),
    fg2: Color(0xFF6C6862),
    danger: Color(0xFFD93025),
    paperMuted: Color(0xFFE6D27A),
    ticketLine: Color(0xFFE6D27A),
    ticketPurchase: Color(0xFF6B5200),
    flipTile: Color(0xFFF7F4EF),
    flipBorder: Color(0xFFE4DFD8),
    flipDigit: Color(0xFF1A1A1A),
    flipDim: Color(0xFF8F8A83),
    flipStrong: Color(0xFF1A1A1A),
    timeline: Color(0xFFE4DFD8),
    progressTrack: Color(0xFFE4DFD8),
    dinnerText: Color(0xFF6C6862),
    paymentBg: Color(0xFFF2EFEB),
    paymentSurface: Color(0xFFFFFFFF),
    paymentLine: Color(0x14000000),
    paymentPrimary: Color(0xFFFADF4B),
    paymentPrimaryLight: Color(0xFF6B5200),
    paymentCream: Color(0xFFFFF3B0),
    paymentCreamDark: Color(0xFFE6D27A),
    paymentCreamInk: Color(0xFF1A1A1A),
    paymentMuted: Color(0xFF6C6862),
    paymentDanger: Color(0xFFD93025),
    onPrimary: Color(0xFF1A1A1A),
    brand: Color(0xFFFADF4B),
  );

  static const green = AppPalette(
    id: 'green',
    label: '화이트 그린',
    blurb: '흰 바탕에 초록',
    isDark: false,
    cardRadius: 20.0,
    buttonRadius: 14.0,
    hero: AppHero.plain,
    raisedQrTab: false,
    darkCta: false,
    brandHeader: false,
    navyBase: Color(0xFFF4F6F8),
    navySurface: Color(0xFFFFFFFF),
    navySurfaceAlt: Color(0xFFF0F3F6),
    navyBorder: Color(0xFFE3E8ED),
    navyBorderStrong: Color(0xFFBFE6D0),
    limeGreen: Color(0xFF10A05C),
    textOnLime: Color(0xFFFFFFFF),
    textPrimary: Color(0xFF17202B),
    textSecondary: Color(0xFF667281),
    textMuted: Color(0xFF8B95A1),
    textPlaceholder: Color(0xFFB4BCC6),
    textLink: Color(0xFF667281),
    spinnerTrack: Color(0xFFE3E8ED),
    bg: Color(0xFFF4F6F8),
    card: Color(0xFFFFFFFF),
    cardHi: Color(0xFFF0F3F6),
    line: Color(0xFFE3E8ED),
    lineSoft: Color(0xFFEDF0F4),
    blue: Color(0xFF10A05C),
    blueSoft: Color(0xFF087D48),
    paper: Color(0xFFE6F7EE),
    ink: Color(0xFF17202B),
    gold: Color(0xFF087D48),
    fg: Color(0xFF17202B),
    fg2: Color(0xFF667281),
    danger: Color(0xFFD93025),
    paperMuted: Color(0xFFBFE6D0),
    ticketLine: Color(0xFFBFE6D0),
    ticketPurchase: Color(0xFF087D48),
    flipTile: Color(0xFFF0F3F6),
    flipBorder: Color(0xFFE3E8ED),
    flipDigit: Color(0xFF17202B),
    flipDim: Color(0xFF8B95A1),
    flipStrong: Color(0xFF17202B),
    timeline: Color(0xFFE3E8ED),
    progressTrack: Color(0xFFE3E8ED),
    dinnerText: Color(0xFF667281),
    paymentBg: Color(0xFFF4F6F8),
    paymentSurface: Color(0xFFFFFFFF),
    paymentLine: Color(0x14000000),
    paymentPrimary: Color(0xFF10A05C),
    paymentPrimaryLight: Color(0xFF087D48),
    paymentCream: Color(0xFFE6F7EE),
    paymentCreamDark: Color(0xFFBFE6D0),
    paymentCreamInk: Color(0xFF17202B),
    paymentMuted: Color(0xFF667281),
    paymentDanger: Color(0xFFD93025),
    onPrimary: Color(0xFFFFFFFF),
    brand: Color(0xFF10A05C),
  );

  static const ticket = AppPalette(
    id: 'ticket',
    label: '종이 식권',
    blurb: '크림색 종이와 주황',
    isDark: false,
    cardRadius: 14.0,
    buttonRadius: 12.0,
    hero: AppHero.ticket,
    raisedQrTab: false,
    darkCta: false,
    brandHeader: true,
    navyBase: Color(0xFFF6EFE2),
    navySurface: Color(0xFFFFFCF5),
    navySurfaceAlt: Color(0xFFF2E8D5),
    navyBorder: Color(0xFFE0D2B8),
    navyBorderStrong: Color(0xFFE3C9A0),
    limeGreen: Color(0xFFE8502A),
    textOnLime: Color(0xFFFFFFFF),
    textPrimary: Color(0xFF2B2118),
    textSecondary: Color(0xFF7A6A58),
    textMuted: Color(0xFF9A8B79),
    textPlaceholder: Color(0xFFBDB09E),
    textLink: Color(0xFF7A6A58),
    spinnerTrack: Color(0xFFE0D2B8),
    bg: Color(0xFFF6EFE2),
    card: Color(0xFFFFFCF5),
    cardHi: Color(0xFFF2E8D5),
    line: Color(0xFFE0D2B8),
    lineSoft: Color(0xFFEBE0CA),
    blue: Color(0xFFE8502A),
    blueSoft: Color(0xFFBF3D1C),
    paper: Color(0xFFFBEBD3),
    ink: Color(0xFF2B2118),
    gold: Color(0xFFBF3D1C),
    fg: Color(0xFF2B2118),
    fg2: Color(0xFF7A6A58),
    danger: Color(0xFFD93025),
    paperMuted: Color(0xFFE3C9A0),
    ticketLine: Color(0xFFE3C9A0),
    ticketPurchase: Color(0xFFBF3D1C),
    flipTile: Color(0xFFF2E8D5),
    flipBorder: Color(0xFFE0D2B8),
    flipDigit: Color(0xFF2B2118),
    flipDim: Color(0xFF9A8B79),
    flipStrong: Color(0xFF2B2118),
    timeline: Color(0xFFE0D2B8),
    progressTrack: Color(0xFFE0D2B8),
    dinnerText: Color(0xFF7A6A58),
    paymentBg: Color(0xFFF6EFE2),
    paymentSurface: Color(0xFFFFFCF5),
    paymentLine: Color(0x14000000),
    paymentPrimary: Color(0xFFE8502A),
    paymentPrimaryLight: Color(0xFFBF3D1C),
    paymentCream: Color(0xFFFBEBD3),
    paymentCreamDark: Color(0xFFE3C9A0),
    paymentCreamInk: Color(0xFF2B2118),
    paymentMuted: Color(0xFF7A6A58),
    paymentDanger: Color(0xFFD93025),
    onPrimary: Color(0xFFFFFFFF),
    brand: Color(0xFFE8502A),
  );

  static const lemon = AppPalette(
    id: 'lemon',
    label: '레몬 화이트',
    blurb: '흰 바탕에 부드러운 노랑',
    isDark: false,
    cardRadius: 22.0,
    buttonRadius: 16.0,
    hero: AppHero.solid,
    raisedQrTab: false,
    darkCta: false,
    brandHeader: true,
    navyBase: Color(0xFFFFFEF8),
    navySurface: Color(0xFFFFFFFF),
    navySurfaceAlt: Color(0xFFFFF8D6),
    navyBorder: Color(0xFFEFE8C8),
    navyBorderStrong: Color(0xFFEBD98A),
    limeGreen: Color(0xFFFFD21F),
    textOnLime: Color(0xFF22252B),
    textPrimary: Color(0xFF22252B),
    textSecondary: Color(0xFF6F737C),
    textMuted: Color(0xFF9296A0),
    textPlaceholder: Color(0xFFBABDC5),
    textLink: Color(0xFF6F737C),
    spinnerTrack: Color(0xFFEFE8C8),
    bg: Color(0xFFFFFEF8),
    card: Color(0xFFFFFFFF),
    cardHi: Color(0xFFFFF8D6),
    line: Color(0xFFEFE8C8),
    lineSoft: Color(0xFFF6F1DC),
    blue: Color(0xFFFFD21F),
    blueSoft: Color(0xFF7A5E00),
    paper: Color(0xFFFFF4BF),
    ink: Color(0xFF22252B),
    gold: Color(0xFF7A5E00),
    fg: Color(0xFF22252B),
    fg2: Color(0xFF6F737C),
    danger: Color(0xFFD93025),
    paperMuted: Color(0xFFEBD98A),
    ticketLine: Color(0xFFEBD98A),
    ticketPurchase: Color(0xFF7A5E00),
    flipTile: Color(0xFFFFF8D6),
    flipBorder: Color(0xFFEFE8C8),
    flipDigit: Color(0xFF22252B),
    flipDim: Color(0xFF9296A0),
    flipStrong: Color(0xFF22252B),
    timeline: Color(0xFFEFE8C8),
    progressTrack: Color(0xFFEFE8C8),
    dinnerText: Color(0xFF6F737C),
    paymentBg: Color(0xFFFFFEF8),
    paymentSurface: Color(0xFFFFFFFF),
    paymentLine: Color(0x14000000),
    paymentPrimary: Color(0xFFFFD21F),
    paymentPrimaryLight: Color(0xFF7A5E00),
    paymentCream: Color(0xFFFFF4BF),
    paymentCreamDark: Color(0xFFEBD98A),
    paymentCreamInk: Color(0xFF22252B),
    paymentMuted: Color(0xFF6F737C),
    paymentDanger: Color(0xFFD93025),
    onPrimary: Color(0xFF22252B),
    brand: Color(0xFFFFD21F),
  );

  static const dark = AppPalette(
    id: 'dark',
    label: '다크',
    blurb: '어두운 화면과 파랑',
    isDark: true,
    cardRadius: 22.0,
    buttonRadius: 14.0,
    hero: AppHero.flip,
    raisedQrTab: false,
    darkCta: false,
    brandHeader: false,
    navyBase: Color(0xFF0E1C2B),
    navySurface: Color(0xFF16293C),
    navySurfaceAlt: Color(0xFF14283A),
    navyBorder: Color(0xFF2A3B4F),
    navyBorderStrong: Color(0xFF3A4C61),
    limeGreen: Color(0xFF9DBF63),
    textOnLime: Color(0xFF0E1C2B),
    textPrimary: Color(0xFFFFFFFF),
    textSecondary: Color(0xFF7B8FA5),
    textMuted: Color(0xFF6B819A),
    textPlaceholder: Color(0xFF4F6580),
    textLink: Color(0xFF8FA3B8),
    spinnerTrack: Color(0xFF25394E),
    bg: Color(0xFF0A0D14),
    card: Color(0xFF131A2A),
    cardHi: Color(0xFF1B2436),
    line: Color(0xFF212B3E),
    lineSoft: Color(0xFF161E2E),
    blue: Color(0xFF2C5FFF),
    blueSoft: Color(0xFF5B87FF),
    paper: Color(0xFFF4F1E9),
    ink: Color(0xFF131A2A),
    gold: Color(0xFFC9A227),
    fg: Color(0xFFFFFFFF),
    fg2: Color(0xFF8A93A6),
    danger: Color(0xFFFF7A7A),
    paperMuted: Color(0xFFD8D5CC),
    ticketLine: Color(0xFFCFC7B4),
    ticketPurchase: Color(0xFFC64F00),
    flipTile: Color(0xFF131A2A),
    flipBorder: Color(0xFF212B3E),
    flipDigit: Color(0xFF7EA2FF),
    flipDim: Color(0xFF5F6F92),
    flipStrong: Color(0xFFC9D6FF),
    timeline: Color(0xFF232D42),
    progressTrack: Color(0xFF202A3D),
    dinnerText: Color(0xFFA9B4CA),
    paymentBg: Color(0xFF0B111F),
    paymentSurface: Color(0xFF151D2F),
    paymentLine: Color(0x14FFFFFF),
    paymentPrimary: Color(0xFF0046FF),
    paymentPrimaryLight: Color(0xFF5B8CFF),
    paymentCream: Color(0xFFF4EFE1),
    paymentCreamDark: Color(0xFFEAE3D1),
    paymentCreamInk: Color(0xFF161B26),
    paymentMuted: Color(0xFF8A93A7),
    paymentDanger: Color(0xFFFF5F57),
    onPrimary: Color(0xFFFFFFFF),
    brand: Color(0xFF2C5FFF),
  );

  /// In the order the theme picker lists them. The first one is what a new install starts with.
  static const all = <AppPalette>[sunny, green, ticket, lemon, dark];

  static AppPalette byId(String? id) => all.firstWhere((palette) => palette.id == id, orElse: () => all.first);

  /// The look on screen now. Changed only through AppThemeController, which also rebuilds the app.
  static AppPalette current = all.first;
}

/// The active palette under the names the screens already use.
abstract final class AppColors {
  static Color get navyBase => AppPalette.current.navyBase;
  static Color get navySurface => AppPalette.current.navySurface;
  static Color get navySurfaceAlt => AppPalette.current.navySurfaceAlt;
  static Color get navyBorder => AppPalette.current.navyBorder;
  static Color get navyBorderStrong => AppPalette.current.navyBorderStrong;
  static Color get limeGreen => AppPalette.current.limeGreen;
  static Color get textOnLime => AppPalette.current.textOnLime;
  static Color get textPrimary => AppPalette.current.textPrimary;
  static Color get textSecondary => AppPalette.current.textSecondary;
  static Color get textMuted => AppPalette.current.textMuted;
  static Color get textPlaceholder => AppPalette.current.textPlaceholder;
  static Color get textLink => AppPalette.current.textLink;
  static Color get spinnerTrack => AppPalette.current.spinnerTrack;
  static Color get bg => AppPalette.current.bg;
  static Color get card => AppPalette.current.card;
  static Color get cardHi => AppPalette.current.cardHi;
  static Color get line => AppPalette.current.line;
  static Color get lineSoft => AppPalette.current.lineSoft;
  static Color get blue => AppPalette.current.blue;
  static Color get blueSoft => AppPalette.current.blueSoft;
  static Color get paper => AppPalette.current.paper;
  static Color get ink => AppPalette.current.ink;
  static Color get gold => AppPalette.current.gold;
  static Color get fg => AppPalette.current.fg;
  static Color get fg2 => AppPalette.current.fg2;
  static Color get danger => AppPalette.current.danger;
  static Color get paperMuted => AppPalette.current.paperMuted;
  static Color get ticketLine => AppPalette.current.ticketLine;
  static Color get ticketPurchase => AppPalette.current.ticketPurchase;
  static Color get flipTile => AppPalette.current.flipTile;
  static Color get flipBorder => AppPalette.current.flipBorder;
  static Color get flipDigit => AppPalette.current.flipDigit;
  static Color get flipDim => AppPalette.current.flipDim;
  static Color get flipStrong => AppPalette.current.flipStrong;
  static Color get timeline => AppPalette.current.timeline;
  static Color get progressTrack => AppPalette.current.progressTrack;
  static Color get dinnerText => AppPalette.current.dinnerText;
  static Color get paymentBg => AppPalette.current.paymentBg;
  static Color get paymentSurface => AppPalette.current.paymentSurface;
  static Color get paymentLine => AppPalette.current.paymentLine;
  static Color get paymentPrimary => AppPalette.current.paymentPrimary;
  static Color get paymentPrimaryLight => AppPalette.current.paymentPrimaryLight;
  static Color get paymentCream => AppPalette.current.paymentCream;
  static Color get paymentCreamDark => AppPalette.current.paymentCreamDark;
  static Color get paymentCreamInk => AppPalette.current.paymentCreamInk;
  static Color get paymentMuted => AppPalette.current.paymentMuted;
  static Color get paymentDanger => AppPalette.current.paymentDanger;
  static Color get onPrimary => AppPalette.current.onPrimary;
  static Color get brand => AppPalette.current.brand;
  static bool get isDark => AppPalette.current.isDark;

  /// A colour that is one literal in the dark look and another in the light ones.
  static Color pick(Color dark, Color light) =>
      AppPalette.current.isDark ? dark : light;

  /// The main action button: a black pill in the looks that use one, the primary colour otherwise.
  static Color get cta => AppPalette.current.darkCta ? AppPalette.current.fg : AppPalette.current.blue;
  static Color get onCta => AppPalette.current.darkCta ? AppPalette.current.card : AppPalette.current.onPrimary;
}
