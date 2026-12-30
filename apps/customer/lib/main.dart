import 'dart:async';
import 'dart:convert';
import 'dart:ui';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:qr_code_scanner_plus/qr_code_scanner_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'app_update.dart';
import 'auth_helpers.dart';
import 'company_meal.dart';
import 'data/banner_api.dart';
import 'firebase_config.dart';
import 'payment_completion.dart';
import 'payment_result_view.dart';
import 'pending_payment.dart';
import 'phone_auth.dart';
import 'phone_login_screen.dart' as phone_login;
import 'join_request.dart';
import 'load_error.dart';
import 'employee_invite.dart';
import 'push_notifications.dart';
import 'restaurants.dart';
import 'subsidy_check.dart';
import 'screens/coupon_wallet.dart';
import 'screens/invite_code_entry_screen.dart';
import 'screens/member_qr_screen.dart';
import 'screens/qr_notice.dart';
import 'screens/purchase_receipt.dart';
import 'screens/user_dashboard_shell.dart';
import 'theme/app_colors.dart';
import 'theme/app_theme.dart';
import 'theme/app_theme_controller.dart';
import 'theme/restaurant_look.dart';

export 'load_error.dart' show friendlyLoadError, networkErrorMessage;
import 'widgets/dashboard_components.dart';
import 'widgets/menu_photos.dart';
import 'widgets/dashboard_components.dart' as dashboard;
import 'widgets/partner_banner_slot.dart';

const apiBaseUrl = String.fromEnvironment('API_BASE_URL');
const legalBaseUrl = String.fromEnvironment('LEGAL_BASE_URL',
    defaultValue: 'https://greeneatgo.vercel.app');
const _paymentAppChannel = MethodChannel('com.greeneat.greeneatgo/payment_app');

Future<void> openLegalDocument(BuildContext context, String filename) async {
  try {
    final opened = await launchUrl(Uri.parse('$legalBaseUrl/$filename'),
        mode: LaunchMode.externalApplication);
    if (!opened) throw Exception('문서를 열 수 없습니다.');
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('문서를 열지 못했어요. 잠시 후 다시 시도해 주세요.')));
    }
  }
}

enum ExternalPaymentOpenResult { app, fallback, failed }

Future<ExternalPaymentOpenResult> _openExternalPaymentUri(
  Uri uri, {
  String? raw,
}) async {
  try {
    if (uri.scheme == 'intent') {
      // `raw` is the link exactly as the payment page wrote it. Uri.toString() lower-cases the host
      // (intent://PR0101… becomes intent://pr0101…) and card apps may read it as written.
      final result = await _paymentAppChannel.invokeMethod<String>(
        'openIntentUrl',
        {'url': raw ?? uri.toString()},
      );
      return switch (result) {
        'app' => ExternalPaymentOpenResult.app,
        'fallback' => ExternalPaymentOpenResult.fallback,
        _ => ExternalPaymentOpenResult.failed,
      };
    }
    final opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
    return opened
        ? ExternalPaymentOpenResult.app
        : ExternalPaymentOpenResult.failed;
  } catch (_) {
    return ExternalPaymentOpenResult.failed;
  }
}

// greeneat_logo.png의 실제 대표색(#68813C)을 사용하는 브랜드 토큰.
const kInk = Color(0xFF18382A);
const kCocoa = Color(0xFF68813C);
const kOrange = Color(0xFF68813C);
const kTangerine = Color(0xFF53B875);
const kCream = Color(0xFFF8F3E3);
const kCard = Color(0xFFFFFAF0);
const kMint = Color(0xFF46A868);
const kLine = Color(0xFFE5DDC7);
const kGold = Color(0xFFF3AE26);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  if (hasCompleteFirebaseOptions) {
    await ensureFirebaseInitialized();
    await FirebaseAuth.instance.setLanguageCode('ko');
  }
  await PushNotifications.instance.initialize(apiBaseUrl: apiBaseUrl);
  await AppThemeController.load();
  runApp(const GreeneatGoApp());
}

class GreeneatGoApp extends StatelessWidget {
  const GreeneatGoApp({super.key});

  // Picking another look in 내정보 rebuilds the app from the top (a new key), so every screen,
  // including ones that keep their own state, is drawn again in the new colours.
  @override
  Widget build(BuildContext context) => ValueListenableBuilder<AppPalette>(
        valueListenable: AppThemeController.active,
        builder: (context, palette, _) => KeyedSubtree(
          key: ValueKey<String>('app-theme-${palette.id}'),
          child: _buildApp(context),
        ),
      );

  /// Whatever a screen does not style itself (dialogs, plain buttons, text fields) in the active light look.
  /// The dark look keeps the theme the app shipped with.
  ThemeData _lightTheme(ThemeData base) {
    final shape = RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadii.button));
    OutlineInputBorder field(Color color, [double width = 1]) =>
        OutlineInputBorder(
            borderRadius: BorderRadius.circular(14),
            borderSide: BorderSide(color: color, width: width));
    return base.copyWith(
      brightness: Brightness.light,
      scaffoldBackgroundColor: AppColors.bg,
      colorScheme: ColorScheme.fromSeed(
        seedColor: AppColors.blue,
        brightness: Brightness.light,
        primary: AppColors.cta,
        onPrimary: AppColors.onCta,
        secondary: AppColors.blueSoft,
        surface: AppColors.card,
        onSurface: AppColors.fg,
        error: AppColors.danger,
      ),
      textTheme: base.textTheme
          .apply(bodyColor: AppColors.fg, displayColor: AppColors.fg),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: AppColors.card,
        labelStyle:
            TextStyle(color: AppColors.fg2, fontWeight: FontWeight.w700),
        hintStyle: TextStyle(color: AppColors.textPlaceholder),
        contentPadding:
            const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
        border: field(AppColors.line),
        enabledBorder: field(AppColors.line),
        focusedBorder: field(AppColors.fg, 2),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: AppColors.cta,
          foregroundColor: AppColors.onCta,
          minimumSize: const Size.fromHeight(54),
          textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w900),
          shape: shape,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: AppColors.fg,
          side: BorderSide(color: AppColors.line, width: 1.4),
          minimumSize: const Size.fromHeight(52),
          textStyle: const TextStyle(fontWeight: FontWeight.w900),
          shape: shape,
        ),
      ),
      textButtonTheme: TextButtonThemeData(
          style: TextButton.styleFrom(foregroundColor: AppColors.fg)),
      appBarTheme: AppBarTheme(
          backgroundColor: AppColors.bg,
          elevation: 0,
          surfaceTintColor: Colors.transparent,
          foregroundColor: AppColors.fg,
          centerTitle: false),
      cardTheme: CardThemeData(
        margin: const EdgeInsets.symmetric(vertical: 7),
        color: AppColors.card,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadii.card),
          side: BorderSide(color: AppColors.line),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: AppColors.card,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      ),
      dividerTheme: DividerThemeData(color: AppColors.line, thickness: 1),
      progressIndicatorTheme:
          ProgressIndicatorThemeData(color: AppColors.blueSoft),
    );
  }

  Widget _buildApp(BuildContext context) {
    final base = ThemeData(useMaterial3: true, fontFamily: 'Roboto');
    return MaterialApp(
      title: '밥대리',
      debugShowCheckedModeBanner: false,
      theme: AppColors.isDark ? base.copyWith(
        scaffoldBackgroundColor: kCream,
        colorScheme: ColorScheme.fromSeed(
            seedColor: kOrange,
            brightness: Brightness.light,
            primary: kOrange,
            secondary: kTangerine,
            surface: kCard),
        textTheme: base.textTheme.apply(bodyColor: kInk, displayColor: kInk),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: Colors.white,
          labelStyle: const TextStyle(
              color: Color(0xFF5C7A66), fontWeight: FontWeight.w700),
          hintStyle: const TextStyle(color: Color(0xFF9BB6A3)),
          contentPadding:
              const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
          border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(18),
              borderSide: const BorderSide(color: kLine)),
          enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(18),
              borderSide: const BorderSide(color: kLine)),
          focusedBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(18),
              borderSide: const BorderSide(color: kOrange, width: 2)),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: kOrange,
            foregroundColor: Colors.white,
            minimumSize: const Size.fromHeight(54),
            textStyle:
                const TextStyle(fontSize: 16, fontWeight: FontWeight.w900),
            shape:
                RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            foregroundColor: kCocoa,
            side: const BorderSide(color: kLine, width: 1.4),
            minimumSize: const Size.fromHeight(52),
            textStyle: const TextStyle(fontWeight: FontWeight.w900),
            shape:
                RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          ),
        ),
        appBarTheme: const AppBarTheme(
            backgroundColor: Color(0xF7F8F3E3),
            elevation: 0,
            surfaceTintColor: Colors.transparent,
            foregroundColor: kInk,
            centerTitle: false),
        cardTheme: CardThemeData(
          margin: const EdgeInsets.symmetric(vertical: 7),
          color: kCard,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(22),
            side: const BorderSide(color: kLine),
          ),
        ),
        dialogTheme: DialogThemeData(
          backgroundColor: kCard,
          surfaceTintColor: Colors.transparent,
          shape:
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(26)),
        ),
        dividerTheme: const DividerThemeData(color: kLine, thickness: 1),
      ) : _lightTheme(base),
      builder: (context, child) {
        final mq = MediaQuery.of(context);
        // 기기 글꼴 크기 설정으로 UI가 과도하게 커지는 것을 방지 (최대 1.2배로 제한)
        return AnnotatedRegion<SystemUiOverlayStyle>(
          value: AppSystemUi.overlay,
          child: MediaQuery(
            data: mq.copyWith(
                textScaler: mq.textScaler.clamp(maxScaleFactor: 1.2)),
            child: child!,
          ),
        );
      },
      home: const AppUpdateGate(baseUrl: apiBaseUrl, child: AppGate()),
    );
  }
}

class ApiClient {
  ApiClient([this.user]);

  /// Longest wait for a read. Without it a dropped connection kept the screen waiting for good.
  static const readTimeout = Duration(seconds: 20);
  final User? user;

  Future<String> _freshIdToken() async {
    final currentUser = FirebaseAuth.instance.currentUser;
    if (!_isUsableCustomerSession(currentUser)) {
      throw const ApiException(statusCode: 401, message: '로그인이 필요해요.');
    }
    final authenticatedUser = currentUser!;
    if (user != null && user!.uid != authenticatedUser.uid) {
      throw const ApiException(
          statusCode: 401, message: '계정이 변경됐어요. 다시 시도해 주세요.');
    }
    final token = await authenticatedUser.getIdToken();
    if (token == null || token.isEmpty) {
      throw const ApiException(
          statusCode: 401, message: '로그인 정보를 확인할 수 없어요. 다시 로그인해 주세요.');
    }
    final latestUser = FirebaseAuth.instance.currentUser;
    if (!_isUsableCustomerSession(latestUser) ||
        (user != null && latestUser!.uid != user!.uid) ||
        latestUser!.uid != authenticatedUser.uid) {
      throw const ApiException(
          statusCode: 401, message: '계정이 변경됐어요. 다시 시도해 주세요.');
    }
    return token;
  }

  Future<Map<String, dynamic>> getMe() async => _request('/me');
  Future<Map<String, dynamic>> deleteAccount() async =>
      _request('/me', method: 'DELETE');

  Future<BannerTransportResponse> bannerTransport(
    String method,
    String path, {
    Map<String, dynamic>? body,
    BannerAuthentication authentication = BannerAuthentication.required,
  }) async {
    final request = http.Request(method, Uri.parse('$apiBaseUrl$path'))
      ..headers['Content-Type'] = 'application/json';
    if (authentication != BannerAuthentication.none) {
      final currentUser = FirebaseAuth.instance.currentUser;
      if (authentication == BannerAuthentication.required ||
          currentUser != null) {
        // Invalid presented credentials fail instead of silently downgrading.
        request.headers['Authorization'] = 'Bearer ${await _freshIdToken()}';
      }
    }
    if (body != null) request.body = jsonEncode(body);
    final response = await request.send();
    return BannerTransportResponse(
        response.statusCode, await response.stream.bytesToString());
  }

  Future<Map<String, dynamic>> getAnnouncements() =>
      _request('/announcements', authenticated: false);
  Future<Map<String, dynamic>> getReviews() => _request('/reviews');
  Future<Map<String, dynamic>> reportReview(String id, String reason) =>
      _request('/reviews/$id/report', method: 'POST', body: {'reason': reason});
  Future<Map<String, dynamic>> blockReviewAuthor(String id) =>
      _request('/reviews/$id/block', method: 'POST');
  Future<Map<String, dynamic>> getReviewableTransactions() =>
      _request('/vouchers/reviewable-transactions');
  Future<Map<String, dynamic>> createReview(
          int transactionId, int rating, String content, List<String> images) =>
      _request('/reviews', method: 'POST', body: {
        'transaction_id': transactionId,
        'rating': rating,
        'content': content.trim().isEmpty ? null : content.trim(),
        'image_urls': images
      });
  Future<String> uploadReviewImage(XFile file) async {
    final token = await _freshIdToken();
    final request =
        http.MultipartRequest('POST', Uri.parse('$apiBaseUrl/reviews/images'))
          ..headers['Authorization'] = 'Bearer $token'
          ..files.add(await http.MultipartFile.fromPath('file', file.path,
              filename: file.name));
    final response = await request.send();
    final decoded = jsonDecode(await response.stream.bytesToString())
        as Map<String, dynamic>;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiException(
          statusCode: response.statusCode,
          message: ((decoded['detail'] as Map?)?['message'] ?? '사진을 올리지 못했어요')
              .toString());
    }
    return ((decoded['data'] as Map)['image_url']).toString();
  }

  Future<VoucherCatalog> getVoucherProducts() async {
    final data = await _request('/vouchers/products');
    return VoucherCatalog.fromJson(data);
  }

  /// The buyer's own paid orders (구매 내역), newest first.
  Future<List<Map<String, dynamic>>> getPurchaseHistory() async {
    final data = await _request('/payments/history');
    final items = data['items'];
    return items is List
        ? items
            .whereType<Map>()
            .map((item) => item.cast<String, dynamic>())
            .toList()
        : const [];
  }

  /// One owned order as a receipt (completion view, slip lookup, refund).
  Future<Map<String, dynamic>> getPurchaseReceipt(String orderId) =>
      _request('/payments/history/${Uri.encodeComponent(orderId)}');

  Future<CouponWallet> getCoupons() async =>
      CouponWallet.fromJson(await _request('/coupons'));

  Future<VoucherQuote> quoteVoucherOrder({
    required String productId,
    String? couponId,
    String? userCouponId,
    required int pointAmount,
    int quantity = 1,
  }) async {
    final body = <String, dynamic>{
      'product_id': productId,
      'requested_point_amount': pointAmount,
      if (quantity != 1) 'quantity': quantity,
      if (userCouponId != null)
        'user_coupon_id': userCouponId
      else if (couponId != null)
        'coupon_id': couponId,
    };
    return VoucherQuote.fromJson(
        await _request('/vouchers/quote', method: 'POST', body: body));
  }

  Future<Map<String, dynamic>> createVoucherOrder({
    required String productId,
    String? couponId,
    String? userCouponId,
    required int pointAmount,
    int quantity = 1,
  }) {
    return _request('/vouchers/purchase', method: 'POST', body: {
      'product_id': productId,
      'requested_point_amount': pointAmount,
      if (quantity != 1) 'quantity': quantity,
      if (userCouponId != null)
        'user_coupon_id': userCouponId
      else if (couponId != null)
        'coupon_id': couponId,
    });
  }

  Future<Map<String, dynamic>> createSubsidizedVoucherOrder({
    required String productId,
    String? couponId,
    String? userCouponId,
    required int pointAmount,
    int quantity = 1,
  }) =>
      _request('/vouchers/purchase-subsidized', method: 'POST', body: {
        'product_id': productId,
        'requested_point_amount': pointAmount,
        if (quantity != 1) 'quantity': quantity,
        if (userCouponId != null)
          'user_coupon_id': userCouponId
        else if (couponId != null)
          'coupon_id': couponId,
      });

  Future<Map<String, dynamic>> cancelSubsidizedVoucherOrder(String orderId) =>
      _request('/vouchers/subsidized-orders/$orderId/cancel', method: 'POST');

  /// `personal`: a ledger employee's QR that pays with their own voucher.
  /// `quantity`: how many meals one scan of the code pays for.
  Future<Map<String, dynamic>> getMemberQr(
      {bool personal = false, int quantity = 1}) {
    final query = [
      if (personal) 'source=personal',
      if (quantity > 1) 'quantity=$quantity',
    ].join('&');
    return _request(
        query.isEmpty ? '/transactions/member-qr' : '/transactions/member-qr?$query');
  }

  /// The number an open QR screen watches ('voucher', 'personal', 'subsidized', 'ledger').
  /// Asked every 1.5 seconds, so never `/me` for this: that reads the whole account.
  Future<int?> getMemberQrBalance(String kind) async =>
      ((await _request('/transactions/member-qr/balance?kind=$kind'))['balance']
              as num?)
          ?.round();

  /// Restaurants the buyer can use, with the vouchers held at each.
  Future<List<Restaurant>> getRestaurants() async =>
      restaurantsFromResponse(await _request('/restaurants'));

  /// `paySource` 'personal': a ledger employee pays with their own voucher
  /// instead of the company ledger.
  Future<Map<String, dynamic>> scanTransaction(
      {required String qrData,
      required String idempotencyKey,
      String? paySource,
      int quantity = 1}) {
    return _request('/transactions/scan', method: 'POST', body: {
      'qr_data': qrData,
      'idempotency_key': idempotencyKey,
      if (paySource != null) 'pay_source': paySource,
      if (quantity > 1) 'quantity': quantity,
    });
  }

  /// Answer the company that registered this member's number in bulk.
  Future<Map<String, dynamic>> respondEmployeeInvite(
          {required String inviteId, required bool accept}) =>
      _request('/join/bulk-invite/respond',
          method: 'POST', body: {'invite_id': inviteId, 'accept': accept});

  Future<Map<String, dynamic>> requestJoin(
      {required String inviteCode,
      required String displayName,
      required String phone,
      String? department,
      String? employeeNo}) {
    return _request('/join/request',
        method: 'POST',
        body: buildJoinRequestBody(
          inviteCode: inviteCode,
          displayName: displayName,
          phone: normalizeEmployeePhone(phone),
          department: department,
          employeeNo: employeeNo,
        ));
  }

  Future<Map<String, dynamic>> registerConsumer(
      {required String displayName, required String phone}) {
    return _request('/consumer/register', method: 'POST', body: {
      'display_name': displayName,
      'phone': normalizeEmployeePhone(phone),
    });
  }

  Future<Map<String, dynamic>> getPaymentRecovery(
          String orderId, int amount) =>
      _request('/payments/recovery?order_id=${Uri.encodeQueryComponent(orderId)}'
          '&amount=$amount');

  Future<Map<String, dynamic>> abandonCheckout(String orderId, int amount) =>
      _request('/payments/orders/${Uri.encodeComponent(orderId)}/abandon',
          method: 'POST',
          body: {'amount': amount, 'explicit_checkout_cancel_intent': true});

  Future<Map<String, dynamic>> confirmPayment(
      {required String orderId, required int amount}) {
    return _request('/payments/confirm',
        method: 'POST', body: {'order_id': orderId, 'amount': amount});
  }

  Future<Map<String, dynamic>> _request(String path,
      {String method = 'GET',
      Map<String, dynamic>? body,
      bool authenticated = true}) async {
    final uri = Uri.parse('$apiBaseUrl$path');
    final request = http.Request(method, uri)
      ..headers['Content-Type'] = 'application/json';
    if (authenticated) {
      request.headers['Authorization'] = 'Bearer ${await _freshIdToken()}';
    }
    if (body != null) request.body = jsonEncode(body);
    final http.StreamedResponse streamed;
    final String text;
    try {
      final answer = () async {
        final response = await request.send();
        return (response, await response.stream.bytesToString());
      }();
      // Reads only: giving up on a payment or a use would hide what the server did with it.
      (streamed, text) =
          await (method == 'GET' ? answer.timeout(readTimeout) : answer);
    } on TimeoutException {
      throw const ApiException(
          statusCode: 0, reason: 'NETWORK', message: networkErrorMessage);
    } on http.ClientException {
      // No connection / DNS failure (e.g. "Failed host lookup"): never show the
      // raw socket text to buyers.
      throw const ApiException(
          statusCode: 0, reason: 'NETWORK', message: networkErrorMessage);
    }
    Map<String, dynamic> decoded;
    try {
      decoded = text.isEmpty
          ? <String, dynamic>{}
          : (jsonDecode(text) as Map).cast<String, dynamic>();
    } catch (_) {
      throw ApiException(
          statusCode: streamed.statusCode, message: '서버 응답을 확인할 수 없어요');
    }
    if (streamed.statusCode < 200 || streamed.statusCode >= 300) {
      final rawDetail = decoded['detail'];
      final detail = rawDetail is Map
          ? rawDetail.cast<String, dynamic>()
          : <String, dynamic>{};
      throw ApiException(
        statusCode: streamed.statusCode,
        reason: detail['reason'] as String? ?? detail['code'] as String?,
        message: detail['message'] as String? ??
            (rawDetail is String ? rawDetail : 'API 오류가 발생했어요'),
        details: detail,
      );
    }
    // Unified scan returns its result at the response root; other APIs use data.
    final data = decoded['data'];
    return data is Map ? data.cast<String, dynamic>() : decoded;
  }
}

class ApiException implements Exception, LoadErrorMessage {
  const ApiException(
      {required this.statusCode,
      required this.message,
      this.reason,
      this.details = const {}});
  final int statusCode;
  @override
  final String message;
  final String? reason;

  /// The server's error detail object (extra fields beyond code/message).
  final Map<String, dynamic> details;

  /// Set when the company would not pay a ledger meal: how many of the
  /// employee's own vouchers could pay it instead.
  int get personalVoucherBalance =>
      (details['personal_voucher_balance'] as num?)?.round() ?? 0;

  bool get isNoVoucher =>
      statusCode == 402 && reason?.toLowerCase() == 'no_voucher';

  bool get isPaymentPending =>
      statusCode == 409 && reason?.toUpperCase() == 'PAYMENT_PENDING';

  bool get isNetwork => reason == 'NETWORK';

  @override
  String toString() => message;
}

bool isTransientProfileLoadError(Object error) =>
    error is ApiException && error.statusCode >= 500 && error.statusCode < 600;

Future<T> loadProfileWithTransientRetry<T>(
  Future<T> Function() load, {
  Duration retryDelay = const Duration(milliseconds: 600),
}) async {
  try {
    return await load();
  } catch (error) {
    if (!isTransientProfileLoadError(error)) rethrow;
    await Future<void>.delayed(retryDelay);
    return load();
  }
}

const paymentConfirmationMaxAttempts = 8;

enum PaymentRedirectOutcome { success, failure, close }

/// Schemes the payment WebView must load itself instead of handing to an
/// external app. iOS WKWebView asks the navigation delegate about sub-frame
/// loads such as `about:blank` iframes (Android's WebView does not), so these
/// must not be treated as card/easy-pay app schemes.
bool isInWebViewPaymentScheme(Uri uri) => const {
      'http',
      'https',
      'about',
      'data',
      'blob',
      'javascript',
    }.contains(uri.scheme.toLowerCase());

bool isMVaccineIntent(Uri intentUri) {
  if (intentUri.scheme != 'intent' || intentUri.host != 'mvaccine') {
    return false;
  }
  return intentUri.fragment
      .split(';')
      .contains('package=com.TouchEn.mVaccine.webs');
}

String paymentWebUriLogLabel(String? rawUrl) {
  final uri = Uri.tryParse(rawUrl ?? '');
  if (uri == null) return 'invalid-url';
  final scheme = uri.scheme.isEmpty ? 'unknown' : uri.scheme;
  final host = uri.host.isEmpty ? 'no-host' : uri.host;
  if (scheme != 'http' && scheme != 'https') return '$scheme://$host';
  final port = uri.hasPort ? ':${uri.port}' : '';
  final pathWithoutParameters = uri.path.split(';').first;
  final safePath = pathWithoutParameters.replaceAll(
    RegExp(r'[A-Za-z0-9_-]{24,}'),
    '[id]',
  );
  return '$scheme://$host$port$safePath';
}

PaymentRedirectOutcome? trustedPaymentRedirectOutcome(
  Uri uri,
  String configuredApiBaseUrl,
) {
  final api = Uri.tryParse(configuredApiBaseUrl);
  if (api == null ||
      (api.scheme != 'https' && api.scheme != 'http') ||
      uri.scheme != api.scheme ||
      uri.host != api.host ||
      uri.port != api.port) {
    return null;
  }
  final basePath = api.path.endsWith('/')
      ? api.path.substring(0, api.path.length - 1)
      : api.path;
  final successPath = '$basePath/payments/redirect/success';
  final failPath = '$basePath/payments/redirect/fail';
  final closePath = '$basePath/payments/redirect/close';
  if (uri.path == '/p' || uri.path == successPath) {
    return PaymentRedirectOutcome.success;
  }
  if (uri.path == '/f' || uri.path == failPath) {
    return PaymentRedirectOutcome.failure;
  }
  if (uri.path == '/c' || uri.path == closePath) {
    return PaymentRedirectOutcome.close;
  }
  return null;
}

bool shouldConfirmPaymentOnResume({
  required bool externalAppOpened,
  required bool approvalPending,
}) =>
    !externalAppOpened && approvalPending;

/// Back during a checkout closes it and cancels the order, so ask first while
/// money may be moving. Not before the provider's page was opened, and not on
/// a screen that already says the payment ended or could not start.
bool shouldAskBeforeLeavingCheckout({
  required bool checkoutStarted,
  required bool completed,
  required bool terminated,
  required bool approvalPending,
  required bool showsError,
}) =>
    checkoutStarted &&
    !completed &&
    !terminated &&
    (approvalPending || !showsError);

ButtonStyle _leaveCheckoutButtonStyle({
  required Color background,
  required Color foreground,
}) =>
    FilledButton.styleFrom(
      backgroundColor: background,
      foregroundColor: foreground,
      elevation: 0,
      minimumSize: const Size(0, 52),
      padding: const EdgeInsets.symmetric(horizontal: 12),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      textStyle: const TextStyle(
          fontFamily: 'Pretendard', fontSize: 16, fontWeight: FontWeight.w800),
    );

/// Returns true only when the buyer chose to leave.
Future<bool> showLeaveCheckoutDialog(
  BuildContext context, {
  void Function(BuildContext dialogContext)? onShown,
}) async {
  final leave = await showDialog<bool>(
    context: context,
    builder: (dialogContext) {
      onShown?.call(dialogContext);
      return AlertDialog(
        key: const ValueKey('leave-checkout-dialog'),
        backgroundColor: AppColors.card,
        title: Text('결제를 그만할까요?',
            style: TextStyle(
                fontFamily: 'Pretendard',
                color: AppColors.fg,
                fontSize: 19,
                fontWeight: FontWeight.w800)),
        content: Text('이체를 진행 중이라면 나가지 마세요.\n지금 나가면 주문이 취소돼요.',
            style: TextStyle(
                fontFamily: 'Pretendard',
                color: AppColors.fg2,
                fontSize: 15,
                height: 1.5)),
        actionsPadding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        actions: [
          Row(children: [
            Expanded(
              flex: 3,
              child: FilledButton(
                key: const ValueKey('leave-checkout-leave'),
                style: _leaveCheckoutButtonStyle(
                  // A quiet grey that follows every theme, dark included.
                  background: Color.alphaBlend(
                      AppColors.fg.withValues(alpha: 0.09), AppColors.card),
                  foreground: AppColors.fg,
                ),
                onPressed: () => Navigator.of(dialogContext).pop(true),
                child: const FittedBox(
                    fit: BoxFit.scaleDown, child: Text('나가기')),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              flex: 5,
              child: FilledButton(
                key: const ValueKey('leave-checkout-stay'),
                style: _leaveCheckoutButtonStyle(
                  background: AppColors.blue,
                  foreground: AppColors.onPrimary,
                ),
                onPressed: () => Navigator.of(dialogContext).pop(false),
                child: const FittedBox(
                    fit: BoxFit.scaleDown, child: Text('계속 결제하기')),
              ),
            ),
          ]),
        ],
      );
    },
  );
  return leave ?? false;
}

/// After a card or security app hands back to us: reload the provider's page
/// only when the WebView really left it (it navigated to the app's own
/// `intent:`/custom scheme and shows an error, or shows nothing).
///
/// While the provider's page is still on screen it is waiting for the card
/// app's answer and sends the approval itself. Loading its address again
/// throws that away: the provider answers "page not found" or starts over, and
/// the payment is never approved.
bool shouldReloadProviderPageAfterExternalApp({
  required Uri? current,
  required bool pageLost,
}) =>
    pageLost ||
    current == null ||
    (current.scheme != 'https' && current.scheme != 'http');

/// A message the payment provider's or card company's page raised with
/// `alert()` / `confirm()`. Returns the answer (always true for an alert).
///
/// iOS shows neither by itself inside a WebView: an alert is dropped and a
/// confirm is answered "no", so a card page that asks before it continues can
/// never finish.
Future<bool> showPaymentPageDialog(
  BuildContext context,
  String message, {
  required bool confirm,
}) async {
  final answer = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (context) => AlertDialog(
      key: const ValueKey('payment-page-dialog'),
      backgroundColor: AppColors.card,
      content: Text(message,
          style: TextStyle(
              fontFamily: 'Pretendard',
              color: AppColors.fg,
              fontSize: 15,
              height: 1.5)),
      actions: [
        if (confirm)
          TextButton(
            key: const ValueKey('payment-page-dialog-cancel'),
            onPressed: () => Navigator.of(context).pop(false),
            child: Text('취소', style: TextStyle(color: AppColors.fg2)),
          ),
        TextButton(
          key: const ValueKey('payment-page-dialog-ok'),
          onPressed: () => Navigator.of(context).pop(true),
          child:
              Text('확인', style: TextStyle(color: AppColors.blueSoft)),
        ),
      ],
    ),
  );
  return answer ?? !confirm;
}

bool shouldRetryPaymentConfirmation(ApiException error, int attempt) =>
    error.isPaymentPending && attempt + 1 < paymentConfirmationMaxAttempts;

class TodayMenu {
  TodayMenu(
      {required this.title,
      required this.menuText,
      this.imageUrl,
      List<String>? imageUrls})
      : imageUrls = menuPhotoUrls(imageUrls, fallback: imageUrl);
  final String title;
  final String menuText;
  final String? imageUrl;

  /// Every photo in order (up to five). A server that only knows one photo
  /// sends `image_url` alone, and that one photo is the list.
  final List<String> imageUrls;

  factory TodayMenu.fromJson(Map<String, dynamic> json) => TodayMenu(
        title: json['title'] as String? ?? '오늘 뷔페 메뉴',
        menuText: json['menu_text'] as String? ?? '',
        imageUrl: json['image_url'] as String?,
        imageUrls: json['image_urls'] is List
            ? (json['image_urls'] as List).whereType<String>().toList()
            : null,
      );
}

class VoucherProduct {
  const VoucherProduct({
    required this.id,
    required this.name,
    required this.voucherCount,
    required this.bonusCount,
    required this.unitPrice,
    required this.discountRate,
    required this.salePrice,
    required this.totalCount,
    required this.kiwoomPayMethod,
    required this.isEvent,
    this.employeePayAmount,
    this.companySubsidyAmount,
    this.restaurantSubsidyAmount,
    this.totalCompanySubsidyAmount,
    this.totalRestaurantSubsidyAmount,
    this.eventEndAt,
    this.imageUrl,
  });

  final String id;
  final String name;
  final int voucherCount;
  final int bonusCount;
  final int unitPrice;
  final num discountRate;
  final int salePrice;
  final int totalCount;
  final String kiwoomPayMethod;
  final bool isEvent;
  final int? employeePayAmount;
  final int? companySubsidyAmount;
  final int? restaurantSubsidyAmount;
  final int? totalCompanySubsidyAmount;
  final int? totalRestaurantSubsidyAmount;
  final DateTime? eventEndAt;
  final String? imageUrl;

  int get regularPrice => unitPrice * voucherCount;
  int get saving => regularPrice - salePrice;
  String get eventDday => eventDdayAt(DateTime.now());
  String eventDdayAt(DateTime current) {
    if (!isEvent || eventEndAt == null) return '';
    final now = current.toLocal();
    final end = eventEndAt!.toLocal();
    final today = DateTime.utc(now.year, now.month, now.day);
    final endDay = DateTime.utc(end.year, end.month, end.day);
    final days = endDay.difference(today).inDays;
    return days <= 0 ? 'D-DAY' : 'D-$days';
  }

  factory VoucherProduct.fromJson(Map<String, dynamic> json) {
    int integer(String key) => (json[key] as num?)?.round() ?? 0;
    int? optional(List<String> keys) {
      for (final key in keys) {
        final value = json[key];
        if (value is num) return value.round();
      }
      return null;
    }

    return VoucherProduct(
      id: json['id'] as String,
      name: json['name'] as String? ?? '식권 상품',
      voucherCount: integer('voucher_count'),
      bonusCount: integer('bonus_count'),
      unitPrice: integer('unit_price'),
      discountRate: json['discount_rate'] as num? ?? 0,
      salePrice: integer('sale_price'),
      totalCount: integer('total_count'),
      kiwoomPayMethod:
          (json['kiwoom_pay_method'] as String? ?? 'TOTAL').toUpperCase(),
      isEvent: json['is_event'] as bool? ?? false,
      employeePayAmount: optional(const ['employee_pay_amount']),
      companySubsidyAmount:
          optional(const ['per_voucher_company_subsidy_amount']),
      restaurantSubsidyAmount:
          optional(const ['per_voucher_restaurant_subsidy_amount']),
      totalCompanySubsidyAmount:
          optional(const ['total_company_subsidy_amount']),
      totalRestaurantSubsidyAmount:
          optional(const ['total_restaurant_subsidy_amount']),
      eventEndAt: json['event_end_at'] == null
          ? null
          : DateTime.tryParse(json['event_end_at'] as String),
      imageUrl: json['image_url'] as String?,
    );
  }
}

enum VoucherPurchaseMode { voucher, subsidized, none }

bool shouldReleaseSubsidizedReservation({
  required bool isSubsidized,
  required bool hasOrder,
  required bool completed,
  required bool cancellationAttempted,
  required bool externalPaymentActive,
  required bool approvalPending,
  required bool checkoutStarted,
  bool explicitCheckoutTermination = false,
}) {
  if (!isSubsidized || !hasOrder || completed || cancellationAttempted) {
    return false;
  }
  // Disposal is safe only before provider checkout was presented. Explicit
  // provider termination may request cancellation, but the server remains the
  // authority and refuses it after its durable checkout boundary.
  return explicitCheckoutTermination ||
      (!checkoutStarted && !externalPaymentActive && !approvalPending);
}

class VoucherCatalog {
  const VoucherCatalog({required this.purchaseMode, required this.items});

  final VoucherPurchaseMode purchaseMode;
  final List<VoucherProduct> items;

  factory VoucherCatalog.fromJson(Map<String, dynamic> json) {
    final mode =
        switch ((json['purchase_mode'] ?? '').toString().toLowerCase()) {
      'voucher' => VoucherPurchaseMode.voucher,
      'subsidized' => VoucherPurchaseMode.subsidized,
      _ => VoucherPurchaseMode.none,
    };
    return VoucherCatalog(
      purchaseMode: mode,
      items: mode == VoucherPurchaseMode.none
          ? const []
          : mapList(json['items']).map(VoucherProduct.fromJson).toList(),
    );
  }
}

class DailyMenuClient {
  DailyMenuClient({http.Client? client}) : _client = client;

  final http.Client? _client;

  Future<TodayMenu?> getTodayMenu() async {
    final uri = Uri.parse('$apiBaseUrl/daily-menu');
    final response = await (_client?.get(uri) ?? http.get(uri));
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      final detail = decoded['detail'] as Map<String, dynamic>?;
      throw Exception(detail?['message'] ?? '오늘 메뉴를 불러오지 못했어요');
    }
    final data = decoded['data'] as Map<String, dynamic>;
    final todayMenuJson = data['today_menu'] as Map<String, dynamic>?;
    return todayMenuJson == null ? null : TodayMenu.fromJson(todayMenuJson);
  }
}

String won(num? value) =>
    '${(value ?? 0).round().toString().replaceAllMapped(RegExp(r'(\d)(?=(\d{3})+(?!\d))'), (m) => '${m[1]},')}원';

String shortKoreanDate(String? iso) {
  if (iso == null || iso.isEmpty) return '-';
  final date = DateTime.tryParse(iso)?.toLocal();
  if (date == null) return '-';
  return '${date.month}/${date.day} ${date.hour.toString().padLeft(2, '0')}:${date.minute.toString().padLeft(2, '0')}';
}

String recentMeta(Map<String, dynamic> tx) {
  final merchant = displayMerchantName(tx['merchant_name'] as String?);
  final date = shortKoreanDate(tx['created_at'] as String?);
  return '$merchant · $date';
}

String displayMerchantName(String? name) {
  final value = (name ?? '').trim();
  if (value.isEmpty || value.startsWith('밥장부') || value == '그린잇 식당') {
    return '그린잇';
  }
  return value;
}

// A backend-verified phone custom-token user can retain legacy email metadata.
// The server-controlled UID, not an empty email field, is the admission proof.
bool _isUsableCustomerSession(User? user) =>
    user != null &&
    isUsableCustomerAuthIdentity(
      uid: user.uid,
      emailVerified: user.emailVerified,
    );

List<Map<String, dynamic>> mapList(dynamic value) {
  if (value is! List) return <Map<String, dynamic>>[];
  return value
      .whereType<Map>()
      .map((item) => item.cast<String, dynamic>())
      .toList();
}

class AppGate extends StatefulWidget {
  const AppGate({super.key});

  @override
  State<AppGate> createState() => _AppGateState();
}

class _AppGateState extends State<AppGate> {
  late final HttpPhoneAuthGateway _phoneAuthGateway;
  User? _session;
  Map<String, dynamic>? _me;
  bool _loading = true;
  String? _error;
  StreamSubscription<User?>? _authSubscription;
  StreamSubscription<RemoteMessage>? _foregroundMessageSubscription;
  StreamSubscription<RemoteMessage>? _openedMessageSubscription;
  int _loadGeneration = 0;

  @override
  void initState() {
    super.initState();
    _phoneAuthGateway = HttpPhoneAuthGateway(baseUrl: apiBaseUrl);
    if (!hasCompleteFirebaseOptions || apiBaseUrl.isEmpty) {
      _error = '앱 환경값이 누락됐어요. Firebase 클라이언트 설정과 API_BASE_URL을 확인해 주세요.';
      _loading = false;
      return;
    }
    final initialUser = FirebaseAuth.instance.currentUser;
    _session = _isUsableCustomerSession(initialUser) ? initialUser : null;
    _authSubscription = FirebaseAuth.instance.authStateChanges().listen((user) {
      if (!mounted) return;
      _loadGeneration++;
      setState(() {
        _session = _isUsableCustomerSession(user) ? user : null;
        _me = null;
        _error = null;
      });
      unawaited(_loadMe());
    });
    _foregroundMessageSubscription = PushNotifications
        .instance.foregroundMessages
        .listen(_handleForegroundPush);
    _openedMessageSubscription =
        PushNotifications.instance.openedMessages.listen((_) => _loadMe());
    unawaited(PushNotifications.instance.initialMessage().then((message) {
      if (message != null && mounted) _loadMe();
    }));
    _loadMe();
  }

  void _handleForegroundPush(RemoteMessage message) {
    if (!mounted || _session == null || _me?['status'] != 'active') return;
    unawaited(PushNotifications.instance
        .showForegroundNotification(message)
        .catchError((error) => debugPrint(
            'Foreground notification display failed: ${error.runtimeType}')));
    unawaited(_loadMe(showLoading: false));
  }

  @override
  void dispose() {
    _loadGeneration++;
    _phoneAuthGateway.close();
    _authSubscription?.cancel();
    _foregroundMessageSubscription?.cancel();
    _openedMessageSubscription?.cancel();
    super.dispose();
  }

  /// [quiet]: nobody asked for it (left the QR tab, app reopened). A failure keeps the screen as it is.
  Future<void> _loadMe({bool showLoading = true, bool quiet = false}) async {
    final session = _session;
    final generation = ++_loadGeneration;
    if (session == null) {
      if (!mounted) return;
      setState(() {
        _me = null;
        _loading = false;
        _error = null;
      });
      return;
    }
    final uid = session.uid;
    if (showLoading) {
      setState(() {
        _loading = true;
        _error = null;
      });
    } else {
      setState(() => _error = null);
    }
    try {
      // Asked alongside the profile, while the start screen still covers everything: the first
      // screen then opens in the look the restaurant has NOW, not the one remembered from last time.
      final look = showLoading
          ? syncRestaurantLook(ApiClient(session).getRestaurants)
          : null;
      final me = showLoading
          ? await loadProfileWithTransientRetry(
              () => ApiClient(session).getMe(),
            )
          : await ApiClient(session).getMe();
      if (look != null) await look;
      // A changed look rebuilt the app from the top: this state is gone and the new one loads again.
      if (!_isCurrentLoad(generation, uid)) return;
      setState(() => _me = me);
      final accountId = me['user_id'] as String?;
      if (me['status'] == 'active' &&
          accountId != null &&
          _isCurrentLoad(generation, uid)) {
        unawaited(PushNotifications.instance.activateForAccount(accountId));
      }
    } catch (error) {
      if (!_isCurrentLoad(generation, uid)) return;
      if (keepsScreenOnLoadFailure(quiet: quiet, hasProfile: _me != null)) return;
      setState(() => _error = friendlyLoadError(error));
    } finally {
      if (_isCurrentLoad(generation, uid)) {
        setState(() => _loading = false);
      }
    }
  }

  bool _isCurrentLoad(int generation, String uid) {
    final firebaseUser = FirebaseAuth.instance.currentUser;
    return mounted &&
        generation == _loadGeneration &&
        _session?.uid == uid &&
        firebaseUser?.uid == uid &&
        _isUsableCustomerSession(firebaseUser);
  }

  Future<void> _signInWithPhoneCustomToken(String token) async {
    UserCredential credential;
    try {
      credential = await FirebaseAuth.instance.signInWithCustomToken(token);
    } on FirebaseAuthException catch (error) {
      debugPrint('Phone custom-token sign-in failed: ${error.code}');
      throw PhoneAuthException(
        friendlyFirebaseAuthCode(error.code),
        code: error.code,
      );
    }

    final user = credential.user ?? FirebaseAuth.instance.currentUser;
    if (!_isUsableCustomerSession(user)) {
      throw const PhoneAuthException(
        '로그인 세션을 확인할 수 없어요. 고객센터에 문의해 주세요.',
        code: 'UNUSABLE_FIREBASE_SESSION',
      );
    }
    if (!mounted) return;
    _loadGeneration++;
    setState(() {
      _session = user;
      _me = null;
      _error = null;
      _loading = true;
    });
  }

  Future<void> _signOut() async {
    _loadGeneration++;
    if (mounted) {
      setState(() {
        _session = null;
        _me = null;
        _error = null;
        _loading = false;
      });
    }
    try {
      await PushNotifications.instance.deactivateBeforeLogout();
    } finally {
      await FirebaseAuth.instance.signOut();
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const BrandLoadingScreen();
    if (_error != null && _session == null) {
      return ErrorScreen(message: _error!);
    }
    if (_session == null) {
      return phone_login.PhoneLoginScreen(
        gateway: _phoneAuthGateway,
        signInWithCustomToken: _signInWithPhoneCustomToken,
        onLoggedIn: _loadMe,
        openLegalDocument: (filename) => openLegalDocument(context, filename),
        brandHeader: const BrandTitle(height: 72, alignment: Alignment.center),
      );
    }
    if (_error != null) {
      return ErrorScreen(
          message: _error!, onRetry: _loadMe, onSignOut: _signOut);
    }

    final status = _me?['status'] as String? ?? 'no_profile';
    if (status == 'no_profile' || status == 'rejected') {
      return InviteCodeScreen(
          key: ValueKey(_session!.uid),
          session: _session!,
          me: _me,
          onSubmitted: _loadMe,
          onSignOut: _signOut);
    }
    if (status == 'pending') {
      return PendingScreen(me: _me!, onRefresh: _loadMe, onSignOut: _signOut);
    }
    if (status != 'active') {
      return BlockedScreen(
          status: status, onRefresh: _loadMe, onSignOut: _signOut);
    }
    return HomeScreen(
        session: _session!,
        me: _me!,
        onRefresh: () => _loadMe(showLoading: false),
        onQuietRefresh: () => _loadMe(showLoading: false, quiet: true),
        onSignOut: _signOut);
  }
}

String normalizeEmployeePhone(String value) =>
    value.trim().replaceAll(RegExp(r'[\s-]'), '');

bool isOperationalPasswordResetError(String code) => const {
      'network-request-failed',
      'too-many-requests',
      'quota-exceeded'
    }.contains(code);

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, required this.onLoggedIn});
  final Future<void> Function() onLoggedIn;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _passwordConfirm = TextEditingController();
  final _displayName = TextEditingController();
  final _phone = TextEditingController();
  bool _busy = false;
  bool _signupMode = false;
  String? _error;
  String? _info;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _passwordConfirm.dispose();
    _displayName.dispose();
    _phone.dispose();
    super.dispose();
  }

  Future<void> _login() async {
    setState(() {
      _busy = true;
      _error = null;
      _info = null;
    });
    final email = _email.text.trim();
    if (!isValidEmail(email)) {
      setState(() {
        _busy = false;
        _error = '올바른 이메일 주소를 입력해 주세요.';
      });
      return;
    }
    try {
      final credential = await FirebaseAuth.instance
          .signInWithEmailAndPassword(email: email, password: _password.text);
      await credential.user?.reload();
      if (FirebaseAuth.instance.currentUser?.emailVerified != true) {
        await FirebaseAuth.instance.signOut();
        if (mounted) {
          setState(() => _info = '이메일 인증이 필요해요. 받은편지함의 인증 링크를 확인한 뒤 로그인해 주세요.');
        }
        return;
      }
      await widget.onLoggedIn();
    } catch (error) {
      if (mounted) setState(() => _error = friendlyFirebaseAuthError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _signup() async {
    setState(() {
      _busy = true;
      _error = null;
      _info = null;
    });
    final email = _email.text.trim();
    final password = _password.text;
    final displayName = _displayName.text.trim();
    final phone = normalizeEmployeePhone(_phone.text);

    if (!isValidEmail(email)) {
      setState(() {
        _busy = false;
        _error = '올바른 이메일 주소를 입력해 주세요.';
      });
      return;
    }
    if (displayName.isEmpty) {
      setState(() {
        _busy = false;
        _error = '이름을 입력해 주세요.';
      });
      return;
    }
    if (!RegExp(r'^010\d{8}$').hasMatch(phone)) {
      setState(() {
        _busy = false;
        _error = '전화번호는 010-XXXX-XXXX 형식으로 입력해 주세요.';
      });
      return;
    }
    if (password.length < 6) {
      setState(() {
        _busy = false;
        _error = '비밀번호는 6자 이상으로 입력해 주세요.';
      });
      return;
    }
    if (password != _passwordConfirm.text) {
      setState(() {
        _busy = false;
        _error = '비밀번호 확인이 일치하지 않아요.';
      });
      return;
    }

    User? createdUser;
    try {
      final credential = await FirebaseAuth.instance
          .createUserWithEmailAndPassword(email: email, password: password);
      final currentUser = FirebaseAuth.instance.currentUser;
      createdUser = credential.user ??
          (currentUser?.email?.toLowerCase() == email.toLowerCase()
              ? currentUser
              : null);
    } catch (error) {
      if (mounted) setState(() => _error = friendlyFirebaseAuthError(error));
      if (mounted) setState(() => _busy = false);
      return;
    }

    final newUser = createdUser;
    if (newUser == null) {
      if (mounted) {
        setState(() {
          _error = '회원가입을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.';
          _busy = false;
        });
      }
      return;
    }

    try {
      await newUser.updateDisplayName(displayName);
      await savePendingSignupProfile(
          uid: newUser.uid,
          email: email,
          displayName: displayName,
          phone: phone);
      await newUser.sendEmailVerification();
    } catch (error) {
      // The Firebase account exists, but sign-up is not usable without all
      // post-create steps. Remove only this newly-created account; sign-out is
      // separate so its failure can never trigger deletion of a valid account.
      try {
        await clearPendingSignupProfile(email);
      } catch (_) {
        // Best effort only: account cleanup remains the safety-critical step.
      }
      await _cleanupFailedSignup(newUser);
      if (mounted) {
        setState(() => _error = '회원가입을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.');
      }
      if (mounted) setState(() => _busy = false);
      return;
    }

    try {
      if (FirebaseAuth.instance.currentUser?.uid == newUser.uid) {
        await FirebaseAuth.instance.signOut();
      }
    } catch (error) {
      debugPrint('Post-signup sign-out failed: ${error.runtimeType}');
    }
    if (mounted) {
      setState(() {
        _signupMode = false;
        _password.clear();
        _passwordConfirm.clear();
        _info = '회원가입이 완료됐어요. 이메일로 보낸 인증 링크를 확인한 뒤 로그인해 주세요.';
        _busy = false;
      });
    }
  }

  Future<void> _cleanupFailedSignup(User? createdUser) async {
    if (createdUser != null) {
      try {
        await createdUser.delete();
      } catch (error) {
        debugPrint('Failed sign-up account cleanup: ${error.runtimeType}');
      }
    }
    try {
      if (createdUser != null &&
          FirebaseAuth.instance.currentUser?.uid == createdUser.uid) {
        await FirebaseAuth.instance.signOut();
      }
    } catch (error) {
      debugPrint('Failed sign-up sign-out: ${error.runtimeType}');
    }
  }

  Future<void> _resetPassword() async {
    final email = _email.text.trim();
    if (!isValidEmail(email)) {
      setState(() => _error = '비밀번호 재설정 링크를 받을 이메일을 올바르게 입력해 주세요.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _info = null;
    });
    const safeNotice = '가입된 이메일이라면 비밀번호 재설정 메일을 보냈어요. 받은편지함과 스팸함을 확인해 주세요.';
    try {
      await FirebaseAuth.instance.sendPasswordResetEmail(email: email);
      if (mounted) setState(() => _info = safeNotice);
    } on FirebaseAuthException catch (error) {
      if (!mounted) return;
      // Only operational failures are actionable here. All identity-dependent
      // outcomes use the same notice so account existence/status is not leaked.
      if (isOperationalPasswordResetError(error.code)) {
        setState(() => _error = friendlyFirebaseAuthError(error));
      } else {
        setState(() => _info = safeNotice);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _toggleMode() {
    setState(() {
      _signupMode = !_signupMode;
      _error = null;
      _info = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    return BrandBackground(
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(22, 18, 22, 28),
          child:
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const SizedBox(height: 56),
            const BrandTitle(height: 72, alignment: Alignment.center),
            const SizedBox(height: 44),
            Container(
              padding: const EdgeInsets.all(22),
              decoration: brandCardDecoration(radius: 30),
              child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (_signupMode) ...[
                      TextField(
                          controller: _displayName,
                          textInputAction: TextInputAction.next,
                          decoration: const InputDecoration(
                              labelText: '이름',
                              prefixIcon: Icon(Icons.badge_outlined))),
                      const SizedBox(height: 12),
                      TextField(
                          controller: _phone,
                          keyboardType: TextInputType.phone,
                          textInputAction: TextInputAction.next,
                          decoration: const InputDecoration(
                              labelText: '전화번호',
                              hintText: '010-1234-5678',
                              prefixIcon: Icon(Icons.phone_outlined))),
                      const SizedBox(height: 12),
                    ],
                    TextField(
                        controller: _email,
                        keyboardType: TextInputType.emailAddress,
                        textInputAction: TextInputAction.next,
                        decoration: const InputDecoration(
                            labelText: '이메일',
                            prefixIcon: Icon(Icons.mail_outline))),
                    const SizedBox(height: 12),
                    TextField(
                        controller: _password,
                        obscureText: true,
                        textInputAction: _signupMode
                            ? TextInputAction.next
                            : TextInputAction.done,
                        decoration: const InputDecoration(
                            labelText: '비밀번호',
                            prefixIcon: Icon(Icons.lock_outline))),
                    if (!_signupMode)
                      Align(
                        alignment: Alignment.centerRight,
                        child: TextButton(
                          onPressed: _busy ? null : _resetPassword,
                          child: const Text('비밀번호를 잊으셨나요?'),
                        ),
                      ),
                    if (_signupMode) ...[
                      const SizedBox(height: 12),
                      TextField(
                          controller: _passwordConfirm,
                          obscureText: true,
                          textInputAction: TextInputAction.done,
                          decoration: const InputDecoration(
                              labelText: '비밀번호 확인',
                              prefixIcon: Icon(Icons.verified_user_outlined))),
                      const SizedBox(height: 12),
                      const Text('계정을 만들면 이용약관과 개인정보 처리방침에 동의한 것으로 봅니다.',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                              fontSize: 12, color: Color(0xFF5C7A66))),
                      Wrap(alignment: WrapAlignment.center, children: [
                        TextButton(
                            onPressed: () =>
                                openLegalDocument(context, 'terms.html'),
                            child: const Text('이용약관')),
                        TextButton(
                            onPressed: () =>
                                openLegalDocument(context, 'privacy.html'),
                            child: const Text('개인정보 처리방침')),
                      ]),
                    ],
                    if (_error != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: Text(
                          _error!,
                          style: const TextStyle(
                            color: Color(0xFF7A8178),
                            fontSize: 13,
                            height: 1.45,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    if (_info != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: Text(_info!,
                            style: Theme.of(context)
                                .textTheme
                                .bodyMedium
                                ?.copyWith(color: const Color(0xFF5C7A66))),
                      ),
                    const SizedBox(height: 18),
                    FilledButton(
                        onPressed:
                            _busy ? null : (_signupMode ? _signup : _login),
                        child: Text(_busy
                            ? '처리 중...'
                            : (_signupMode ? '계정 만들기' : '그린한 한 끼 시작하기'))),
                    const SizedBox(height: 10),
                    TextButton(
                        onPressed: _busy ? null : _toggleMode,
                        child: Text(
                            _signupMode ? '이미 계정이 있어요' : '처음 이용하시나요? 신규 등록')),
                  ]),
            ),
          ]),
        ),
      ),
    );
  }
}

class InviteCodeScreen extends StatefulWidget {
  const InviteCodeScreen(
      {super.key,
      required this.session,
      required this.me,
      required this.onSubmitted,
      required this.onSignOut});
  final User session;
  final Map<String, dynamic>? me;
  final Future<void> Function() onSubmitted;
  final Future<void> Function() onSignOut;

  @override
  State<InviteCodeScreen> createState() => _InviteCodeScreenState();
}

class _InviteCodeScreenState extends State<InviteCodeScreen> {
  final _code = TextEditingController();
  final _recoveryPhone = TextEditingController();
  bool _busy = false;
  bool _loadingProfile = true;
  PendingSignupProfile? _pendingProfile;
  String? _error;
  int _profileLoadGeneration = 0;

  bool get _rejected => widget.me?['status'] == 'rejected';

  String get _displayName {
    return signupDisplayName(
      sessionDisplayName: widget.session.displayName,
      meDisplayName: widget.me?['display_name'] as String?,
      pendingDisplayName: _pendingProfile?.displayName,
    );
  }

  String get _reusedPhone {
    final mePhone = widget.me?['phone'] as String? ?? '';
    if (isValidSignupPhone(mePhone)) return normalizeSignupPhone(mePhone);
    return normalizeSignupPhone(_pendingProfile?.phone ?? '');
  }

  bool get _needsPhoneRecovery =>
      !_loadingProfile && !isValidSignupPhone(_reusedPhone);

  String get _phone => _needsPhoneRecovery
      ? normalizeSignupPhone(_recoveryPhone.text)
      : _reusedPhone;

  @override
  void initState() {
    super.initState();
    _loadPendingProfile();
  }

  @override
  void didUpdateWidget(covariant InviteCodeScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.session.uid != widget.session.uid ||
        normalizeSignupEmail(oldWidget.session.email ?? '') !=
            normalizeSignupEmail(widget.session.email ?? '')) {
      _profileLoadGeneration++;
      _pendingProfile = null;
      _recoveryPhone.clear();
      _error = null;
      _loadingProfile = true;
      _loadPendingProfile();
    }
  }

  Future<void> _loadPendingProfile() async {
    final expectedUid = widget.session.uid;
    final expectedEmail = normalizeSignupEmail(widget.session.email ?? '');
    final generation = ++_profileLoadGeneration;
    PendingSignupProfile? profile;
    try {
      if (expectedEmail.isNotEmpty) {
        profile = await loadPendingSignupProfile(
            uid: expectedUid, email: expectedEmail);
      }
    } catch (error) {
      debugPrint('Pending sign-up profile load failed: ${error.runtimeType}');
    }
    if (!mounted ||
        generation != _profileLoadGeneration ||
        widget.session.uid != expectedUid ||
        normalizeSignupEmail(widget.session.email ?? '') != expectedEmail) {
      return;
    }
    setState(() {
      _pendingProfile = profile;
      _loadingProfile = false;
    });
  }

  @override
  void dispose() {
    _profileLoadGeneration++;
    _code.dispose();
    _recoveryPhone.dispose();
    super.dispose();
  }

  bool _validateReusedProfile() {
    if (_loadingProfile) return false;
    if (_displayName.isEmpty) {
      setState(() => _error = '가입할 때 입력한 이름을 확인할 수 없어요. 다시 로그인해 주세요.');
      return false;
    }
    if (!isValidSignupPhone(_phone)) {
      setState(() => _error = '전화번호는 010-XXXX-XXXX 형식으로 입력해 주세요.');
      return false;
    }
    return true;
  }

  Future<void> _clearPendingProfileBestEffort() async {
    final email = widget.session.email;
    if (email == null) return;
    try {
      await clearPendingSignupProfile(email);
    } catch (error) {
      debugPrint(
          'Pending sign-up profile cleanup failed: ${error.runtimeType}');
    }
  }

  Future<void> _submit() async {
    if (!_validateReusedProfile()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ApiClient(widget.session).requestJoin(
          inviteCode: _code.text.trim(),
          displayName: _displayName,
          phone: _phone);
      await _clearPendingProfileBestEffort();
      await widget.onSubmitted();
      if (!mounted) return;
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = friendlyLoadError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _registerConsumer() async {
    if (!_validateReusedProfile()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ApiClient(widget.session)
          .registerConsumer(displayName: _displayName, phone: _phone);
      await _clearPendingProfileBestEffort();
      await widget.onSubmitted();
      if (!mounted) return;
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = friendlyLoadError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AppScaffold(
      title: _rejected ? '이용 유형을 다시 선택해요' : '이용 유형 선택',
      subtitle: '장부업체 직원은 초대코드로, 일반 사용자는 키움페이로 이용할 수 있어요.',
      onSignOut: widget.onSignOut,
      child: BrandPanel(children: [
        const MiniSnackRow(),
        const SizedBox(height: 20),
        ListTile(
            leading: const Icon(Icons.person_outline),
            title: const Text('이름'),
            subtitle: Text(_displayName.isEmpty ? '-' : _displayName)),
        if (_loadingProfile)
          const ListTile(
              leading: Icon(Icons.phone_outlined),
              title: Text('연락처'),
              subtitle: Text('확인 중...'))
        else if (_needsPhoneRecovery) ...[
          const Text('가입할 때 입력한 전화번호를 확인할 수 없어요. 이용을 계속하려면 전화번호를 입력해 주세요.'),
          const SizedBox(height: 12),
          TextField(
              controller: _recoveryPhone,
              keyboardType: TextInputType.phone,
              decoration: const InputDecoration(
                  labelText: '전화번호',
                  hintText: '010-1234-5678',
                  prefixIcon: Icon(Icons.phone_outlined))),
        ] else
          ListTile(
              leading: const Icon(Icons.phone_outlined),
              title: const Text('연락처'),
              subtitle: Text(_phone)),
        const SizedBox(height: 16),
        FilledButton.icon(
            onPressed: _busy || _loadingProfile ? null : _registerConsumer,
            icon: const Icon(Icons.credit_card_rounded),
            label: Text(_busy ? '처리 중...' : '일반 사용자로 시작하기')),
        const SizedBox(height: 10),
        const Text('상품 금액은 키움페이에서 직접 결제합니다.',
            textAlign: TextAlign.center,
            style: TextStyle(
                color: Color(0xFF5C7A66), fontWeight: FontWeight.w700)),
        const Padding(
            padding: EdgeInsets.symmetric(vertical: 18),
            child: Divider(color: kLine)),
        const Text('장부업체 직원',
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
        const SizedBox(height: 10),
        TextField(
            controller: _code,
            decoration: const InputDecoration(
                labelText: '회사 초대코드',
                prefixIcon: Icon(Icons.confirmation_number_outlined))),
        if (_error != null) BrandNotice(text: _error!, kind: NoticeKind.error),
        const SizedBox(height: 16),
        OutlinedButton(
            onPressed: _busy || _loadingProfile ? null : _submit,
            child: Text(_busy ? '요청 중...' : '회사 장부 가입 요청')),
      ]),
    );
  }
}

class PendingScreen extends StatelessWidget {
  const PendingScreen(
      {super.key,
      required this.me,
      required this.onRefresh,
      required this.onSignOut});
  final Map<String, dynamic> me;
  final Future<void> Function() onRefresh;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    return AppScaffold(
      title: '승인 대기 중이에요',
      subtitle: '관리자가 확인하면 바로 한 끼를 시작할 수 있어요.',
      onSignOut: onSignOut,
      child: BrandPanel(children: [
        const Center(child: SproutMark(size: 96)),
        const SizedBox(height: 16),
        Text('${me['display_name']}님의 가입 요청을 회사 관리자에게 보냈어요.',
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
        const SizedBox(height: 16),
        OutlinedButton(onPressed: onRefresh, child: const Text('승인 상태 새로고침')),
      ]),
    );
  }
}

class BlockedScreen extends StatelessWidget {
  const BlockedScreen(
      {super.key,
      required this.status,
      required this.onRefresh,
      required this.onSignOut});
  final String status;
  final Future<void> Function() onRefresh;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    return AppScaffold(
      title: '사용할 수 없는 계정이에요',
      subtitle: '상태를 확인하고 다시 시도해 주세요.',
      onSignOut: onSignOut,
      child: BrandPanel(children: [
        BrandNotice(text: '현재 상태: $status', kind: NoticeKind.error),
        const SizedBox(height: 16),
        OutlinedButton(onPressed: onRefresh, child: const Text('새로고침')),
      ]),
    );
  }
}

class AccountSettingsScreen extends StatefulWidget {
  const AccountSettingsScreen(
      {super.key,
      required this.session,
      required this.me,
      required this.onSignOut});
  final User session;
  final Map<String, dynamic> me;
  final Future<void> Function() onSignOut;

  @override
  State<AccountSettingsScreen> createState() => _AccountSettingsScreenState();
}

class _AccountSettingsScreenState extends State<AccountSettingsScreen> {
  bool _deleting = false;

  // App Store 5.1.1(v) / Google Play: account deletion starts inside the app.
  Future<void> _confirmDeleteAccount() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('회원 탈퇴'),
        content: const Text('탈퇴하면 이름·휴대폰 번호 등 개인정보가 삭제되고 다시 복구할 수 없어요.\n\n'
            '남은 식권과 포인트는 모두 사라져요. 결제·이용 기록은 관련 법령에 따라 일정 기간 보관 후 파기돼요.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: const Text('취소')),
          TextButton(
              key: const Key('confirm-delete-account'),
              onPressed: () => Navigator.pop(dialogContext, true),
              style: TextButton.styleFrom(foregroundColor: Colors.red.shade700),
              child: const Text('탈퇴하기')),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _deleting = true);
    try {
      await ApiClient(widget.session).deleteAccount();
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('탈퇴가 완료됐어요. 그동안 이용해 주셔서 감사합니다.')));
      Navigator.of(context).popUntil((route) => route.isFirst);
      await widget.onSignOut();
    } catch (error) {
      if (!mounted) return;
      setState(() => _deleting = false);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text('탈퇴하지 못했어요: $error')));
    }
  }

  String get _roleLabel => switch (widget.me['role']) {
        'employee' => '임직원',
        'customer' => '일반 고객',
        'company_admin' => '회사 관리자',
        'merchant_admin' => '식당 관리자',
        _ => '사용자',
      };

  @override
  Widget build(BuildContext context) {
    final companyId = widget.me['company_id'] as String?;
    return Scaffold(
      appBar: AppBar(title: const Text('계정 설정')),
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.all(20), children: [
          const Text('계정 정보',
              style: TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
          const SizedBox(height: 12),
          ListTile(
              leading: const Icon(Icons.phone_outlined),
              title: const Text('연락처'),
              subtitle: Text(widget.me['phone'] as String? ?? '-')),
          const ListTile(
              leading: Icon(Icons.sms_outlined),
              title: Text('인증수단'),
              subtitle: Text('휴대폰 문자 인증')),
          ListTile(
              leading: const Icon(Icons.badge_outlined),
              title: const Text('계정 유형'),
              subtitle: Text(_roleLabel)),
          if (companyId != null)
            ListTile(
                leading: const Icon(Icons.business_outlined),
                title: const Text('소속 회사'),
                subtitle: Text(companyId)),
          const Divider(height: 36),
          ListTile(
              leading: const Icon(Icons.campaign_outlined),
              title: const Text('공지사항'),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                      builder: (_) => CommunityScreen(
                          session: widget.session, initialReviews: false)))),
          ListTile(
              leading: const Icon(Icons.star_outline),
              title: const Text('구매 인증 리뷰'),
              subtitle: const Text('이용 내역에 리뷰를 남겨 보세요'),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                      builder: (_) => CommunityScreen(
                          session: widget.session, initialReviews: true)))),
          ListTile(
              leading: const Icon(Icons.description_outlined),
              title: const Text('이용약관'),
              trailing: const Icon(Icons.open_in_new),
              onTap: () => openLegalDocument(context, 'terms.html')),
          ListTile(
              leading: const Icon(Icons.privacy_tip_outlined),
              title: const Text('개인정보 처리방침'),
              trailing: const Icon(Icons.open_in_new),
              onTap: () => openLegalDocument(context, 'privacy.html')),
          const SizedBox(height: 28),
          OutlinedButton.icon(
              onPressed: () async {
                Navigator.of(context).popUntil((route) => route.isFirst);
                await widget.onSignOut();
              },
              icon: const Icon(Icons.logout_rounded),
              label: const Text('로그아웃')),
          if (widget.me['role'] == 'customer' || widget.me['role'] == 'employee')
            TextButton(
                key: const Key('delete-account'),
                onPressed: _deleting ? null : _confirmDeleteAccount,
                style: TextButton.styleFrom(foregroundColor: Colors.red.shade700),
                child: Text(_deleting ? '탈퇴 처리 중…' : '회원 탈퇴')),
        ]),
      ),
    );
  }
}

class CommunityScreen extends StatefulWidget {
  const CommunityScreen(
      {super.key, required this.session, required this.initialReviews});
  final User session;
  final bool initialReviews;

  @override
  State<CommunityScreen> createState() => _CommunityScreenState();
}

ThemeData _communityTheme(BuildContext context) => Theme.of(context).copyWith(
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
      appBarTheme: AppBarTheme(
        backgroundColor: AppColors.bg,
        foregroundColor: AppColors.fg,
        surfaceTintColor: AppColors.bg,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: AppColors.cardHi,
        labelStyle: AppTextStyles.caption,
        hintStyle: AppTextStyles.caption,
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadii.button),
          borderSide: BorderSide(color: AppColors.line),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(AppRadii.button),
          borderSide: BorderSide(color: AppColors.blueSoft),
        ),
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          backgroundColor: AppColors.blue,
          foregroundColor: AppColors.onPrimary,
          disabledBackgroundColor: AppColors.cardHi,
          disabledForegroundColor: AppColors.fg2,
          minimumSize: const Size.fromHeight(54),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(AppRadii.button),
          ),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: AppColors.blueSoft,
          disabledForegroundColor: AppColors.fg2,
          side: BorderSide(color: AppColors.line),
          minimumSize: const Size.fromHeight(52),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(AppRadii.button),
          ),
        ),
      ),
    );

class _CommunityScreenState extends State<CommunityScreen> {
  late bool reviews;
  bool loading = true;
  Map<String, dynamic> data = {};
  List<dynamic> reviewable = [];
  int _loadGeneration = 0;

  @override
  void initState() {
    super.initState();
    reviews = widget.initialReviews;
    load();
  }

  Future<void> load() async {
    final generation = ++_loadGeneration;
    final requestedReviews = reviews;
    setState(() => loading = true);
    try {
      final api = ApiClient(widget.session);
      final nextData = requestedReviews
          ? await api.getReviews()
          : await api.getAnnouncements();
      final nextReviewable = requestedReviews
          ? mapList((await api.getReviewableTransactions())['items'])
          : <Map<String, dynamic>>[];
      if (!mounted || generation != _loadGeneration) return;
      data = nextData;
      reviewable = nextReviewable;
    } catch (e) {
      if (mounted && generation == _loadGeneration) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    } finally {
      if (mounted && generation == _loadGeneration) {
        setState(() => loading = false);
      }
    }
  }

  static const reportReasons = [
    '욕설·비방',
    '음란하거나 불쾌한 내용',
    '광고·스팸',
    '거짓 정보',
    '개인정보 노출',
    '기타',
  ];

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  /// Guideline 1.2: report a review. It disappears at once and goes to the
  /// restaurant admin as reported.
  Future<void> report(Map<String, dynamic> item) async {
    final reason = await showDialog<String>(
      context: context,
      builder: (dialogContext) => Theme(
        data: _communityTheme(dialogContext),
        child: SimpleDialog(
          backgroundColor: AppColors.card,
          surfaceTintColor: AppColors.card,
          title: Text('리뷰 신고', style: AppTextStyles.cardTitle),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 8),
              child: Text('신고 사유를 골라 주세요. 신고한 리뷰는 바로 숨겨지고 운영자가 확인해요.',
                  style: AppTextStyles.caption),
            ),
            for (final reason in reportReasons)
              SimpleDialogOption(
                key: ValueKey('report-reason-$reason'),
                onPressed: () => Navigator.pop(dialogContext, reason),
                child: Text(reason, style: AppTextStyles.body),
              ),
          ],
        ),
      ),
    );
    if (reason == null) return;
    try {
      await ApiClient(widget.session)
          .reportReview(item['id'].toString(), reason);
      _toast('신고했어요. 운영자가 확인할게요.');
      await load();
    } catch (e) {
      _toast(e.toString());
    }
  }

  /// Guideline 1.2: block the author; their reviews are not shown again.
  Future<void> block(Map<String, dynamic> item) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => Theme(
        data: _communityTheme(dialogContext),
        child: AlertDialog(
          backgroundColor: AppColors.card,
          surfaceTintColor: AppColors.card,
          title: Text('이 사용자 차단', style: AppTextStyles.cardTitle),
          content: Text('${item['author_name'] ?? '이 사용자'}의 리뷰가 더 이상 보이지 않아요.',
              style: AppTextStyles.body),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(dialogContext, false),
                child: const Text('취소')),
            TextButton(
                key: const ValueKey('block-confirm'),
                onPressed: () => Navigator.pop(dialogContext, true),
                child: const Text('차단')),
          ],
        ),
      ),
    );
    if (ok != true) return;
    try {
      await ApiClient(widget.session).blockReviewAuthor(item['id'].toString());
      _toast('차단했어요. 이 사용자의 리뷰는 보이지 않아요.');
      await load();
    } catch (e) {
      _toast(e.toString());
    }
  }

  void _selectTab(int index) {
    final nextReviews = index == 1;
    if (reviews == nextReviews) return;
    setState(() {
      reviews = nextReviews;
      data = {};
      reviewable = [];
    });
    load();
  }

  Future<void> write(Map<String, dynamic> tx) async {
    int rating = 5;
    final text = TextEditingController();
    final picked = <XFile>[];
    await showDialog(
      context: context,
      builder: (dialogContext) => Theme(
        data: _communityTheme(dialogContext),
        child: StatefulBuilder(
          builder: (context, setLocal) => AlertDialog(
            backgroundColor: AppColors.card,
            surfaceTintColor: AppColors.card,
            title: Text('리뷰 작성', style: AppTextStyles.cardTitle),
            content: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Wrap(
                  children: List.generate(
                    5,
                    (i) => IconButton(
                      tooltip: '${i + 1}점',
                      onPressed: () => setLocal(() => rating = i + 1),
                      icon: Icon(
                        i < rating
                            ? Icons.star_rounded
                            : Icons.star_border_rounded,
                        color: AppColors.gold,
                      ),
                    ),
                  ),
                ),
                TextField(
                  controller: text,
                  maxLength: 2000,
                  maxLines: 4,
                  style: AppTextStyles.body,
                  decoration: InputDecoration(
                    labelText: '후기 내용 (선택)',
                    labelStyle: AppTextStyles.caption,
                  ),
                ),
                OutlinedButton.icon(
                  onPressed: picked.length >= 3
                      ? null
                      : () async {
                          final images = await ImagePicker().pickMultiImage(
                              imageQuality: 90, limit: 3 - picked.length);
                          setLocal(() =>
                              picked.addAll(images.take(3 - picked.length)));
                        },
                  icon: const Icon(Icons.add_photo_alternate_outlined),
                  label: Text('사진 추가 (${picked.length}/3)'),
                ),
              ]),
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('취소'),
              ),
              FilledButton(
                onPressed: () async {
                  try {
                    final api = ApiClient(widget.session);
                    final urls = <String>[];
                    for (final image in picked) {
                      urls.add(await api.uploadReviewImage(image));
                    }
                    await api.createReview(
                        (tx['id'] as num).toInt(), rating, text.text, urls);
                    if (dialogContext.mounted) Navigator.pop(dialogContext);
                    await load();
                  } catch (e) {
                    if (context.mounted) {
                      ScaffoldMessenger.of(context)
                          .showSnackBar(SnackBar(content: Text(e.toString())));
                    }
                  }
                },
                child: const Text('등록하기'),
              ),
            ],
          ),
        ),
      ),
    );
    text.dispose();
  }

  @override
  Widget build(BuildContext context) => CommunityContent(
        reviews: reviews,
        loading: loading,
        data: data,
        reviewable: reviewable,
        onTabChanged: _selectTab,
        onRefresh: load,
        onWrite: write,
        onReport: report,
        onBlock: block,
      );
}

class CommunityContent extends StatelessWidget {
  const CommunityContent({
    super.key,
    required this.reviews,
    required this.loading,
    required this.data,
    required this.reviewable,
    required this.onTabChanged,
    required this.onRefresh,
    required this.onWrite,
    this.onReport,
    this.onBlock,
  });

  final bool reviews;
  final bool loading;
  final Map<String, dynamic> data;
  final List<dynamic> reviewable;
  final ValueChanged<int> onTabChanged;
  final Future<void> Function() onRefresh;
  final ValueChanged<Map<String, dynamic>> onWrite;
  final ValueChanged<Map<String, dynamic>>? onReport;
  final ValueChanged<Map<String, dynamic>>? onBlock;

  @override
  Widget build(BuildContext context) {
    final items = mapList(data['items']);
    return Theme(
      data: _communityTheme(context),
      child: Scaffold(
        backgroundColor: AppColors.bg,
        appBar: AppBar(title: const Text('커뮤니티')),
        body: loading
            ? Center(
                child: CircularProgressIndicator(color: AppColors.blue))
            : RefreshIndicator(
                color: AppColors.blue,
                backgroundColor: AppColors.card,
                onRefresh: onRefresh,
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(18, 8, 18, 30),
                  children: [
                    AppTabBar(
                      key: const ValueKey('community-tabs'),
                      index: reviews ? 1 : 0,
                      items: const [
                        (Icons.campaign_rounded, '공지사항'),
                        (Icons.rate_review_rounded, '리뷰'),
                      ],
                      onChanged: onTabChanged,
                    ),
                    if (reviews) ...[
                      dashboard.SectionHeader(
                        leading: Icon(Icons.star_rounded,
                            color: AppColors.gold, size: 20),
                        title:
                            '${data['average_rating'] ?? 0} (${data['review_count'] ?? 0}개 후기)',
                      ),
                      if (reviewable.isNotEmpty)
                        const dashboard.SectionHeader(title: '작성 가능한 리뷰'),
                      for (final tx in reviewable)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: DarkCard(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Row(children: [
                                  Icon(Icons.verified_rounded,
                                      color: AppColors.blueSoft, size: 20),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text('리뷰 작성 가능',
                                        style: AppTextStyles.cardTitle),
                                  ),
                                ]),
                                const SizedBox(height: 8),
                                Text(
                                  '${shortKoreanDate(tx['created_at']?.toString())} · ${won((tx['amount'] as num?)?.abs())}',
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: AppTextStyles.caption
                                      .copyWith(height: 1.4),
                                ),
                                const SizedBox(height: 14),
                                FilledButton.icon(
                                  onPressed: () => onWrite(
                                      (tx as Map).cast<String, dynamic>()),
                                  icon:
                                      const Icon(Icons.edit_rounded, size: 18),
                                  label: const Text('리뷰 쓰기'),
                                ),
                              ],
                            ),
                          ),
                        ),
                      if (items.isEmpty)
                        const Padding(
                          padding: EdgeInsets.only(top: 12),
                          child: _CommunityEmptyState(
                            icon: Icons.rate_review_outlined,
                            message: '아직 등록된 리뷰가 없어요.',
                          ),
                        )
                      else
                        for (final item in items)
                          Padding(
                            padding: const EdgeInsets.only(top: 12),
                            child: _CommunityItemCard(
                              item: item,
                              reviews: true,
                              onReport: onReport == null
                                  ? null
                                  : () => onReport!(item),
                              onBlock: onBlock == null
                                  ? null
                                  : () => onBlock!(item),
                            ),
                          ),
                    ] else ...[
                      const dashboard.SectionHeader(title: '공지사항'),
                      if (items.isEmpty)
                        const Padding(
                          padding: EdgeInsets.only(top: 12),
                          child: _CommunityEmptyState(
                            icon: Icons.campaign_outlined,
                            message: '등록된 공지사항이 아직 없어요.',
                          ),
                        )
                      else
                        for (final item in items)
                          Padding(
                            padding: const EdgeInsets.only(top: 12),
                            child:
                                _CommunityItemCard(item: item, reviews: false),
                          ),
                    ],
                  ],
                ),
              ),
      ),
    );
  }
}

class _CommunityItemCard extends StatelessWidget {
  const _CommunityItemCard(
      {required this.item, required this.reviews, this.onReport, this.onBlock});

  final Map<String, dynamic> item;
  final bool reviews;
  final VoidCallback? onReport;
  final VoidCallback? onBlock;

  @override
  Widget build(BuildContext context) {
    final rating = (item['rating'] as num?)?.toInt() ?? 0;
    return DarkCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (item['pinned'] == true) ...[
              Icon(Icons.push_pin_rounded,
                  color: AppColors.gold, size: 18),
              const SizedBox(width: 6),
            ],
            Expanded(
              child: Text(
                (reviews ? item['author_name'] : item['title'] ?? '')
                    .toString(),
                style: AppTextStyles.cardTitle,
              ),
            ),
            if (reviews && item['is_own'] != true && onReport != null)
              SizedBox(
                width: 32,
                height: 28,
                child: PopupMenuButton<String>(
                  key: ValueKey('review-menu-${item['id']}'),
                  tooltip: '신고·차단',
                  padding: EdgeInsets.zero,
                  color: AppColors.cardHi,
                  icon: Icon(Icons.more_horiz_rounded,
                      color: AppColors.fg2, size: 20),
                  onSelected: (value) =>
                      value == 'report' ? onReport!() : onBlock?.call(),
                  itemBuilder: (_) => [
                    PopupMenuItem(
                        value: 'report',
                        child: Text('신고하기', style: AppTextStyles.body)),
                    PopupMenuItem(
                        value: 'block',
                        child: Text('이 사용자 차단', style: AppTextStyles.body)),
                  ],
                ),
              ),
          ]),
          if (reviews && item['status'] == 'hidden' && item['is_own'] == true)
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
              decoration: BoxDecoration(
                color: AppColors.gold.withValues(alpha: .15),
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text('관리자 숨김 · 나에게만 표시',
                  style: TextStyle(
                      color: AppColors.gold,
                      fontSize: 12,
                      fontWeight: FontWeight.w800)),
            ),
          if (reviews) ...[
            const SizedBox(height: 8),
            _RatingStars(rating: rating),
          ],
          const SizedBox(height: 8),
          Text((item['content'] ?? '').toString(),
              style: AppTextStyles.body.copyWith(height: 1.55)),
          if (reviews && item['image_urls'] is List) ...[
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: (item['image_urls'] as List)
                  .map<Widget>((url) => ClipRRect(
                        borderRadius: BorderRadius.circular(AppRadii.icon),
                        child: Image.network(
                          url.toString(),
                          width: 88,
                          height: 88,
                          fit: BoxFit.cover,
                          loadingBuilder: (context, child, progress) =>
                              progress == null
                                  ? child
                                  : Container(
                                      width: 88,
                                      height: 88,
                                      color: AppColors.cardHi,
                                      alignment: Alignment.center,
                                      child: SizedBox(
                                        width: 22,
                                        height: 22,
                                        child: CircularProgressIndicator(
                                            strokeWidth: 2,
                                            color: AppColors.blueSoft),
                                      ),
                                    ),
                          errorBuilder: (_, __, ___) => Container(
                            width: 88,
                            height: 88,
                            color: AppColors.cardHi,
                            alignment: Alignment.center,
                            child: Icon(Icons.broken_image_outlined,
                                color: AppColors.fg2),
                          ),
                        ),
                      ))
                  .toList(),
            ),
          ],
          if (reviews && item['owner_reply'] != null)
            Container(
              margin: const EdgeInsets.only(top: 12),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppColors.cardHi,
                borderRadius: BorderRadius.circular(AppRadii.button),
                border: Border.all(color: AppColors.lineSoft),
              ),
              child:
                  Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.storefront_rounded,
                    color: AppColors.blueSoft, size: 18),
                const SizedBox(width: 8),
                Expanded(
                  child: Text('사장님 답글: ${item['owner_reply']}',
                      style: AppTextStyles.caption.copyWith(height: 1.45)),
                ),
              ]),
            ),
          const SizedBox(height: 10),
          Text(shortKoreanDate(item['created_at']?.toString()),
              style: AppTextStyles.caption),
        ],
      ),
    );
  }
}

class _RatingStars extends StatelessWidget {
  const _RatingStars({required this.rating});

  final int rating;

  @override
  Widget build(BuildContext context) => Semantics(
        label: '평점 $rating점',
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (var i = 0; i < 5; i++)
              Icon(
                i < rating ? Icons.star_rounded : Icons.star_border_rounded,
                color: AppColors.gold,
                size: 18,
              ),
          ],
        ),
      );
}

class _CommunityEmptyState extends StatelessWidget {
  const _CommunityEmptyState({required this.icon, required this.message});

  final IconData icon;
  final String message;

  @override
  Widget build(BuildContext context) => DarkCard(
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 18),
          child: Column(children: [
            Icon(icon, color: AppColors.fg2, size: 34),
            const SizedBox(height: 10),
            Text(message,
                textAlign: TextAlign.center, style: AppTextStyles.caption),
          ]),
        ),
      );
}

typedef PaymentConfirmer = Future<Map<String, dynamic>> Function({
  required String orderId,
  required int amount,
});

class PendingPaymentRecoveryBanner extends StatelessWidget {
  const PendingPaymentRecoveryBanner({
    super.key,
    required this.load,
    required this.onTap,
  });

  final PendingPaymentLoadResult load;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final malformed = load.validity == PendingPaymentValidity.malformed;
    final stale = load.validity == PendingPaymentValidity.stale;
    // S1: same dark card as home, blue spinner.
    return Material(
      key: const ValueKey('pending-banner'),
      color: AppColors.card,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: AppColors.line),
      ),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(18),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(children: [
            SizedBox(
              width: 34,
              height: 34,
              child: malformed
                  ? Icon(Icons.info_outline_rounded,
                      color: AppColors.blueSoft, size: 30)
                  : CircularProgressIndicator(
                      strokeWidth: 3,
                      color: AppColors.blueSoft,
                      backgroundColor: AppColors.pick(const Color(0x385B87FF), AppColors.blue.withValues(alpha: .22)),
                    ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    malformed ? '확인이 필요한 결제 기록이 있어요' : '결제 승인을 확인하고 있어요',
                    style: TextStyle(
                        fontFamily: 'Pretendard',
                        color: AppColors.fg,
                        fontSize: 15,
                        fontWeight: FontWeight.w900),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    malformed
                        ? '기록을 삭제하지 않았어요. 눌러서 안내를 확인해 주세요.'
                        : stale
                            ? '오래된 기록이지만 결제 여부를 다시 안전하게 확인할 수 있어요.'
                            : '눌러서 결제 상태를 확인해 주세요.',
                    style: TextStyle(
                      fontFamily: 'Pretendard',
                      color: AppColors.fg2,
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
              ),
            ),
            Icon(Icons.chevron_right_rounded, color: AppColors.fg2),
          ]),
        ),
      ),
    );
  }
}

class PendingPaymentRecoveryScreen extends StatefulWidget {
  const PendingPaymentRecoveryScreen({
    super.key,
    required this.load,
    required this.store,
    required this.confirmPayment,
    this.readRecovery,
    this.abandon,
    this.retryDelay = const Duration(seconds: 30),
  });

  final PendingPaymentLoadResult load;
  final PendingPaymentStore store;
  final PaymentConfirmer confirmPayment;

  /// Server order read + owner stop, used by "결제창에서 취소했어요".
  final PendingRecoveryReader? readRecovery;
  final PendingOrderAbandoner? abandon;
  final Duration retryDelay;

  @override
  State<PendingPaymentRecoveryScreen> createState() =>
      _PendingPaymentRecoveryScreenState();
}

class _PendingPaymentRecoveryScreenState
    extends State<PendingPaymentRecoveryScreen> with WidgetsBindingObserver {
  Timer? _retryTimer;
  bool _confirming = false;
  bool _cancelling = false;
  int _confirmationAttempt = 0;
  PaymentCompletionData? _completion;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (widget.load.payment != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _confirm());
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _retryTimer?.cancel();
      unawaited(_confirm());
    }
  }

  void _scheduleRetry() {
    _retryTimer?.cancel();
    if (!mounted || widget.load.payment == null) return;
    _retryTimer = Timer(widget.retryDelay, () => unawaited(_confirm()));
  }

  Future<void> _confirm() async {
    final payment = widget.load.payment;
    if (payment == null || _confirming || _completion != null || !mounted) {
      return;
    }
    _retryTimer?.cancel();
    final attempt = _confirmationAttempt++;
    setState(() {
      _confirming = true;
      _error = null;
    });
    try {
      final confirmed = await widget.confirmPayment(
        orderId: payment.orderId,
        amount: payment.amount,
      );
      await widget.store.clear(payment);
      if (!mounted) return;
      setState(
          () => _completion = PaymentCompletionData.fromConfirmDto(confirmed));
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.isPaymentPending) {
        final retry = shouldRetryPaymentConfirmation(error, attempt);
        setState(() => _error = retry
            ? '아직 결제 승인을 기다리고 있어요. 30초 후 다시 확인합니다.'
            : '자동 확인을 마쳤어요. 결제를 완료했다면 아래 버튼으로 다시 확인해 주세요.');
        if (retry) _scheduleRetry();
      } else {
        setState(() => _error = error.message);
      }
    } catch (error) {
      if (mounted) setState(() => _error = friendlyLoadError(error));
    } finally {
      _confirming = false;
    }
  }

  Future<void> _leavePendingPaymentRecovery() async {
    if (_confirming || _cancelling) return;
    _retryTimer?.cancel();
    final payment = widget.load.payment;
    final read = widget.readRecovery, stop = widget.abandon;
    if (payment == null || read == null || stop == null) {
      // No server path: keep the record (a local claim is not proof).
      if (mounted) Navigator.of(context).pop(false);
      return;
    }
    // The buyer says they did not pay. Ask the server: a paid order is
    // confirmed instead; an unpaid one gets an owner stop and the record is
    // removed; anything uncertain keeps the record and says so.
    setState(() {
      _cancelling = true;
      _error = null;
    });
    final outcome = await settleClosedCheckout(
      payment: payment,
      store: widget.store,
      readRecovery: read,
      abandon: stop,
    );
    if (!mounted) return;
    setState(() => _cancelling = false);
    switch (outcome) {
      case PendingSettleOutcome.cleared:
        Navigator.of(context).pop(false);
      case PendingSettleOutcome.paid:
      case PendingSettleOutcome.completed:
        await _confirm();
      case PendingSettleOutcome.unknown:
        setState(() => _error =
            '주문을 취소하지 못했어요. 결제가 진행됐을 수 있어 기록은 남겨 두었어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  @override
  void dispose() {
    _retryTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final completion = _completion;
    if (completion != null) {
      return PaymentCompletionScreen(
        payment: completion,
        onDone: () => Navigator.of(context).pop(true),
      );
    }
    if (widget.load.validity == PendingPaymentValidity.malformed) {
      return const _PendingDarkScaffold(
        title: '결제 기록 확인',
        children: [
          SizedBox(height: 36),
          _PendingIconCircle(icon: Icons.info_outline_rounded),
          SizedBox(height: 16),
          _PendingHeading('저장된 결제 기록을 안전하게 읽을 수 없어요'),
          SizedBox(height: 8),
          _PendingSub('결제가 진행됐을 수 있어 기록은 삭제하지 않았어요. 고객센터에 결제 확인을 요청해 주세요.'),
        ],
      );
    }
    final stale = widget.load.validity == PendingPaymentValidity.stale;
    final payment = widget.load.payment;
    final busy = _confirming || _cancelling;
    // S1: dark page, blue progress ring, order card, note, pinned actions.
    return _PendingDarkScaffold(
      title: '결제 상태 확인',
      bottom: [
        _PendingButton(
          key: const ValueKey('pending-recheck'),
          label: _confirming ? '확인 중…' : '지금 다시 확인',
          primary: true,
          onPressed: busy ? null : () => unawaited(_confirm()),
        ),
        _PendingButton(
          key: const ValueKey('pending-cancel'),
          label: _cancelling ? '주문 취소 확인 중…' : '결제하지 않았어요 (주문 취소)',
          primary: false,
          onPressed:
              busy ? null : () => unawaited(_leavePendingPaymentRecovery()),
        ),
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text('결제하지 않았다면 눌러 주세요. 결제된 주문은 취소되지 않아요.',
              textAlign: TextAlign.center,
              style: TextStyle(color: AppColors.pick(const Color(0xFF5F6779), AppColors.fg2), fontSize: 12)),
        ),
      ],
      children: [
        const SizedBox(height: 30),
        Center(
          child: SizedBox(
            width: 96,
            height: 96,
            child: _confirming
                ? CircularProgressIndicator(
                    key: const ValueKey('pending-ring'),
                    strokeWidth: 5,
                    color: AppColors.blueSoft,
                    backgroundColor: AppColors.pick(const Color(0x295B87FF), AppColors.blue.withValues(alpha: .18)),
                  )
                : const _PendingIconCircle(icon: Icons.schedule_rounded),
          ),
        ),
        const SizedBox(height: 18),
        _PendingHeading(
            _confirming ? '결제 승인을 확인하고 있어요' : '아직 승인을 기다리고 있어요'),
        const SizedBox(height: 8),
        _PendingSub(_confirming
            ? '결제 회사에 승인 결과를 묻는 중이에요.\n잠시만 기다려 주세요.'
            : '결제를 마쳤다면 곧 확인돼요.'),
        if (payment != null) ...[
          const SizedBox(height: 22),
          Container(
            key: const ValueKey('pending-order-card'),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            decoration: BoxDecoration(
              color: AppColors.card,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: AppColors.line),
            ),
            child: Column(children: [
              _PendingRow('결제 금액', formatPaymentAmount(payment.amount)),
              _PendingRow('주문 시각',
                  formatPaymentDateTime(payment.createdAt.toIso8601String())),
              _PendingRow('주문번호', payment.orderId, last: true),
            ]),
          ),
        ],
        if (stale) ...[
          const SizedBox(height: 12),
          const _PendingNote('오래된 기록도 삭제하지 않고 서버에서 결제 여부를 확인해요.'),
        ],
        if (_error != null) ...[
          const SizedBox(height: 12),
          _PendingNote(_error!),
        ],
      ],
    );
  }
}

class _PendingDarkScaffold extends StatelessWidget {
  const _PendingDarkScaffold(
      {required this.title, required this.children, this.bottom = const []});
  final String title;
  final List<Widget> children;
  final List<Widget> bottom;

  @override
  Widget build(BuildContext context) => DefaultTextStyle.merge(
        style: const TextStyle(fontFamily: 'Pretendard'),
        child: Scaffold(
          backgroundColor: AppColors.bg,
          appBar: AppBar(
            backgroundColor: AppColors.bg,
            surfaceTintColor: AppColors.bg,
            foregroundColor: AppColors.fg,
            titleSpacing: 4,
            title: Text(title,
                style: const TextStyle(
                    fontFamily: 'Pretendard',
                    fontSize: 17,
                    fontWeight: FontWeight.w800)),
          ),
          body: SafeArea(
            top: false,
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
              children: children,
            ),
          ),
          bottomNavigationBar: bottom.isEmpty
              ? null
              : Container(
                  color: AppColors.bg,
                  child: SafeArea(
                    minimum: const EdgeInsets.fromLTRB(20, 8, 20, 14),
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      for (var i = 0; i < bottom.length; i++) ...[
                        if (i > 0) const SizedBox(height: 8),
                        bottom[i],
                      ],
                    ]),
                  ),
                ),
        ),
      );
}

class _PendingIconCircle extends StatelessWidget {
  const _PendingIconCircle({required this.icon});
  final IconData icon;

  @override
  Widget build(BuildContext context) => Center(
        child: Container(
          width: 96,
          height: 96,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            border: Border.all(color: AppColors.line, width: 5),
          ),
          child: Icon(icon, color: AppColors.fg2, size: 40),
        ),
      );
}

class _PendingHeading extends StatelessWidget {
  const _PendingHeading(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Text(text,
      textAlign: TextAlign.center,
      style: TextStyle(
          color: AppColors.fg,
          fontSize: 23,
          height: 1.3,
          fontWeight: FontWeight.w900));
}

class _PendingSub extends StatelessWidget {
  const _PendingSub(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Text(text,
      textAlign: TextAlign.center,
      style: TextStyle(color: AppColors.fg2, fontSize: 14, height: 1.5));
}

class _PendingRow extends StatelessWidget {
  const _PendingRow(this.label, this.value, {this.last = false});
  final String label;
  final String value;
  final bool last;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(vertical: 11),
        decoration: BoxDecoration(
            border: last
                ? null
                : Border(bottom: BorderSide(color: AppColors.line))),
        child: Row(children: [
          Text(label,
              style: TextStyle(color: AppColors.fg2, fontSize: 13.5)),
          const SizedBox(width: 12),
          Expanded(
            child: Text(value,
                textAlign: TextAlign.right,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                    color: AppColors.fg,
                    fontSize: 13.5,
                    fontWeight: FontWeight.w800)),
          ),
        ]),
      );
}

class _PendingNote extends StatelessWidget {
  const _PendingNote(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Container(
        key: const ValueKey('pending-note'),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: AppColors.blue.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.info_outline_rounded,
              size: 17, color: AppColors.pick(const Color(0xFFCFDCFF), AppColors.blueSoft)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(text,
                style: TextStyle(
                    color: AppColors.pick(const Color(0xFFCFDCFF), AppColors.fg), fontSize: 13, height: 1.5)),
          ),
        ]),
      );
}

class _PendingButton extends StatelessWidget {
  const _PendingButton(
      {super.key,
      required this.label,
      required this.primary,
      required this.onPressed});
  final String label;
  final bool primary;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => SizedBox(
        width: double.infinity,
        height: primary ? 54 : 50,
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: primary ? AppColors.blue : AppColors.cardHi,
            foregroundColor: primary ? AppColors.pick(Colors.white, AppColors.onPrimary) : AppColors.pick(const Color(0xFFC9D0DE), AppColors.fg),
            disabledBackgroundColor: AppColors.cardHi,
            disabledForegroundColor: AppColors.pick(const Color(0xFF5F6779), AppColors.fg2),
            side: primary ? null : BorderSide(color: AppColors.line),
            shape:
                RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            textStyle: TextStyle(
                fontFamily: 'Pretendard',
                fontSize: primary ? 16 : 15,
                fontWeight: FontWeight.w800),
          ),
          onPressed: onPressed,
          child: Text(label),
        ),
      );
}

/// A refresh in the background may only replace the screen with an error when there is nothing to show.
bool keepsScreenOnLoadFailure({required bool quiet, required bool hasProfile}) =>
    quiet && hasProfile;

class HomeScreen extends StatefulWidget {
  const HomeScreen(
      {super.key,
      required this.session,
      required this.me,
      required this.onRefresh,
      required this.onQuietRefresh,
      required this.onSignOut});
  final User session;
  final Map<String, dynamic> me;
  final Future<void> Function() onRefresh;

  /// Reads the account again without a loading or error screen.
  final Future<void> Function() onQuietRefresh;
  final Future<void> Function() onSignOut;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  PendingPaymentStore? _pendingStore;
  PendingPaymentLoadResult? _pendingLoad;
  late Future<TodayMenu?> _todayMenuFuture;
  late Future<int> _couponCountFuture;
  // Employees only: the server catalog decides subsidized vs. plain employee.
  late SubsidyCheck _subsidy;
  late Future<bool> _subsidizedFuture;

  User get session => widget.session;
  Map<String, dynamic> get me => widget.me;
  Future<void> Function() get onRefresh => widget.onRefresh;
  Future<void> Function() get onSignOut => widget.onSignOut;

  @override
  void initState() {
    super.initState();
    _todayMenuFuture = DailyMenuClient().getTodayMenu();
    _couponCountFuture = _loadCouponCount();
    _subsidizedFuture = _loadSubsidized();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_loadPendingPayment());
    WidgetsBinding.instance.addPostFrameCallback((_) => _askEmployeeInvite());
  }

  /// A company registered this member's number: ask once per app start
  /// whether to become its employee, and tell the server the answer.
  Future<void> _askEmployeeInvite() async {
    if (!mounted) return;
    final offer = EmployeeInviteOffer.fromMe(me);
    if (!shouldAskEmployeeInvite(offer)) return;
    final accept = await showEmployeeInviteDialog(context, offer!);
    if (accept == null || !mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ApiClient(widget.session)
          .respondEmployeeInvite(inviteId: offer.inviteId, accept: accept);
      messenger.showSnackBar(SnackBar(
          content: Text(accept
              ? '${offer.companyName} 직원으로 전환했어요.'
              : '전환하지 않았어요. 회사 관리자에게 거절로 표시돼요.')));
    } catch (error) {
      messenger
          .showSnackBar(SnackBar(content: Text(friendlyLoadError(error))));
    }
    if (mounted) await widget.onRefresh();
  }

  Future<void> _refreshHome() async {
    final menuFuture = DailyMenuClient().getTodayMenu();
    final couponFuture = _loadCouponCount();
    setState(() {
      _todayMenuFuture = menuFuture;
      _couponCountFuture = couponFuture;
    });
    unawaited(_recheckSubsidized());
    await Future.wait([
      widget.onRefresh(),
      _ignoreTodayMenuError(menuFuture),
      _ignoreCouponError(couponFuture),
      _loadPendingPayment(),
    ]);
  }

  Future<void> _ignoreTodayMenuError(Future<TodayMenu?> future) async {
    try {
      await future;
    } catch (_) {
      // FutureBuilder renders the non-blocking menu error state.
    }
  }

  Future<int> _loadCouponCount() async =>
      (await ApiClient(widget.session).getCoupons()).availableCount;

  /// Starts over: another account or company.
  Future<bool> _loadSubsidized() {
    final employee = me['role'] == 'employee';
    final session = widget.session;
    _subsidy = SubsidyCheck(
      memoryKey: 'subsidized.${session.uid}.${me['company_id']}',
      ask: () async =>
          employee &&
          (await ApiClient(session).getVoucherProducts()).purchaseMode ==
              VoucherPurchaseMode.subsidized,
    );
    return _subsidy.load()..ignore(); // the cards render the failure
  }

  /// Asks again (pull to refresh, app reopened). The card changes only when the answer is news.
  Future<void> _recheckSubsidized() async {
    final check = _subsidy;
    final before = check.known;
    try {
      final answer = await check.load();
      if (!mounted || check != _subsidy || answer == before) return;
      setState(() => _subsidizedFuture = Future.value(answer));
    } catch (_) {
      // Still unknown: the dash stays, and the next refresh asks again.
    }
  }

  Future<void> _ignoreCouponError(Future<int> future) async {
    try {
      await future;
    } catch (_) {
      // The ticket card keeps rendering and shows a dash for coupon count.
    }
  }

  Future<void> _reloadCoupons() async {
    final future = _loadCouponCount();
    if (!mounted) return;
    setState(() => _couponCountFuture = future);
    await _ignoreCouponError(future);
  }

  @override
  void didUpdateWidget(HomeScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.me, widget.me)) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _askEmployeeInvite());
    }
    if (oldWidget.session.uid != widget.session.uid) {
      _pendingLoad = null;
      _couponCountFuture = _loadCouponCount();
      _subsidizedFuture = _loadSubsidized();
      unawaited(_loadPendingPayment());
    } else if (membershipChanged(oldWidget.me, widget.me)) {
      // Became an employee (or moved company) while the app was open: ask again
      // whether the company subsidizes vouchers, or the home card keeps the
      // answer from before and shows the wrong kind of card until a restart.
      _subsidizedFuture = _loadSubsidized();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_loadPendingPayment());
      // Not over an open checkout: it refreshes by itself when it ends.
      if (!OpenCheckout.isOpen) unawaited(widget.onQuietRefresh());
      if (_subsidy.known == null) unawaited(_recheckSubsidized());
    }
  }

  /// Leaving the purchase or QR tab: vouchers may have been bought or used there.
  Future<void> _leftActionPage() {
    if (_subsidy.known == null) unawaited(_recheckSubsidized());
    return Future.wait([widget.onQuietRefresh(), _loadPendingPayment()]);
  }

  Future<void> _loadPendingPayment() async {
    // The buyer is still paying on the checkout above this screen (e.g. just
    // came back from the bank app). That screen settles its own order.
    if (OpenCheckout.isOpen) return;
    final expectedUid = widget.session.uid;
    final store = _pendingStore ??= PendingPaymentStore(
      SharedPreferencesPendingPaymentPreferences(
        await SharedPreferences.getInstance(),
      ),
    );
    final result = store.load(expectedUid);
    if (!mounted || widget.session.uid != expectedUid) return;
    final payment = result?.payment;
    if (result != null &&
        payment != null &&
        result.validity != PendingPaymentValidity.malformed) {
      // Checkout closed earlier (app killed, back button…): ask the server
      // before showing "결제 승인을 확인하고 있어요". Only a server-recorded
      // stop removes it; a paid/uncertain order keeps the banner. A record
      // newer than 2 minutes may still be mid-approval, so it is only read.
      final api = ApiClient(widget.session);
      final age = DateTime.now().toUtc().difference(payment.createdAt);
      final outcome = await settleClosedCheckout(
        payment: payment,
        store: store,
        readRecovery: api.getPaymentRecovery,
        abandon: api.abandonCheckout,
        allowAbandon: age > const Duration(minutes: 2),
        confirm: (orderId, amount) =>
            api.confirmPayment(orderId: orderId, amount: amount),
      );
      if (!mounted || widget.session.uid != expectedUid) return;
      if (outcome == PendingSettleOutcome.cleared ||
          outcome == PendingSettleOutcome.completed) {
        setState(() => _pendingLoad = null);
        // Paid: the vouchers are in, so show the new balance at once.
        if (outcome == PendingSettleOutcome.completed) {
          unawaited(widget.onRefresh());
        }
        return;
      }
    }
    setState(() => _pendingLoad = result);
  }

  Future<void> _openPendingRecovery() async {
    final load = _pendingLoad;
    final store = _pendingStore;
    if (load == null || store == null || !mounted) return;
    final recovered = await Navigator.of(context).push<bool>(MaterialPageRoute(
      builder: (_) => PendingPaymentRecoveryScreen(
        load: load,
        store: store,
        confirmPayment: ({required orderId, required amount}) =>
            ApiClient(widget.session)
                .confirmPayment(orderId: orderId, amount: amount),
        readRecovery: ApiClient(widget.session).getPaymentRecovery,
        abandon: ApiClient(widget.session).abandonCheckout,
      ),
    ));
    if (!mounted) return;
    await _loadPendingPayment();
    if (recovered == true) await widget.onRefresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final isConsumer =
        me['account_type'] == 'voucher' || me['role'] == 'customer';
    final api = ApiClient(session);
    Future<void> openCouponWallet() async {
      await Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => CouponWalletScreen(loadCoupons: api.getCoupons)));
      if (mounted) await _reloadCoupons();
    }

    final rawPointBalance = me['point_balance'];
    final pointBalance = rawPointBalance is num
        ? rawPointBalance.round()
        : int.tryParse('$rawPointBalance');

    return UserDashboardShell(
      data: me,
      couponCountFuture: _couponCountFuture,
      subsidizedFuture: _subsidizedFuture,
      pointBalance: pointBalance,
      onRefresh: _refreshHome,
      onLeaveActionPage: _leftActionPage,
      purchaseHistoryLoader: api.getPurchaseHistory,
      restaurantsLoader: api.getRestaurants,
      onOpenPurchase: (purchase) => Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => PurchaseReceiptScreen(
            load: () => api.getPurchaseReceipt('${purchase['order_id']}'),
          ),
        ),
      ),
      todayMenuCard: FutureBuilder<TodayMenu?>(
        future: _todayMenuFuture,
        builder: (context, snapshot) => _TodayMenuCard(
          todayMenu: snapshot.data,
          monthUsed: null,
          loading: snapshot.connectionState != ConnectionState.done,
          error: snapshot.hasError
              ? friendlyLoadError(snapshot.error!)
              : null,
        ),
      ),
      partnerBanner: PartnerBannerSlot(
        api: BannerApi(api.bannerTransport),
        placement: BannerPlacement.homeBottom,
        padding: const EdgeInsets.only(top: 24),
        onCouponIssued: () => unawaited(openCouponWallet()),
      ),
      pendingBanner: _pendingLoad == null
          ? null
          : PendingPaymentRecoveryBanner(
              load: _pendingLoad!,
              onTap: _openPendingRecovery,
            ),
      purchasePageBuilder: (close) => VoucherPurchaseScreen(
        session: session,
        pointBalance: (me['point_balance'] as num?)?.round() ?? 0,
        onClose: close,
        onPurchaseCompleted: _refreshHome,
      ),
      // QR tab: show my QR to the counter scanner first; scanning the store
      // QR stays available as a fallback (scanner down / ledger employees).
      qrPageBuilder: (close) => me['account_type'] == 'ledger'
          ? LedgerPayChoiceScreen(
              session: session,
              personalBalance:
                  (me['personal_voucher_balance'] as num?)?.round() ?? 0,
              subsidizedBalance:
                  (me['subsidized_voucher_balance'] as num?)?.round(),
              subsidizedFuture: _subsidizedFuture,
              subsidizedKnown: _subsidy.known,
              companyMeal: CompanyMealStatus.fromMe(me),
              onUsed: () => unawaited(widget.onQuietRefresh()),
              onClose: close,
              onBuyVoucher: () async {
                await Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => VoucherPurchaseScreen(
                        session: session,
                        pointBalance:
                            (me['point_balance'] as num?)?.round() ?? 0,
                        onPurchaseCompleted: _refreshHome)));
                await onRefresh();
              },
            )
          // No vouchers: a notice with a purchase button in the QR's place.
          : VoucherQrGate(
              initialBalance: (me['voucher_balance'] as num?)?.round(),
              readBalance: () =>
                  ApiClient(session).getMemberQrBalance('voucher'),
              onClose: close,
              onBuy: () async {
                await Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => VoucherPurchaseScreen(
                        session: session,
                        pointBalance:
                            (me['point_balance'] as num?)?.round() ?? 0,
                        onPurchaseCompleted: _refreshHome)));
                await onRefresh();
              },
              qrBuilder: (_) => MemberQrScreen(
              loadCode: (quantity) =>
                  ApiClient(session).getMemberQr(quantity: quantity),
              readBalance: () =>
                  ApiClient(session).getMemberQrBalance('voucher'),
              onUsed: () => unawaited(widget.onQuietRefresh()),
              onClose: close,
              onScanStoreQr: (quantity) async {
                await Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => UnifiedQrScanScreen(
                          session: session,
                          isConsumer: isConsumer,
                          quantity: quantity,
                        )));
                await onRefresh();
              },
            )),
      onScanQr: () async {
        await Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => UnifiedQrScanScreen(
                  session: session,
                  isConsumer: isConsumer,
                )));
        await onRefresh();
      },
      onBuyVoucher: () async {
        await Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => VoucherPurchaseScreen(
                session: session,
                pointBalance: (me['point_balance'] as num?)?.round() ?? 0,
                onPurchaseCompleted: _refreshHome)));
        await _loadPendingPayment();
      },
      onCoupons: openCouponWallet,
      // Events reuse the authoritative voucher catalog but open with an
      // event-only view so the shortcut cannot be confused with general purchase.
      onEvents: () async {
        await Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => VoucherPurchaseScreen(
                session: session,
                pointBalance: (me['point_balance'] as num?)?.round() ?? 0,
                initialFilter: VoucherFilter.event,
                onPurchaseCompleted: _refreshHome)));
        await _loadPendingPayment();
      },
      onOpenSettings: () async {
        final changed = await Navigator.of(context).push<bool>(
            MaterialPageRoute(
                builder: (_) => AccountSettingsScreen(
                    session: session, me: me, onSignOut: onSignOut)));
        if (changed == true) await onRefresh();
      },
      onOpenInviteCode: () async {
        await Navigator.of(context).push<bool>(
          MaterialPageRoute(
            builder: (_) => InviteCodeEntryScreen(
              displayName: me['display_name'] as String? ?? '',
              phone: me['phone'] as String? ?? '',
              onSubmit: ({
                required inviteCode,
                required department,
                required employeeNo,
              }) =>
                  api.requestJoin(
                inviteCode: inviteCode,
                displayName: me['display_name'] as String? ?? '',
                phone: me['phone'] as String? ?? '',
                department: department,
                employeeNo: employeeNo,
              ),
            ),
          ),
        );
        // The profile may have changed to employee/pending. Refresh even when
        // the route was closed with Android back or an iOS swipe gesture.
        await onRefresh();
      },
      onAnnouncements: () async {
        await Navigator.of(context).push(MaterialPageRoute(
            builder: (_) =>
                CommunityScreen(session: session, initialReviews: false)));
      },
      onReviews: () async {
        await Navigator.of(context).push(MaterialPageRoute(
            builder: (_) =>
                CommunityScreen(session: session, initialReviews: true)));
      },
      onTerms: () => openLegalDocument(context, 'terms.html'),
      onPrivacy: () => openLegalDocument(context, 'privacy.html'),
      onSignOut: onSignOut,
    );
  }

  // Preserved while the redesign is validated; it contains pre-existing flows
  // that must not be deleted as part of a style-only migration.
  // ignore: unused_element
  Widget _buildLegacyHome(BuildContext context) {
    final isConsumer =
        me['account_type'] == 'voucher' || me['role'] == 'customer';
    final monthUsed = (me['month_used'] as num?) ?? 0;
    final voucherBalance = (me['voucher_balance'] as num?)?.round() ?? 0;
    final pointBalance = (me['point_balance'] as num?)?.round() ?? 0;
    final pointTransactions = mapList(me['point_transactions']);
    final recentTransactions = mapList(me['recent_transactions']);
    return AppScaffold(
      title: '',
      showBrand: false,
      onSignOut: onSignOut,
      actions: [
        IconButton(
            tooltip: '계정 설정',
            onPressed: () async {
              final changed = await Navigator.of(context).push<bool>(
                  MaterialPageRoute(
                      builder: (_) => AccountSettingsScreen(
                          session: session, me: me, onSignOut: onSignOut)));
              if (changed == true) await onRefresh();
            },
            icon: const Icon(Icons.settings_rounded)),
        IconButton(
            onPressed: onRefresh, icon: const Icon(Icons.refresh_rounded))
      ],
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        if (_pendingLoad != null) ...[
          PendingPaymentRecoveryBanner(
            load: _pendingLoad!,
            onTap: _openPendingRecovery,
          ),
          const SizedBox(height: 16),
        ],
        FutureBuilder<TodayMenu?>(
          future: DailyMenuClient().getTodayMenu(),
          builder: (context, snapshot) => _TodayMenuCard(
            todayMenu: snapshot.data,
            monthUsed: isConsumer ? null : monthUsed,
            loading: snapshot.connectionState != ConnectionState.done,
            error: snapshot.hasError
                ? friendlyLoadError(snapshot.error!)
                : null,
          ),
        ),
        const SizedBox(height: 16),
        if (isConsumer) ...[
          Container(
            padding: const EdgeInsets.all(20),
            decoration: brandCardDecoration(radius: 24),
            child: Row(children: [
              const Icon(Icons.confirmation_number_rounded,
                  color: kOrange, size: 38),
              const SizedBox(width: 14),
              const Expanded(
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                    Text('보유 식권',
                        style: TextStyle(
                            color: Color(0xFF5C7A66),
                            fontWeight: FontWeight.w800)),
                    Text('QR 한 번에 식권 1장이 사용돼요',
                        style: TextStyle(
                            fontSize: 12,
                            color: Color(0xFF5C7A66),
                            fontWeight: FontWeight.w700)),
                  ])),
              Text('$voucherBalance장',
                  style: const TextStyle(
                      color: kCocoa,
                      fontSize: 28,
                      fontWeight: FontWeight.w900)),
            ]),
          ),
          const SizedBox(height: 12),
        ],
        _QuickAction(
            icon: Icons.qr_code_scanner_rounded,
            label: '매장 QR 스캔',
            color: kOrange,
            onTap: () async {
              await Navigator.of(context).push(MaterialPageRoute(
                  builder: (_) => UnifiedQrScanScreen(
                        session: session,
                        isConsumer: isConsumer,
                      )));
              await onRefresh();
            }),
        if (isConsumer) ...[
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: () async {
              await Navigator.of(context).push(MaterialPageRoute(
                  builder: (_) => VoucherPurchaseScreen(
                        session: session,
                        onPurchaseCompleted: onRefresh,
                      )));
              await _loadPendingPayment();
            },
            icon: const Icon(Icons.add_card_rounded),
            label: const Text('식권 구매하기'),
          ),
        ] else ...[
          _EmployeeVoucherActions(
            session: session,
            pointBalance: pointBalance,
            pointTransactions: pointTransactions,
            onRefresh: onRefresh,
          ),
        ],
        const SizedBox(height: 24),
        const SectionHeader(title: '소식 & 리뷰', action: '밥대리의 새로운 이야기를 확인하세요'),
        const SizedBox(height: 10),
        Row(children: [
          Expanded(
              child: _CommunityShortcut(
            icon: Icons.campaign_rounded,
            eyebrow: 'NOTICE',
            title: '공지사항',
            description: '휴무·이벤트 소식',
            color: kCocoa,
            onTap: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) =>
                  CommunityScreen(session: session, initialReviews: false),
            )),
          )),
          const SizedBox(width: 12),
          Expanded(
              child: _CommunityShortcut(
            icon: Icons.star_rounded,
            eyebrow: 'REVIEW',
            title: '구매 인증 리뷰',
            description: '후기 보기·작성하기',
            color: const Color(0xFFB77A16),
            onTap: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) =>
                  CommunityScreen(session: session, initialReviews: true),
            )),
          )),
        ]),
        const SizedBox(height: 26),
        const SectionHeader(title: '최근 이용', action: ''),
        const SizedBox(height: 10),
        if (recentTransactions.isEmpty)
          const _EmptyHistoryCard()
        else
          ...recentTransactions.map((tx) {
            final isBonus = tx['is_bonus'] == true;
            final title = tx['title'] as String? ?? '식대 사용';
            return _HistoryTile(
              title: '$title${isBonus ? ' (보너스)' : ''}',
              meta: recentMeta(tx),
              price: isBonus
                  ? won(tx['amount'] as num?)
                  : '-${won(tx['amount'] as num?)}',
              emoji: '🍽️',
            );
          }),
      ]),
    );
  }
}

class _EmployeeVoucherActions extends StatefulWidget {
  const _EmployeeVoucherActions({
    required this.session,
    required this.pointBalance,
    required this.pointTransactions,
    required this.onRefresh,
  });

  final User session;
  final int pointBalance;
  final List<Map<String, dynamic>> pointTransactions;
  final Future<void> Function() onRefresh;

  @override
  State<_EmployeeVoucherActions> createState() =>
      _EmployeeVoucherActionsState();
}

class _EmployeeVoucherActionsState extends State<_EmployeeVoucherActions> {
  late final Future<VoucherCatalog> _catalog =
      ApiClient(widget.session).getVoucherProducts();

  @override
  Widget build(BuildContext context) => FutureBuilder<VoucherCatalog>(
        future: _catalog,
        builder: (context, snapshot) {
          if (snapshot.data?.purchaseMode != VoucherPurchaseMode.subsidized) {
            return const SizedBox.shrink();
          }
          return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  margin: const EdgeInsets.only(bottom: 12),
                  padding: const EdgeInsets.all(18),
                  decoration: brandCardDecoration(radius: 22),
                  child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text('포인트',
                            style: TextStyle(
                                color: Color(0xFF5C7A66),
                                fontWeight: FontWeight.w800)),
                        Text('${won(widget.pointBalance)} P',
                            style: const TextStyle(
                                color: kCocoa,
                                fontSize: 27,
                                fontWeight: FontWeight.w900)),
                        if (widget.pointTransactions.isNotEmpty)
                          Text(
                              '최근 ${widget.pointTransactions.first['reason'] ?? '포인트 변경'} · ${widget.pointTransactions.first['amount']}P',
                              style: const TextStyle(
                                  fontSize: 12, color: Color(0xFF5C7A66))),
                      ]),
                ),
                OutlinedButton.icon(
                  onPressed: () async {
                    await Navigator.of(context).push(MaterialPageRoute(
                        builder: (_) => VoucherPurchaseScreen(
                              session: widget.session,
                              initialCatalog: snapshot.data,
                              onPurchaseCompleted: widget.onRefresh,
                            )));
                  },
                  icon: const Icon(Icons.add_card_rounded),
                  label: const Text('지원 식권 상품 보기'),
                ),
              ]);
        },
      );
}

class _CommunityShortcut extends StatelessWidget {
  const _CommunityShortcut({
    required this.icon,
    required this.eyebrow,
    required this.title,
    required this.description,
    required this.color,
    required this.onTap,
  });
  final IconData icon;
  final String eyebrow;
  final String title;
  final String description;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(24),
          child: Ink(
            height: 166,
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [color, Color.lerp(color, kInk, .24)!],
              ),
              borderRadius: BorderRadius.circular(24),
              boxShadow: [
                BoxShadow(
                  color: color.withValues(alpha: .20),
                  blurRadius: 22,
                  offset: const Offset(0, 12),
                ),
              ],
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 9, vertical: 5),
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: .16),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(eyebrow,
                            style: const TextStyle(
                                color: Colors.white70,
                                fontSize: 10,
                                letterSpacing: 1.1,
                                fontWeight: FontWeight.w900)),
                      ),
                      Icon(icon, color: Colors.white, size: 27),
                    ]),
                const Spacer(),
                Text(title,
                    style: const TextStyle(
                        color: Colors.white,
                        fontSize: 18,
                        fontWeight: FontWeight.w900)),
                const SizedBox(height: 5),
                Text(description,
                    style: const TextStyle(
                        color: Colors.white70,
                        fontSize: 12,
                        fontWeight: FontWeight.w700)),
              ],
            ),
          ),
        ),
      );
}

class AppScaffold extends StatelessWidget {
  const AppScaffold(
      {super.key,
      required this.title,
      required this.child,
      this.subtitle,
      this.onSignOut,
      this.showBrand = true,
      this.actions = const []});
  final String title;
  final String? subtitle;
  final Widget child;
  final Future<void> Function()? onSignOut;
  final bool showBrand;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    return BrandBackground(
      child: Scaffold(
        backgroundColor: Colors.transparent,
        appBar: AppBar(actions: [
          ...actions,
          if (onSignOut != null)
            IconButton(
                onPressed: onSignOut, icon: const Icon(Icons.logout_rounded))
        ]),
        body: SafeArea(
          top: false,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 28),
            child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (showBrand) const BrandTitle(height: 30),
                  if (title.isNotEmpty) ...[
                    const SizedBox(height: 18),
                    Text(title,
                        style: const TextStyle(
                            fontSize: 31,
                            height: 1.08,
                            fontWeight: FontWeight.w900,
                            color: kInk)),
                  ],
                  if (subtitle != null) ...[
                    SizedBox(height: title.isNotEmpty ? 8 : 18),
                    Text(subtitle!,
                        style: const TextStyle(
                            fontSize: 15,
                            color: Color(0xFF5C7A66),
                            fontWeight: FontWeight.w700)),
                  ],
                  if (showBrand || title.isNotEmpty || subtitle != null)
                    const SizedBox(height: 22),
                  child,
                ]),
          ),
        ),
      ),
    );
  }
}

class ErrorScreen extends StatelessWidget {
  const ErrorScreen(
      {super.key, required this.message, this.onRetry, this.onSignOut});
  final String message;
  final Future<void> Function()? onRetry;
  final Future<void> Function()? onSignOut;

  /// Session problems (expired / account switched) cannot be fixed by retrying,
  /// so the primary action becomes "다시 로그인" (signs out to the phone login).
  bool get _isSessionProblem =>
      message.contains('로그인이 필요') || message.contains('계정이 변경');
  bool get _isNetwork => message == networkErrorMessage;

  @override
  Widget build(BuildContext context) {
    // E1: current dark design. Same title/subtitle; the message is a card,
    // actions are pinned to the bottom (no more olive light theme).
    final detail = _isSessionProblem
        ? '로그인 정보가 만료됐어요. 다시 로그인해 주세요.'
        : _isNetwork
            ? '와이파이나 모바일 데이터를 확인한 뒤 다시 시도해 주세요.'
            : '잠시 후 다시 시도해 주세요. 계속되면 고객센터에 문의해 주세요.';
    final primaryIsLogin = _isSessionProblem && onSignOut != null;
    final buttons = <Widget>[
      if (primaryIsLogin)
        _ErrorButton(
            key: const ValueKey('error-relogin'),
            label: '다시 로그인',
            primary: true,
            onPressed: onSignOut!),
      if (onRetry != null)
        _ErrorButton(
            key: const ValueKey('error-retry'),
            label: '다시 시도',
            primary: !primaryIsLogin,
            onPressed: onRetry!),
    ];
    return DefaultTextStyle.merge(
      style: const TextStyle(fontFamily: 'Pretendard'),
      child: Scaffold(
      key: const ValueKey('error-screen'),
      backgroundColor: AppColors.bg,
      appBar: AppBar(
        backgroundColor: AppColors.bg,
        surfaceTintColor: AppColors.bg,
        foregroundColor: AppColors.fg,
        automaticallyImplyLeading: false,
        titleSpacing: 20,
        title: Image.asset('assets/brand/bapdaeri_lockup_light.png',
            height: 28,
            errorBuilder: (_, __, ___) => Text('밥대리',
                style: TextStyle(
                    color: AppColors.fg, fontWeight: FontWeight.w900))),
        actions: [
          if (onSignOut != null)
            Padding(
              padding: const EdgeInsets.only(right: 14),
              child: IconButton(
                tooltip: '로그아웃',
                style: IconButton.styleFrom(
                    backgroundColor: AppColors.card,
                    foregroundColor: AppColors.fg2,
                    shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12))),
                onPressed: onSignOut,
                icon: const Icon(Icons.logout_rounded, size: 20),
              ),
            ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(22, 8, 22, 24),
          children: [
            AppErrorPanel(message: message, detail: detail),
          ],
        ),
      ),
      bottomNavigationBar: buttons.isEmpty
          ? null
          : Container(
              color: AppColors.bg,
              child: SafeArea(
                minimum: const EdgeInsets.fromLTRB(22, 8, 22, 16),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  for (var i = 0; i < buttons.length; i++) ...[
                    if (i > 0) const SizedBox(height: 8),
                    buttons[i],
                  ],
                ]),
              ),
            ),
    ));
  }
}

/// Payment error card headline: the first sentence of the message
/// (e.g. '결제 앱을 열 수 없어요.'). An empty WebView reason
/// ('결제화면을 불러오지 못했어요: ') becomes a readable headline.
String paymentErrorTitle(String error) {
  final text = friendlyLoadError(error).trim();
  if (text.startsWith('결제화면을 불러오지 못했어요')) return '결제화면을 불러오지 못했어요';
  final dot = text.indexOf('. ');
  return dot > 0 ? text.substring(0, dot) : text.replaceAll(RegExp(r'\.$'), '');
}

/// Remaining guidance under the headline.
String paymentErrorDetail(String error) {
  final text = friendlyLoadError(error).trim();
  if (text.startsWith('결제화면을 불러오지 못했어요')) {
    return '인터넷 연결을 확인한 뒤 다시 결제해 주세요.';
  }
  if (text.startsWith('결제 앱을 열 수 없어요')) {
    return '해당 앱이 설치되어 있는지 확인하거나 다른 결제수단을 선택해 주세요.';
  }
  final dot = text.indexOf('. ');
  return dot > 0 ? text.substring(dot + 2) : '잠시 후 다시 시도해 주세요.';
}

/// E1 error body (title, subtitle, message card). Shared by the full-screen
/// [ErrorScreen] and in-tab load errors so both look the same.
class AppErrorPanel extends StatelessWidget {
  const AppErrorPanel({
    super.key,
    required this.message,
    required this.detail,
    this.title = '잠깐, 문제가 생겼어요',
    this.subtitle = '네트워크와 계정 상태를 확인해 주세요.',
  });
  final String message;
  final String detail;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(title,
              style: TextStyle(
                  fontFamily: 'Pretendard',
                  color: AppColors.fg,
                  fontSize: 28,
                  height: 1.2,
                  fontWeight: FontWeight.w900)),
          const SizedBox(height: 8),
          Text(subtitle,
              style: TextStyle(
                  fontFamily: 'Pretendard',
                  color: AppColors.fg2,
                  fontSize: 15,
                  height: 1.5)),
          const SizedBox(height: 26),
          Container(
            key: const ValueKey('error-message-card'),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppColors.card,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: AppColors.line),
            ),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Container(
                width: 34,
                height: 34,
                decoration: BoxDecoration(
                    color: AppColors.danger.withValues(alpha: 0.14),
                    shape: BoxShape.circle),
                alignment: Alignment.center,
                child: Text('!',
                    style: TextStyle(
                        color: AppColors.danger,
                        fontSize: 17,
                        fontWeight: FontWeight.w900)),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(message,
                          style: TextStyle(
                              fontFamily: 'Pretendard',
                              color: AppColors.fg,
                              fontSize: 15,
                              height: 1.4,
                              fontWeight: FontWeight.w800)),
                      const SizedBox(height: 3),
                      Text(detail,
                          style: TextStyle(
                              fontFamily: 'Pretendard',
                              color: AppColors.fg2,
                              fontSize: 13,
                              height: 1.45)),
                    ]),
              ),
            ]),
          ),
        ],
      );
}

/// In-tab load error with the same look as [ErrorScreen] (E1) and a blue
/// 다시 시도 button pinned to the bottom.
class AppErrorView extends StatelessWidget {
  const AppErrorView({super.key, required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final message = friendlyLoadError(error);
    final detail = message == networkErrorMessage
        ? '와이파이나 모바일 데이터를 확인한 뒤 다시 시도해 주세요.'
        : '잠시 후 다시 시도해 주세요. 계속되면 고객센터에 문의해 주세요.';
    return Column(key: const ValueKey('app-error-view'), children: [
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(22, 8, 22, 24),
          children: [AppErrorPanel(message: message, detail: detail)],
        ),
      ),
      SafeArea(
        top: false,
        minimum: const EdgeInsets.fromLTRB(22, 8, 22, 16),
        child: _ErrorButton(
          key: const ValueKey('error-retry'),
          label: '다시 시도',
          primary: true,
          onPressed: () async => onRetry(),
        ),
      ),
    ]);
  }
}

class _ErrorButton extends StatelessWidget {
  const _ErrorButton(
      {super.key,
      required this.label,
      required this.primary,
      required this.onPressed});
  final String label;
  final bool primary;
  final Future<void> Function() onPressed;

  @override
  Widget build(BuildContext context) => SizedBox(
        width: double.infinity,
        height: primary ? 54 : 50,
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: primary ? AppColors.blue : AppColors.cardHi,
            foregroundColor: primary ? AppColors.pick(Colors.white, AppColors.onPrimary) : AppColors.pick(const Color(0xFFC9D0DE), AppColors.fg),
            side: primary ? null : BorderSide(color: AppColors.line),
            shape:
                RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            textStyle: TextStyle(
                fontFamily: 'Pretendard',
                fontSize: primary ? 16 : 15,
                fontWeight: FontWeight.w800),
          ),
          onPressed: () => unawaited(onPressed()),
          child: Text(label),
        ),
      );
}

class _TodayMenuCard extends StatelessWidget {
  const _TodayMenuCard(
      {required this.todayMenu,
      required this.monthUsed,
      this.loading = false,
      this.error});
  final TodayMenu? todayMenu;
  final num? monthUsed;
  final bool loading;
  final String? error;

  @override
  Widget build(BuildContext context) {
    final hasMenu = todayMenu != null &&
        (todayMenu!.menuText.trim().isNotEmpty ||
            todayMenu!.imageUrls.isNotEmpty);
    final title = loading
        ? '오늘 뷔페 메뉴 불러오는 중'
        : hasMenu
            ? todayMenu!.title
            : '오늘 등록된 뷔페 메뉴가 없어요';
    final body = error != null
        ? '메뉴 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.'
        : loading
            ? '식당관리자가 입력한 오늘 메뉴를 확인하고 있어요.'
            : hasMenu
                ? todayMenu!.menuText
                : '식당관리자가 오늘 메뉴를 등록하면 여기에 표시돼요.';
    // B1: same dark card as the rest of home + blue TODAY BUFFET tag
    // (replaces the olive/lime card).
    return Container(
      key: const ValueKey('today-buffet-card'),
      padding: const EdgeInsets.fromLTRB(18, 16, 18, 18),
      decoration: BoxDecoration(
        color: AppColors.card,
        borderRadius: BorderRadius.circular(22),
        border: Border.all(color: AppColors.line),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                  color: AppColors.blue.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(999)),
              child: Text('TODAY BUFFET',
                  style: TextStyle(
                      color: AppColors.blueSoft,
                      fontWeight: FontWeight.w900,
                      letterSpacing: 0.8,
                      fontSize: 11))),
          const Spacer(),
          if (monthUsed != null)
            Container(
              padding:
                  const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                  color: AppColors.cardHi,
                  borderRadius: BorderRadius.circular(999)),
              child: Text('이번달 ${won(monthUsed)}',
                  style: TextStyle(
                      color: AppColors.fg2,
                      fontSize: 12,
                      fontWeight: FontWeight.w800)),
            ),
        ]),
        const SizedBox(height: 12),
        if (hasMenu && todayMenu!.imageUrls.isNotEmpty) ...[
          MenuPhotoCarousel(
              urls: todayMenu!.imageUrls,
              title: todayMenu!.title),
          const SizedBox(height: 12),
        ],
        Text(title,
            style: TextStyle(
                color: AppColors.fg,
                fontSize: 19,
                height: 1.3,
                fontWeight: FontWeight.w900)),
        if (body.isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(body,
              style: TextStyle(
                  color: hasMenu ? AppColors.pick(const Color(0xFFC9D0DE), AppColors.fg) : AppColors.fg2,
                  fontSize: 14,
                  height: 1.5,
                  fontWeight: FontWeight.w700)),
        ],
      ]),
    );
  }
}

/// Did the account's role or company change between two `/me` answers?
bool membershipChanged(Map<String, dynamic> before, Map<String, dynamic> after) =>
    before['role'] != after['role'] || before['company_id'] != after['company_id'];

/// The home card for one menu, for tests and screen renders (the card itself is private).
@visibleForTesting
Widget todayMenuCardForTest(TodayMenu menu) =>
    _TodayMenuCard(todayMenu: menu, monthUsed: null);

/// Who pays a ledger employee's meal.
enum PaySource { company, personal }

/// After the company refused a ledger meal (limit, time window, ...): offer
/// the employee's own voucher when they hold one and did not already choose it.
/// A missing voucher is handled by the purchase prompt instead.
bool shouldOfferPersonalVoucher(ApiException error, PaySource? source,
        {int quantity = 1}) =>
    source != PaySource.personal &&
    !error.isNoVoucher &&
    error.personalVoucherBalance >= quantity;

/// The 회사 장부 / 내 식권 switch at the top of a ledger employee's QR tab.
///
/// [companyBlockedReason] set: the company allowance cannot pay right now
/// (limit used up, outside meal hours, weekend, ...). The 회사 장부 option is
/// greyed out, cannot be chosen, and the reason is shown under the switch.
class PaySourceToggle extends StatelessWidget {
  const PaySourceToggle({
    super.key,
    required this.value,
    required this.personalBalance,
    required this.onChanged,
    this.companyBlockedReason,
  });

  final PaySource value;
  final int personalBalance;
  final ValueChanged<PaySource> onChanged;
  final String? companyBlockedReason;

  @override
  Widget build(BuildContext context) {
    final reason = companyBlockedReason;
    final blocked = reason != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          padding: const EdgeInsets.all(4),
          decoration: BoxDecoration(
            color: AppColors.card,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: AppColors.line),
          ),
          child: Row(children: [
            // Still selectable while blocked: that tab says why and what to do.
            _option(PaySource.company, '회사 장부',
                blocked ? '지금 사용 불가' : '회사가 결제해요'),
            _option(PaySource.personal, '내 식권', '보유 $personalBalance장'),
          ]),
        ),
        // On the company tab the reason is the screen itself.
        if (reason != null && value == PaySource.personal)
          Padding(
            key: const ValueKey('pay-source-company-blocked'),
            padding: const EdgeInsets.fromLTRB(6, 8, 6, 0),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.schedule_rounded,
                    color: AppColors.gold, size: 16),
                const SizedBox(width: 6),
                Expanded(
                  child: Text('지금은 회사 식대를 쓸 수 없어요 · $reason',
                      style: TextStyle(
                          color: AppColors.fg2, fontSize: 12.5, height: 1.4)),
                ),
              ],
            ),
          ),
      ],
    );
  }

  Widget _option(PaySource source, String label, String caption,
      {bool enabled = true}) {
    final selected = enabled && value == source;
    final dim = AppColors.fg2.withValues(alpha: 0.45);
    return Expanded(
      child: Semantics(
        button: true,
        enabled: enabled,
        selected: selected,
        child: Material(
          color: selected ? AppColors.blue : Colors.transparent,
          borderRadius: BorderRadius.circular(12),
          child: InkWell(
            key: ValueKey('pay-source-${source.name}'),
            borderRadius: BorderRadius.circular(12),
            onTap: selected || !enabled ? null : () => onChanged(source),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 9),
              child: Column(children: [
                Text(label,
                    style: TextStyle(
                        color: !enabled
                            ? dim
                            : selected
                                ? AppColors.pick(Colors.white, AppColors.onPrimary)
                                : AppColors.fg,
                        fontSize: 14.5,
                        fontWeight: FontWeight.w700)),
                const SizedBox(height: 2),
                Text(caption,
                    style: TextStyle(
                        color: !enabled
                            ? dim
                            : selected
                                ? AppColors.pick(Colors.white, AppColors.onPrimary).withValues(alpha: 0.82)
                                : AppColors.fg2,
                        fontSize: 11.5)),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// QR tab of a ledger employee: pay with the company ledger (scan the store
/// QR) or with a voucher bought with their own money (show my QR at the
/// counter, or scan the store QR).
class LedgerPayChoiceScreen extends StatefulWidget {
  const LedgerPayChoiceScreen({
    super.key,
    required this.session,
    required this.personalBalance,
    required this.subsidizedFuture,
    this.subsidizedKnown,
    required this.onBuyVoucher,
    this.onClose,
    this.companyMeal,
    this.now = DateTime.now,
    this.loadCompanyCode,
    this.readCompanyUsage,
    this.subsidizedBalance,
    this.loadMe,
    this.onUsed,
  });

  final User session;
  final int personalBalance;

  /// Vouchers bought with the company's subsidy, as far as the caller knows.
  final int? subsidizedBalance;

  /// A fresh `/me`, read when the tab opens and after a purchase (default: the
  /// API). The home screen's copy may be minutes old.
  final Future<Map<String, dynamic>> Function()? loadMe;

  /// Test seams for the company QR (default: the API).
  final Future<Map<String, dynamic>> Function(int quantity)? loadCompanyCode;
  final Future<int?> Function()? readCompanyUsage;

  /// `/me.company_meal`. When it says the company allowance cannot pay now,
  /// the 회사 장부 tab shows why instead of a QR; 내 식권 is used only when the
  /// holder chooses it.
  final CompanyMealStatus? companyMeal;
  final DateTime Function() now;

  /// Employees whose company subsidizes vouchers keep the single flow.
  final Future<bool> subsidizedFuture;

  /// The answer when it is already known. Without it the tab first opened as a ledger QR and
  /// issued a second code.
  final bool? subsidizedKnown;
  final Future<void> Function() onBuyVoucher;
  final VoidCallback? onClose;

  /// A QR of this screen was used at the counter.
  final VoidCallback? onUsed;

  @override
  State<LedgerPayChoiceScreen> createState() => _LedgerPayChoiceScreenState();
}

class _LedgerPayChoiceScreenState extends State<LedgerPayChoiceScreen> {
  bool _used = false;

  void _onUsed() {
    _used = true;
    widget.onUsed?.call();
  }

  late CompanyMealStatus? _meal = widget.companyMeal;
  // Judged synchronously from the /me already on screen: no flash of a QR the
  // counter would refuse.
  late String? _blocked = companyMealBlockReason(_meal, widget.now());
  // Never switched for the holder: paying with their own voucher is a choice.
  PaySource _source = PaySource.company;
  late bool _subsidized = widget.subsidizedKnown ?? false;
  late int _balance = widget.personalBalance;
  late int? _subsidizedBalance = widget.subsidizedBalance;
  Timer? _clock;

  /// Meal hours are judged on the device clock: re-judge while the tab is open.
  void _rejudge() {
    final blocked = companyMealBlockReason(_meal, widget.now());
    if (blocked == _blocked) return;
    setState(() => _blocked = blocked);
  }

  /// A limit may have been reached since the home screen loaded.
  Future<void> _refreshMe() async {
    try {
      final me =
          await (widget.loadMe ?? ApiClient(widget.session).getMe).call();
      if (!mounted) return;
      setState(() {
        _meal = CompanyMealStatus.fromMe(me) ?? _meal;
        _blocked = companyMealBlockReason(_meal, widget.now());
        _balance =
            (me['personal_voucher_balance'] as num?)?.round() ?? _balance;
        _subsidizedBalance =
            (me['subsidized_voucher_balance'] as num?)?.round() ??
                _subsidizedBalance;
      });
    } catch (_) {
      // Offline or refused: keep what the home screen knew.
    }
  }

  Future<void> _buy() async {
    await widget.onBuyVoucher();
    await _refreshMe();
  }

  @override
  void dispose() {
    _clock?.cancel();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    _clock = Timer.periodic(const Duration(seconds: 20), (_) {
      if (mounted) _rejudge();
    });
    _followSubsidy();
    unawaited(_refreshMe());
  }

  void _followSubsidy() {
    final asked = widget.subsidizedFuture;
    asked.then((value) {
      // Not under the "사용 완료" card, and not an answer that was replaced meanwhile.
      if (!mounted || _used || asked != widget.subsidizedFuture) return;
      if (value != _subsidized) setState(() => _subsidized = value);
    }).catchError((_) {});
  }

  @override
  void didUpdateWidget(LedgerPayChoiceScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    // The home screen now knows about the meal just paid here. Adopting that (0 vouchers, limit
    // reached) would put a notice over the "사용 완료" card the diner is showing.
    if (_used) return;
    if (oldWidget.subsidizedFuture != widget.subsidizedFuture) _followSubsidy();
    if (oldWidget.personalBalance != widget.personalBalance) {
      _balance = widget.personalBalance;
    }
    if (oldWidget.subsidizedBalance != widget.subsidizedBalance) {
      _subsidizedBalance = widget.subsidizedBalance;
    }
    // Only when the home screen learned something new: its unchanged (older)
    // copy must not undo what this screen read itself.
    if (oldWidget.companyMeal?.signature != widget.companyMeal?.signature) {
      _meal = widget.companyMeal;
      _rejudge();
    }
  }

  Future<int?> _readBalance() async {
    final value =
        await ApiClient(widget.session).getMemberQrBalance('personal');
    if (value != null && mounted && value != _balance) {
      setState(() => _balance = value);
    }
    return value;
  }

  /// A number that goes DOWN when the company pays a meal (this month's company
  /// spending, negated): [MemberQrScreen] watches it to show "used".
  Future<int?> _readCompanyUsage() =>
      ApiClient(widget.session).getMemberQrBalance('ledger');

  /// Subsidized vouchers held (goes down when one is used).
  Future<int?> _readSubsidizedBalance() =>
      ApiClient(widget.session).getMemberQrBalance('subsidized');

  /// QR first; the camera (scan the store QR) is only the fallback button.
  Widget _companyQr({Widget? header, required bool subsidized}) =>
      MemberQrScreen(
        key: ValueKey(
            subsidized ? 'subsidized-company-qr' : 'ledger-company-qr'),
        header: header,
        title: subsidized ? '내 식권 QR' : '회사 장부 QR',
        guide: (quantity) => subsidized
            ? '카운터 스캐너에 화면을 대 주세요. 한 번에 식권 $quantity장이 사용돼요.'
            : quantity == 1
                ? '카운터 스캐너에 화면을 대 주세요. 회사 장부로 한 끼가 결제돼요.'
                : '카운터 스캐너에 화면을 대 주세요. 회사 장부로 $quantity끼가 결제돼요.',
        usedTitle: (quantity) => subsidized
            ? '식권 $quantity장 사용 완료'
            : quantity == 1
                ? '회사 장부로 결제 완료'
                : '회사 장부로 $quantity끼 결제 완료',
        // Subsidized vouchers: the count that is left (a negative number is the
        // usage fallback, not a count). Company ledger: nothing to count.
        usedCaption: (remaining) =>
            subsidized && remaining >= 0 ? '남은 식권 $remaining장' : null,
        showRestaurantBalances: false,
        // Company ledger: as many meals as the company's daily count still
        // allows. Subsidized: as many vouchers as are held.
        maxQuantity: subsidized
            ? null
            : (_meal?.remainingTodayCount ?? maxQrQuantity),
        unit: subsidized ? '장' : '끼',
        loadCode: widget.loadCompanyCode ??
            (quantity) =>
                ApiClient(widget.session).getMemberQr(quantity: quantity),
        readBalance: widget.readCompanyUsage ??
            (subsidized ? _readSubsidizedBalance : _readCompanyUsage),
        onUsed: _onUsed,
        onClose: widget.onClose,
        onScanStoreQr: (quantity) async {
          await Navigator.of(context).push(MaterialPageRoute(
              builder: (_) => UnifiedQrScanScreen(
                  session: widget.session,
                  isConsumer: false,
                  quantity: quantity)));
        },
      );

  @override
  Widget build(BuildContext context) {
    if (_subsidized && _balance <= 0) {
      // No vouchers: a QR would only be refused at the counter.
      if (_subsidizedBalance == 0) {
        return QrNoticeScreen(
          key: const ValueKey('no-voucher-notice'),
          heading: '식권이 없어요',
          body: '식권을 구매하면 이 자리에 QR이 나와요.',
          actionLabel: '식권 구매하기',
          actionKey: const ValueKey('no-voucher-buy'),
          onAction: () => unawaited(_buy()),
          onClose: widget.onClose,
          showHome: true,
        );
      }
      return _companyQr(subsidized: true);
    }
    final toggle = PaySourceToggle(
      value: _source,
      personalBalance: _balance,
      companyBlockedReason: _blocked,
      onChanged: (source) => setState(() => _source = source),
    );
    if (_source == PaySource.company) {
      final blocked = _blocked;
      if (blocked == null) return _companyQr(header: toggle, subsidized: false);
      final hours = blocked.startsWith('사용 시간');
      final held = _balance > 0;
      return QrNoticeScreen(
        key: const ValueKey('company-blocked-notice'),
        header: toggle,
        overline: 'COMPANY',
        title: '회사 장부 QR',
        icon: hours ? Icons.schedule_rounded : Icons.priority_high_rounded,
        waiting: true,
        heading: '지금은 회사 식대를 쓸 수 없어요',
        reason: blocked,
        body: !held
            ? '내 식권을 사 두면 지금 바로 결제할 수 있어요.'
            : hours
                ? '사용 시간이 되면 이 자리에 QR이 나와요.'
                : '내 식권으로는 지금 바로 결제할 수 있어요.',
        actionLabel: held ? '내 식권으로 결제하기' : '식권 구매하기',
        actionCaption: held ? '$_balance장 보유' : null,
        actionKey: ValueKey(
            held ? 'pay-with-personal-voucher' : 'buy-personal-voucher'),
        onAction: held
            ? () => setState(() => _source = PaySource.personal)
            : () => unawaited(_buy()),
        hint: '내 식권은 회사 장부에 기록되지 않아요.',
        onClose: widget.onClose,
      );
    }
    if (_balance <= 0) {
      return QrNoticeScreen(
        key: const ValueKey('no-personal-voucher-notice'),
        header: toggle,
        heading: '내 식권이 없어요',
        body: '식권을 사 두면 회사 한도를 넘긴 날에도 결제할 수 있어요.',
        actionLabel: '식권 구매하기',
        actionKey: const ValueKey('buy-personal-voucher'),
        onAction: () => unawaited(_buy()),
        onClose: widget.onClose,
      );
    }
    return MemberQrScreen(
      key: const ValueKey('ledger-personal-qr'),
      header: toggle,
      loadCode: (quantity) => ApiClient(widget.session)
          .getMemberQr(personal: true, quantity: quantity),
      readBalance: _readBalance,
      onUsed: _onUsed,
      onClose: widget.onClose,
      onScanStoreQr: (quantity) async {
        await Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => UnifiedQrScanScreen(
                  session: widget.session,
                  isConsumer: true,
                  paySource: PaySource.personal,
                  quantity: quantity,
                )));
        try {
          await _readBalance();
        } catch (_) {}
      },
    );
  }
}

class UnifiedQrScanScreen extends StatefulWidget {
  const UnifiedQrScanScreen({
    super.key,
    required this.session,
    required this.isConsumer,
    this.onClose,
    this.header,
    this.paySource,
    this.quantity = 1,
  });
  final User session;
  final bool isConsumer;
  final VoidCallback? onClose;

  /// How many meals the scan pays for (chosen on the QR screen).
  final int quantity;

  /// Shown above the scanner (ledger employees: the pay-source switch).
  final Widget? header;

  /// Set to pay with a personal voucher instead of the company ledger.
  final PaySource? paySource;

  @override
  State<UnifiedQrScanScreen> createState() => _UnifiedQrScanScreenState();
}

class _UnifiedQrScanScreenState extends State<UnifiedQrScanScreen> {
  final GlobalKey _qrKey = GlobalKey(debugLabel: 'UNIFIED_GREENEAT_QR');
  QRViewController? _controller;
  StreamSubscription<Barcode>? _subscription;
  bool _handled = false;
  String? _error;

  @override
  void dispose() {
    _subscription?.cancel();
    super.dispose();
  }

  void _created(QRViewController controller) {
    _controller = controller;
    _subscription = controller.scannedDataStream
        .listen((barcode) => _scan(barcode.code), onError: (Object error) {
      if (mounted) setState(() => _error = '카메라를 시작하지 못했어요: $error');
    });
  }

  Future<void> _scan(String? raw) async {
    final qrData = raw?.trim() ?? '';
    if (_handled || qrData.isEmpty) return;
    _handled = true;
    await _controller?.pauseCamera();
    if (!mounted) return;
    final paid = await Navigator.of(context).push<bool>(MaterialPageRoute(
        builder: (_) => UnifiedPaymentResultScreen(
              session: widget.session,
              isConsumer: widget.isConsumer,
              qrData: qrData,
              paySource: widget.paySource,
              quantity: widget.quantity,
            )));
    if (!mounted) return;
    if (paid == true) {
      if (widget.onClose != null) {
        widget.onClose!();
      } else {
        Navigator.of(context).pop(true);
      }
    } else {
      _handled = false;
      await _controller?.resumeCamera();
    }
  }

  @override
  Widget build(BuildContext context) => Theme(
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
          appBarTheme: AppBarTheme(
            backgroundColor: AppColors.bg,
            foregroundColor: AppColors.fg,
            surfaceTintColor: AppColors.bg,
          ),
          outlinedButtonTheme: OutlinedButtonThemeData(
            style: OutlinedButton.styleFrom(
              foregroundColor: AppColors.blueSoft,
              side: BorderSide(color: AppColors.line),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(AppRadii.button),
              ),
            ),
          ),
        ),
        child: Scaffold(
          backgroundColor: AppColors.bg,
          appBar: AppBar(
            leading: widget.onClose == null
                ? null
                : IconButton(
                    tooltip: '홈으로',
                    onPressed: widget.onClose,
                    icon: const Icon(Icons.arrow_back_rounded),
                  ),
            title: const Text('QR 사용하기'),
          ),
          body: UnifiedQrScanContent(
            isConsumer: widget.isConsumer,
            quantity: widget.quantity,
            header: widget.header,
            error: _error,
            onRetry: () {
              setState(() => _error = null);
              _controller?.resumeCamera();
            },
            scanner: QRView(
              key: _qrKey,
              onQRViewCreated: _created,
              onPermissionSet: (_, granted) {
                if (!granted && mounted) {
                  setState(() => _error = '앱 설정에서 카메라 권한을 허용해 주세요.');
                }
              },
              formatsAllowed: const [BarcodeFormat.qrcode],
              overlay: QrScannerOverlayShape(
                borderColor: AppColors.blue,
                borderRadius: AppRadii.button,
                borderLength: 28,
                borderWidth: 7,
                cutOutSize: 220,
              ),
            ),
          ),
        ),
      );
}

class UnifiedQrScanContent extends StatelessWidget {
  const UnifiedQrScanContent({
    super.key,
    required this.isConsumer,
    required this.scanner,
    required this.onRetry,
    this.error,
    this.header,
    this.quantity = 1,
  });

  final Widget? header;
  final bool isConsumer;
  final int quantity;
  final Widget scanner;
  final String? error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => ListView(
        padding: const EdgeInsets.fromLTRB(18, 8, 18, 112),
        children: [
          if (header != null) ...[header!, const SizedBox(height: 16)],
          Text('SCAN & PAY', style: AppTextStyles.overline),
          const SizedBox(height: 8),
          Text('매장 QR을 스캔해요', style: AppTextStyles.screenTitle),
          const SizedBox(height: 6),
          Text(
            isConsumer
                ? '보유 식권 $quantity장이 사용됩니다.'
                : quantity > 1
                    ? '회사 장부의 계약 단가로 $quantity끼가 결제됩니다.'
                    : '회사 장부의 계약 단가로 결제됩니다.',
            key: const ValueKey('scan-quantity-note'),
            style: AppTextStyles.caption,
          ),
          const SizedBox(height: 18),
          DarkCard(
            padding: const EdgeInsets.all(10),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(AppRadii.button),
              child: SizedBox(height: 260, child: scanner),
            ),
          ),
          const SizedBox(height: 14),
          DarkCard(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            child: Row(
              children: [
                Icon(Icons.center_focus_strong_rounded,
                    color: AppColors.blueSoft, size: 22),
                const SizedBox(width: 12),
                Expanded(
                  child: Text(
                    '매장에 표시된 QR을 카메라 사각형 안에 맞춰 주세요.',
                    style: AppTextStyles.body,
                  ),
                ),
              ],
            ),
          ),
          if (error != null) ...[
            const SizedBox(height: 14),
            DarkCard(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(Icons.error_outline_rounded,
                          color: AppColors.danger, size: 22),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(error!, style: AppTextStyles.body),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  OutlinedButton.icon(
                    onPressed: onRetry,
                    icon: const Icon(Icons.refresh_rounded),
                    label: const Text('카메라 다시 켜기'),
                  ),
                ],
              ),
            ),
          ],
        ],
      );
}

class UnifiedPaymentResultScreen extends StatefulWidget {
  const UnifiedPaymentResultScreen(
      {super.key,
      required this.session,
      required this.isConsumer,
      required this.qrData,
      this.paySource,
      this.quantity = 1});
  final User session;
  final bool isConsumer;
  final String qrData;
  final PaySource? paySource;
  final int quantity;

  @override
  State<UnifiedPaymentResultScreen> createState() =>
      _UnifiedPaymentResultScreenState();
}

class _UnifiedPaymentResultScreenState
    extends State<UnifiedPaymentResultScreen> {
  Map<String, dynamic>? _result;
  String? _error;
  bool _loading = true;
  bool _noVoucher = false;
  bool _purchaseOpened = false;
  bool _personalOffered = false;
  late PaySource? _paySource = widget.paySource;
  VoucherPurchaseMode? _recoveryPurchaseMode;

  /// The company would not pay (limit, time window, ...) and the employee
  /// holds their own vouchers: ask once whether to use one instead.
  Future<void> _offerPersonalVoucher(ApiException error) async {
    final use = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.card,
        title: Text('내 식권으로 결제할까요?',
            style: TextStyle(color: AppColors.fg, fontSize: 18)),
        content: Text(
            '${error.message}\n\n내 식권 ${error.personalVoucherBalance}장 중 ${widget.quantity}장을 사용해요. 회사 장부에는 기록되지 않아요.',
            style: TextStyle(color: AppColors.fg2, height: 1.5)),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('아니요')),
          FilledButton(
              key: const ValueKey('use-personal-voucher'),
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: const Text('내 식권으로 결제')),
        ],
      ),
    );
    if (use != true || !mounted) return;
    _paySource = PaySource.personal;
    await _pay();
  }

  @override
  void initState() {
    super.initState();
    _pay();
  }

  String _key() =>
      '${widget.session.uid}-${DateTime.now().microsecondsSinceEpoch}';

  Future<void> _pay() async {
    setState(() {
      _loading = true;
      _error = null;
      _noVoucher = false;
    });
    try {
      final result = await ApiClient(widget.session).scanTransaction(
          qrData: widget.qrData,
          idempotencyKey: _key(),
          paySource:
              _paySource == PaySource.personal ? 'personal' : null,
          quantity: widget.quantity);
      await SystemSound.play(SystemSoundType.alert);
      if (mounted) setState(() => _result = result);
    } on ApiException catch (error) {
      if (!mounted) return;
      VoucherCatalog? recoveryCatalog;
      if (error.isNoVoucher) {
        try {
          recoveryCatalog =
              await ApiClient(widget.session).getVoucherProducts();
        } catch (_) {
          // A failed catalog lookup must not expose a purchase action to a
          // ledger employee whose server-side mode is unknown.
        }
      }
      if (!mounted) return;
      final recoveryMode = recoveryCatalog?.purchaseMode ??
          (widget.isConsumer ? VoucherPurchaseMode.voucher : null);
      setState(() {
        _noVoucher = error.isNoVoucher;
        _error = error.message;
        _recoveryPurchaseMode = recoveryMode;
      });
      if (error.isNoVoucher &&
          recoveryMode != null &&
          recoveryMode != VoucherPurchaseMode.none &&
          !_purchaseOpened) {
        _purchaseOpened = true;
        WidgetsBinding.instance.addPostFrameCallback(
            (_) => _openPurchase(retryAfterPurchase: true));
      } else if (shouldOfferPersonalVoucher(error, _paySource,
              quantity: widget.quantity) &&
          !_personalOffered) {
        _personalOffered = true;
        WidgetsBinding.instance
            .addPostFrameCallback((_) => _offerPersonalVoucher(error));
      }
    } catch (error) {
      if (mounted) {
        setState(
            () => _error = friendlyLoadError(error));
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _openPurchase({bool retryAfterPurchase = false}) async {
    if (!mounted) return;
    final paid = await Navigator.of(context).push<bool>(MaterialPageRoute(
        builder: (_) => VoucherPurchaseScreen(session: widget.session)));
    if (paid == true && mounted && retryAfterPurchase) await _pay();
  }

  @override
  Widget build(BuildContext context) {
    final transaction = _result?['transaction'] is Map
        ? (_result!['transaction'] as Map).cast<String, dynamic>()
        : <String, dynamic>{};
    final merchant = _result?['merchant'] is Map
        ? (_result!['merchant'] as Map).cast<String, dynamic>()
        : <String, dynamic>{};
    final payType = _result?['pay_type'] as String?;
    final remaining = (_result?['remaining'] as num?)?.round();
    final rawAmount = transaction['amount'] as num?;
    final rawPaidAt = (transaction['created_at'] ?? '').toString();
    final parsedPaidAt = DateTime.tryParse(rawPaidAt);
    final paidAt = parsedPaidAt == null
        ? null
        : (parsedPaidAt.isUtc ? parsedPaidAt.toLocal() : parsedPaidAt);
    final merchantName =
        (merchant['name'] ?? transaction['merchant_name'] ?? '')
            .toString()
            .trim();
    final purchaseAvailable = _noVoucher &&
        _recoveryPurchaseMode != null &&
        _recoveryPurchaseMode != VoucherPurchaseMode.none;
    final state = _loading
        ? SolPaymentState.loading
        : _result != null
            ? SolPaymentState.done
            : SolPaymentState.fail;

    return SolPaymentResultView(
      state: state,
      merchantName: merchantName,
      amount: rawAmount?.abs().round(),
      remaining: remaining,
      paidAt: paidAt,
      usesVoucher: payType == 'voucher' || payType == 'subsidized',
      errorMessage: _noVoucher
          ? (_recoveryPurchaseMode == VoucherPurchaseMode.none
              ? '보유 식권이 없고 현재 계정은 식권 상품을 구매할 수 없어요.'
              : '보유 식권이 없어요. 식권을 구매한 뒤 다시 시도해 주세요.')
          : (_error ?? ''),
      canPurchase: purchaseAvailable,
      purchaseLabel: _recoveryPurchaseMode == VoucherPurchaseMode.subsidized
          ? '지원 식권 상품 보기'
          : '식권 충전하기',
      onClose: () => Navigator.of(context).pop(false),
      onConfirm: () => Navigator.of(context).pop(true),
      onPurchase: () => _openPurchase(retryAfterPurchase: true),
      onRetry: _pay,
    );
  }
}

enum VoucherFilter { all, event }

String voucherFilterTitle(VoucherFilter filter) =>
    filter == VoucherFilter.event ? '이벤트' : '식권 구매';

VoucherCatalog filterVoucherCatalog(
    VoucherCatalog catalog, VoucherFilter filter) {
  if (filter == VoucherFilter.all) return catalog;
  return VoucherCatalog(
    purchaseMode: catalog.purchaseMode,
    items: catalog.items.where((product) => product.isEvent).toList(),
  );
}

class VoucherPurchaseScreen extends StatefulWidget {
  const VoucherPurchaseScreen({
    super.key,
    required this.session,
    this.initialCatalog,
    this.pointBalance = 0,
    this.initialFilter = VoucherFilter.all,
    this.onClose,
    this.onPurchaseCompleted,
  });

  final User session;
  final VoucherCatalog? initialCatalog;
  final int pointBalance;
  final VoucherFilter initialFilter;
  final VoidCallback? onClose;
  final Future<void> Function()? onPurchaseCompleted;

  @override
  State<VoucherPurchaseScreen> createState() => _VoucherPurchaseScreenState();
}

class _VoucherPurchaseScreenState extends State<VoucherPurchaseScreen> {
  late VoucherFilter _filter = widget.initialFilter;
  late Future<VoucherCatalog> _catalog = widget.initialCatalog == null
      ? ApiClient(widget.session).getVoucherProducts()
      : Future.value(widget.initialCatalog!);

  void _reload() =>
      setState(() => _catalog = ApiClient(widget.session).getVoucherProducts());

  Future<void> _openCheckout(
      VoucherCatalog catalog, VoucherProduct product) async {
    final api = ApiClient(widget.session);
    final selection = await Navigator.of(context).push<CheckoutSelection>(
      MaterialPageRoute(
        builder: (_) => CheckoutOptionsScreen(
          productId: product.id,
          productName: product.name,
          unitVoucherCount: product.voucherCount,
          unitBonusCount: product.bonusCount,
          pointBalance: widget.pointBalance,
          loadCoupons: api.getCoupons,
          loadQuote: api.quoteVoucherOrder,
          loadIssuedQuote: api.quoteVoucherOrder,
        ),
      ),
    );
    if (selection == null || !mounted) return;
    final paid = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => VoucherKiwoomPaymentScreen(
          session: widget.session,
          product: product,
          purchaseMode: catalog.purchaseMode,
          couponId: selection.couponId,
          userCouponId: selection.userCouponId,
          pointAmount: selection.pointAmount,
          quantity: selection.quantity,
        ),
      ),
    );
    await notifyVoucherPurchaseCompleted(paid, widget.onPurchaseCompleted);
    if (mounted) _reload();
  }

  @override
  Widget build(BuildContext context) => Theme(
        data: Theme.of(context).copyWith(
          scaffoldBackgroundColor: AppColors.bg,
          textTheme: Theme.of(context).textTheme.apply(
                fontFamily: 'Pretendard',
                bodyColor: AppColors.fg,
                displayColor: AppColors.fg,
              ),
          appBarTheme: AppBarTheme(
            backgroundColor: AppColors.bg,
            foregroundColor: AppColors.fg,
            surfaceTintColor: AppColors.bg,
          ),
        ),
        child: Scaffold(
          backgroundColor: AppColors.bg,
          appBar: AppBar(
            leading: widget.onClose == null
                ? null
                : IconButton(
                    tooltip: '홈으로',
                    onPressed: widget.onClose,
                    icon: const Icon(Icons.arrow_back_rounded),
                  ),
            title: Text(voucherFilterTitle(_filter)),
          ),
          body: Column(children: [
            const RestaurantPurchaseChip(),
            Expanded(
              child: FutureBuilder<VoucherCatalog>(
            future: _catalog,
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return Center(
                    child: CircularProgressIndicator(color: AppColors.blue));
              }
              if (snapshot.hasError) {
                return AppErrorView(error: snapshot.error!, onRetry: _reload);
              }
              final catalog = snapshot.data ??
                  const VoucherCatalog(
                      purchaseMode: VoucherPurchaseMode.none, items: []);
              return VoucherPurchaseContent(
                catalog: catalog,
                filter: _filter,
                onProduct: (product) => _openCheckout(catalog, product),
                onShowAll: () => setState(() => _filter = VoucherFilter.all),
              );
            },
              ),
            ),
          ]
          ),
        ),
      );
}

Future<void> notifyVoucherPurchaseCompleted(
  bool? paid,
  Future<void> Function()? onPurchaseCompleted,
) async {
  if (paid == true) await onPurchaseCompleted?.call();
}

class VoucherPurchaseContent extends StatelessWidget {
  const VoucherPurchaseContent({
    super.key,
    required this.catalog,
    required this.filter,
    required this.onProduct,
    required this.onShowAll,
  });

  final VoucherCatalog catalog;
  final VoucherFilter filter;
  final ValueChanged<VoucherProduct> onProduct;
  final VoidCallback onShowAll;

  @override
  Widget build(BuildContext context) {
    final visibleCatalog = filterVoucherCatalog(catalog, filter);
    if (filter == VoucherFilter.event && visibleCatalog.items.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(18),
          child: DarkCard(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.celebration_outlined,
                  color: AppColors.blueSoft, size: 38),
              const SizedBox(height: 12),
              Text('현재 진행 중인 이벤트가 없어요.',
                  textAlign: TextAlign.center, style: AppTextStyles.body),
              const SizedBox(height: 6),
              Text('다른 식권 상품을 둘러보세요.',
                  textAlign: TextAlign.center, style: AppTextStyles.caption),
              const SizedBox(height: 16),
              OutlinedButton(
                  onPressed: onShowAll, child: const Text('전체 상품 보기')),
            ]),
          ),
        ),
      );
    }
    return VoucherCatalogList(catalog: visibleCatalog, onProduct: onProduct);
  }
}

class VoucherCatalogList extends StatelessWidget {
  const VoucherCatalogList({
    super.key,
    required this.catalog,
    required this.onProduct,
  });

  final VoucherCatalog catalog;
  final ValueChanged<VoucherProduct> onProduct;

  @override
  Widget build(BuildContext context) {
    if (catalog.purchaseMode == VoucherPurchaseMode.none ||
        catalog.items.isEmpty) {
      return Center(
        child: Text('현재 구매할 수 있는 식권 상품이 없어요.', style: AppTextStyles.body),
      );
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(18, 8, 18, 30),
      children: [
        Row(children: [
          // The colour key appears only when both kinds are on sale.
          if (catalog.items.any((p) => p.kiwoomPayMethod == 'BANK') &&
              catalog.items.any((p) => p.kiwoomPayMethod != 'BANK')) ...[
            _PayKindChip(
                key: const ValueKey('pay-kind-total'),
                color: AppColors.isDark ? const Color(0xFF315DDB) : AppColors.blue,
                label: '통합결제'),
            const SizedBox(width: 8),
            _PayKindChip(
                key: const ValueKey('pay-kind-bank'),
                color: AppColors.paper,
                label: '계좌이체 전용'),
          ],
          const Spacer(),
          Text('${catalog.items.length}종', style: AppTextStyles.caption),
        ]),
        const SizedBox(height: 18),
        for (final product in catalog.items)
          VoucherProductCard(
            product: product,
            purchaseMode: catalog.purchaseMode,
            onBuy: () => onProduct(product),
          ),
      ],
    );
  }
}

Widget _productImage(String? imageUrl, IconData fallbackIcon) {
  Widget placeholder() => Container(
        color: AppColors.cardHi,
        alignment: Alignment.center,
        child: Icon(fallbackIcon, color: AppColors.blueSoft, size: 38),
      );
  if (imageUrl?.trim().isEmpty ?? true) return placeholder();
  return Image.network(
    imageUrl!,
    fit: BoxFit.cover,
    errorBuilder: (_, __, ___) => placeholder(),
  );
}

String _voucherComposition(VoucherProduct product) =>
    '${product.voucherCount}장${product.bonusCount > 0 ? ' + 보너스 ${product.bonusCount}장' : ''} · 총 ${product.totalCount}장';

String _voucherInformation(VoucherProduct product) {
  final info = <String>[
    if (product.isEvent)
      '이벤트${product.eventDday.isEmpty ? '' : ' ${product.eventDday}'}',
    if (product.bonusCount > 0) '보너스 ${product.bonusCount}장',
    if (product.discountRate > 0) '${product.discountRate.round()}% 할인',
    if (product.kiwoomPayMethod == 'BANK') '계좌이체 전용',
  ];
  return info.isEmpty ? '기본 식권 상품' : info.join(' · ');
}

String _productPrice(
        VoucherProduct product, VoucherPurchaseMode purchaseMode) =>
    won(purchaseMode == VoucherPurchaseMode.subsidized
        ? product.employeePayAmount ?? product.salePrice
        : product.salePrice);

String _voucherPurchaseMeta(VoucherProduct product) =>
    '${product.kiwoomPayMethod == 'BANK' ? '계좌이체 전용' : '통합결제창'}'
    '${product.bonusCount > 0 ? ' · 보너스 ${product.bonusCount}장' : ''}';

class VoucherProductCard extends StatelessWidget {
  const VoucherProductCard(
      {super.key,
      required this.product,
      required this.purchaseMode,
      required this.onBuy});

  final VoucherProduct product;
  final VoucherPurchaseMode purchaseMode;
  final VoidCallback onBuy;

  /// Bank-transfer-only products are a paper ticket, so they are told apart from 통합결제 (blue) at a glance.
  bool get _bank => product.kiwoomPayMethod == 'BANK';
  // The dark look keeps its blue gradient; a light look paints the card in its own primary colour.
  bool get _dark => AppColors.isDark;
  Color get _on => _dark ? Colors.white : AppColors.onPrimary;
  Color get _strong => _bank ? AppColors.ink : _on;
  Color get _soft => _bank
      ? (_dark ? const Color(0xFF5D6577) : AppColors.fg2)
      : (_dark ? Colors.white70 : _on.withValues(alpha: .7));
  Color get _edge => _bank
      ? AppColors.ticketLine
      : (_dark ? Colors.white24 : _on.withValues(alpha: .24));

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 14),
        child: Material(
          color: AppColors.bg,
          child: InkWell(
            onTap: onBuy,
            borderRadius: BorderRadius.circular(22),
            child: ClipPath(
              clipper: const _VoucherProductTicketClipper(),
              child: Container(
                key: ValueKey('voucher-product-${product.id}'),
                height: 154,
                decoration: BoxDecoration(
                  color: _bank
                      ? AppColors.paper
                      : _dark
                          ? null
                          : product.isEvent
                              ? AppColors.fg
                              : AppColors.blue,
                  gradient: _bank || !_dark
                      ? null
                      : LinearGradient(
                          begin: Alignment.topLeft,
                          end: Alignment.bottomRight,
                          colors: product.isEvent
                              ? const [Color(0xFF6948EF), Color(0xFF315DDB)]
                              : const [Color(0xFF315DDB), Color(0xFF243B9D)],
                        ),
                  border: Border.all(color: _edge),
                ),
                child: Row(children: [
                  SizedBox(
                    width: 60,
                    child: RotatedBox(
                      quarterTurns: 3,
                      child: Center(
                        child: Text('TICKET',
                            style: AppTextStyles.overline.copyWith(
                                color: _bank
                                    ? (_dark
                                        ? const Color(0xFF8A8371)
                                        : AppColors.fg2)
                                    : _soft,
                                letterSpacing: 2.8)),
                      ),
                    ),
                  ),
                  Container(width: 1, color: _edge),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(18, 14, 14, 13),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(children: [
                            Expanded(
                              child: Text('${product.totalCount}장 식권',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                      color: _soft,
                                      fontSize: 11,
                                      fontWeight: FontWeight.w700)),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                  horizontal: 8, vertical: 4),
                              decoration: BoxDecoration(
                                  color: _bank
                                      ? AppColors.ink
                                      : (_dark
                                          ? Colors.white24
                                          : _on.withValues(alpha: .16)),
                                  borderRadius: BorderRadius.circular(99)),
                              child: Text('구매하기  ›',
                                  style: TextStyle(
                                      color: _bank
                                          ? (_dark
                                              ? Colors.white
                                              : AppColors.card)
                                          : _on,
                                      fontSize: 9,
                                      fontWeight: FontWeight.w800)),
                            ),
                          ]),
                          const SizedBox(height: 5),
                          // A price must never be cut off: it shrinks.
                          FittedBox(
                            fit: BoxFit.scaleDown,
                            alignment: Alignment.centerLeft,
                            child: Text(_productPrice(product, purchaseMode),
                                maxLines: 1,
                                style: TextStyle(
                                    color: _strong,
                                    fontSize: 30,
                                    height: 1,
                                    fontWeight: FontWeight.w800,
                                    letterSpacing: -1)),
                          ),
                          const SizedBox(height: 5),
                          Text(product.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                  color: _strong,
                                  fontSize: 14,
                                  fontWeight: FontWeight.w800)),
                          // Shrinks instead of being cut off on a narrow
                          // phone or with large system text.
                          Expanded(
                            child: Align(
                              alignment: Alignment.bottomLeft,
                              child: FittedBox(
                                fit: BoxFit.scaleDown,
                                alignment: Alignment.bottomLeft,
                                child: Text(_voucherPurchaseMeta(product),
                                    maxLines: 1,
                                    style: TextStyle(
                                        color: _strong,
                                        fontSize: 17,
                                        height: 1.2,
                                        fontWeight: FontWeight.w800)),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ),
      );
}

class _PayKindChip extends StatelessWidget {
  const _PayKindChip({super.key, required this.color, required this.label});

  final Color color;
  final String label;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
        decoration: BoxDecoration(
            color: AppColors.card,
            border: Border.all(color: AppColors.line),
            borderRadius: BorderRadius.circular(99)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Container(
              width: 9,
              height: 9,
              decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 6),
          Text(label,
              style: TextStyle(
                  color: AppColors.pick(const Color(0xFFC9D0DE), AppColors.fg),
                  fontSize: 11,
                  fontWeight: FontWeight.w700)),
        ]),
      );
}

class _VoucherProductTicketClipper extends CustomClipper<Path> {
  const _VoucherProductTicketClipper();

  @override
  Path getClip(Size size) {
    const radius = 22.0;
    const notch = 9.0;
    const split = 60.0;
    return Path()
      ..moveTo(radius, 0)
      ..lineTo(split - notch, 0)
      ..arcToPoint(const Offset(split + notch, 0),
          radius: const Radius.circular(notch), clockwise: false)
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
      ..close();
  }

  @override
  bool shouldReclip(covariant CustomClipper<Path> oldClipper) => false;
}

class VoucherProductDetailScreen extends StatelessWidget {
  const VoucherProductDetailScreen({
    super.key,
    required this.product,
    required this.purchaseMode,
    required this.onBuy,
  });

  final VoucherProduct product;
  final VoucherPurchaseMode purchaseMode;
  final Future<void> Function() onBuy;

  @override
  Widget build(BuildContext context) {
    final amount = _productPrice(product, purchaseMode);
    return Theme(
      data: Theme.of(context).copyWith(
        scaffoldBackgroundColor: AppColors.bg,
        textTheme: Theme.of(context).textTheme.apply(
              fontFamily: 'Pretendard',
              bodyColor: AppColors.fg,
              displayColor: AppColors.fg,
            ),
        appBarTheme: AppBarTheme(
          backgroundColor: AppColors.bg,
          foregroundColor: AppColors.fg,
          surfaceTintColor: AppColors.bg,
        ),
      ),
      child: Scaffold(
        backgroundColor: AppColors.bg,
        appBar: AppBar(title: const Text('상품 상세')),
        extendBody: true,
        body: ListView(
          padding: const EdgeInsets.fromLTRB(18, 8, 18, 150),
          children: [
            PhysicalShape(
              key: const Key('product-detail-ticket'),
              clipper: const TicketClipper(
                  notchY: 460, cornerRadius: 22, notchRadius: 11),
              color: AppColors.paper,
              elevation: 0,
              child: Column(children: [
                SizedBox(
                  width: double.infinity,
                  height: 250,
                  child: _productImage(
                      product.imageUrl, Icons.confirmation_number_outlined),
                ),
                SizedBox(
                  height: 210,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(20, 18, 20, 12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(product.name,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: AppColors.ink,
                                fontSize: 19,
                                fontWeight: FontWeight.w800)),
                        const SizedBox(height: 8),
                        Text(_voucherComposition(product),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: AppColors.ink,
                                fontSize: 13,
                                fontWeight: FontWeight.w600)),
                        const Spacer(),
                        Text(amount,
                            style: TextStyle(
                                color: AppColors.ink,
                                fontSize: 20,
                                fontWeight: FontWeight.w800)),
                      ],
                    ),
                  ),
                ),
                SizedBox(
                    height: 2,
                    child: CustomPaint(painter: DashedLinePainter())),
                SizedBox(
                  height: 76,
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(20, 12, 18, 12),
                    child: Row(children: [
                      Expanded(
                        child: Text(_voucherComposition(product),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                                color: AppColors.ink,
                                fontSize: 12,
                                fontWeight: FontWeight.w700)),
                      ),
                      const SizedBox(width: 10),
                      Container(
                        constraints: const BoxConstraints(maxWidth: 124),
                        padding: const EdgeInsets.symmetric(
                            horizontal: 10, vertical: 7),
                        decoration: BoxDecoration(
                          color: AppColors.gold,
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(_voucherInformation(product),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            textAlign: TextAlign.center,
                            style: TextStyle(
                                color: AppColors.ink,
                                fontSize: 10,
                                fontWeight: FontWeight.w800)),
                      ),
                    ]),
                  ),
                ),
              ]),
            ),
            const SizedBox(height: 18),
            Container(
              decoration: BoxDecoration(
                color: AppColors.card,
                border: Border.all(color: AppColors.line),
                borderRadius: BorderRadius.circular(22),
              ),
              child: Column(children: [
                _ProductInfoRow(
                    label: '식권 구성', value: _voucherComposition(product)),
                Divider(height: 1, color: AppColors.line),
                _ProductInfoRow(
                    label: '정보', value: _voucherInformation(product)),
                if (product.saving > 0) ...[
                  Divider(height: 1, color: AppColors.line),
                  _ProductInfoRow(
                      label: '상품 할인', value: '-${won(product.saving)}'),
                ],
                if ((product.totalCompanySubsidyAmount ?? 0) > 0) ...[
                  Divider(height: 1, color: AppColors.line),
                  _ProductInfoRow(
                      label: '회사 지원',
                      value: won(product.totalCompanySubsidyAmount!)),
                ] else if ((product.companySubsidyAmount ?? 0) > 0) ...[
                  Divider(height: 1, color: AppColors.line),
                  _ProductInfoRow(
                      label: '회사 지원(1장)',
                      value: won(product.companySubsidyAmount!)),
                ],
                if ((product.totalRestaurantSubsidyAmount ?? 0) > 0) ...[
                  Divider(height: 1, color: AppColors.line),
                  _ProductInfoRow(
                      label: '식당 지원',
                      value: won(product.totalRestaurantSubsidyAmount!)),
                ] else if ((product.restaurantSubsidyAmount ?? 0) > 0) ...[
                  Divider(height: 1, color: AppColors.line),
                  _ProductInfoRow(
                      label: '식당 지원(1장)',
                      value: won(product.restaurantSubsidyAmount!)),
                ],
              ]),
            ),
          ],
        ),
        bottomNavigationBar: ClipRect(
          child: BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
            child: Container(
              decoration: BoxDecoration(
                color: AppColors.bg.withValues(alpha: .96),
                border: Border(top: BorderSide(color: AppColors.line)),
              ),
              child: SafeArea(
                minimum: const EdgeInsets.fromLTRB(18, 12, 18, 14),
                child: Row(children: [
                  Expanded(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('결제 금액', style: AppTextStyles.caption),
                        const SizedBox(height: 2),
                        Text(amount, style: AppTextStyles.cardTitle),
                      ],
                    ),
                  ),
                  const SizedBox(width: 14),
                  SizedBox(
                    width: 150,
                    height: 56,
                    child: FilledButton(
                      key: const Key('detail-buy-button'),
                      onPressed: onBuy,
                      style: FilledButton.styleFrom(
                        backgroundColor: AppColors.blue,
                        foregroundColor: AppColors.onPrimary,
                        shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(16)),
                      ),
                      child: const Text('구매하기'),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ProductInfoRow extends StatelessWidget {
  const _ProductInfoRow({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 16),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(
            width: 72,
            child: Text(label, style: AppTextStyles.caption),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(value,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.right,
                style: AppTextStyles.body.copyWith(height: 1.35)),
          ),
        ]),
      );
}

class VoucherKiwoomPaymentScreen extends StatefulWidget {
  const VoucherKiwoomPaymentScreen({
    super.key,
    required this.session,
    required this.product,
    required this.purchaseMode,
    this.couponId,
    this.userCouponId,
    this.pointAmount = 0,
    this.quantity = 1,
  });

  final User session;
  final VoucherProduct product;
  final VoucherPurchaseMode purchaseMode;
  final String? couponId;
  final String? userCouponId;
  final int pointAmount;

  /// How many units of [product] this order buys (a bundle is one unit).
  final int quantity;

  bool get isSubsidized => purchaseMode == VoucherPurchaseMode.subsidized;
  String get paymentTitle =>
      quantity > 1 ? '${product.name} $quantity개' : product.name;

  @override
  State<VoucherKiwoomPaymentScreen> createState() =>
      _VoucherKiwoomPaymentScreenState();
}

class _VoucherKiwoomPaymentScreenState extends State<VoucherKiwoomPaymentScreen>
    with WidgetsBindingObserver {
  late final WebViewController _controller;
  bool _loading = true;
  bool _confirming = false;
  bool _completed = false;
  PaymentCompletionData? _completion;
  String? _error;
  String? _lastExternalUrl;
  Uri? _lastProviderWebUri;
  String? _orderId;
  int? _orderAmount;
  bool _externalAppOpened = false;
  bool _hasOpenedExternalApp = false;
  bool _externalLaunchInProgress = false;
  bool _mVaccineExternal = false;
  bool _externalReturnRestored = false;
  // The WebView itself navigated to a card app's address and lost the page.
  bool _providerPageLost = false;
  bool _approvalPending = false;
  bool _cancellationAttempted = false;
  bool _checkoutStarted = false;
  bool _checkoutTerminated = false;
  int _confirmationAttempt = 0;
  Timer? _externalRestoreTimer;
  Timer? _confirmationTimer;
  PendingPaymentStore? _pendingStore;
  PendingPayment? _pendingPayment;
  bool _settleStarted = false;
  BuildContext? _leaveDialogContext;

  bool get _askBeforeLeaving => shouldAskBeforeLeavingCheckout(
        checkoutStarted: _checkoutStarted,
        completed: _completed,
        terminated: _checkoutTerminated,
        approvalPending: _approvalPending,
        showsError: _error != null,
      );

  Future<void> _handleBack() async {
    if (_leaveDialogContext != null) return;
    if (_askBeforeLeaving) {
      final leave = await showLeaveCheckoutDialog(context,
          onShown: (dialogContext) => _leaveDialogContext = dialogContext);
      _leaveDialogContext = null;
      // The approval may have landed while the question was on screen.
      if (!leave || !mounted || _completed) return;
    }
    if (mounted) Navigator.of(context).pop(false);
  }

  /// The payment ended by itself: the question no longer applies.
  void _dismissLeaveDialog() {
    final dialogContext = _leaveDialogContext;
    if (dialogContext == null || !dialogContext.mounted) return;
    if (ModalRoute.of(dialogContext)?.isCurrent == true) {
      Navigator.of(dialogContext).pop(false);
    }
  }

  @override
  void initState() {
    super.initState();
    OpenCheckout.opened(this);
    WidgetsBinding.instance.addObserver(this);
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(NavigationDelegate(
        onPageFinished: (url) {
          debugPrint(
            '[GreenEatPaymentWebView] finished ${paymentWebUriLogLabel(url)}',
          );
          final uri = Uri.tryParse(url);
          if (uri?.scheme == 'intent') {
            unawaited(_recoverExternalNavigation(uri!, raw: url));
            return;
          }
          if (uri?.path.contains('/payments/checkout/') == true) {
            return;
          }
          if (uri != null && (uri.scheme == 'https' || uri.scheme == 'http')) {
            _lastProviderWebUri = uri;
          }
          if (mounted) setState(() => _loading = false);
        },
        onWebResourceError: (error) {
          debugPrint(
            '[GreenEatPaymentWebView] error code=${error.errorCode} '
            'main=${error.isForMainFrame} '
            'url=${paymentWebUriLogLabel(error.url)} '
            'description=${error.description}',
          );
          final uri = Uri.tryParse(error.url ?? '');
          if (uri != null && uri.scheme == 'intent') {
            if (error.isForMainFrame == true) {
              _providerPageLost = true;
              _scheduleExternalPageRestore();
            }
            unawaited(_recoverExternalNavigation(uri, raw: error.url));
            return;
          }
          if (error.isForMainFrame == true && mounted) {
            setState(() {
              _loading = false;
              _error = '결제화면을 불러오지 못했어요: ${error.description}';
            });
          }
        },
        onUrlChange: (change) {
          debugPrint(
            '[GreenEatPaymentWebView] url-change '
            '${paymentWebUriLogLabel(change.url)}',
          );
          final uri = Uri.tryParse(change.url ?? '');
          if (uri?.scheme == 'intent') {
            unawaited(_recoverExternalNavigation(uri!, raw: change.url));
          }
        },
        onNavigationRequest: _navigate,
      ));
    _showPageMessages();
    _createOrder();
  }

  /// The card page's own alert()/confirm() (see [showPaymentPageDialog]).
  void _showPageMessages() {
    Future<bool> ask(String message, {required bool confirm}) async {
      debugPrint('[GreenEatPaymentWebView] page ${confirm ? 'confirm' : 'alert'}');
      if (!mounted) return !confirm;
      return showPaymentPageDialog(context, message, confirm: confirm);
    }

    // A platform without these hooks keeps its own behaviour.
    unawaited(_controller
        .setOnJavaScriptAlertDialog(
            (request) async => ask(request.message, confirm: false))
        .catchError((Object _) {}));
    unawaited(_controller
        .setOnJavaScriptConfirmDialog(
            (request) => ask(request.message, confirm: true))
        .catchError((Object _) {}));
  }

  @override
  void dispose() {
    OpenCheckout.closed(this);
    _externalRestoreTimer?.cancel();
    _confirmationTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    if (shouldReleaseSubsidizedReservation(
      isSubsidized: widget.isSubsidized,
      hasOrder: _orderId != null,
      completed: _completed,
      cancellationAttempted: _cancellationAttempted,
      externalPaymentActive: _externalAppOpened,
      approvalPending: _approvalPending || _confirming,
      checkoutStarted: _checkoutStarted,
    )) {
      unawaited(_releaseReservation());
    }
    // Back/close from the checkout WebView (not an external payment app hop).
    if (_checkoutStarted && !_completed && !_externalAppOpened) {
      _settleAfterClose();
    }
    super.dispose();
  }

  Future<void> _releaseReservation({
    bool explicitCheckoutTermination = false,
  }) async {
    final orderId = _orderId;
    if (!shouldReleaseSubsidizedReservation(
      isSubsidized: widget.isSubsidized,
      hasOrder: orderId != null,
      completed: _completed,
      cancellationAttempted: _cancellationAttempted,
      externalPaymentActive: _externalAppOpened,
      approvalPending: _approvalPending || _confirming,
      checkoutStarted: _checkoutStarted,
      explicitCheckoutTermination: explicitCheckoutTermination,
    )) {
      return;
    }
    // Claim the attempt before awaiting so dispose/retry cannot race a second
    // cancellation. This endpoint is intentionally best effort.
    _cancellationAttempted = true;
    try {
      await ApiClient(widget.session).cancelSubsidizedVoucherOrder(orderId!);
    } catch (_) {
      // Releasing reserved points must not replace the checkout's UI outcome.
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      if (_externalAppOpened) {
        _externalAppOpened = false;
        // Returning from a card security program or payment app is not proof of
        // approval. Keep the provider WebView visible and wait for its explicit
        // success (/p), failure (/f), or close (/c) redirect.
        if (mounted) setState(() => _loading = false);
        unawaited(_restoreProviderPageAfterExternalApp());
      } else if (shouldConfirmPaymentOnResume(
        externalAppOpened: _externalAppOpened,
        approvalPending: _approvalPending,
      )) {
        unawaited(_confirm());
      } else {
        unawaited(_recoverCurrentExternalNavigation());
      }
    }
  }

  Future<void> _recoverCurrentExternalNavigation() async {
    final uri = Uri.tryParse(await _controller.currentUrl() ?? '');
    if (!mounted || _checkoutTerminated || _completed) return;
    if (uri?.scheme == 'intent') await _recoverExternalNavigation(uri!);
  }

  Future<void> _restoreProviderPageAfterExternalApp() async {
    if (!mounted ||
        _checkoutTerminated ||
        _completed ||
        _externalReturnRestored) {
      return;
    }
    _externalReturnRestored = true;
    _externalRestoreTimer?.cancel();
    if (_mVaccineExternal) {
      await _controller.reload();
      return;
    }
    final current = Uri.tryParse(await _controller.currentUrl() ?? '');
    if (!shouldReloadProviderPageAfterExternalApp(
        current: current, pageLost: _providerPageLost)) {
      debugPrint('[GreenEatPaymentWebView] provider page kept after app');
      return;
    }
    _providerPageLost = false;
    final providerUri = _lastProviderWebUri;
    if (providerUri != null) await _controller.loadRequest(providerUri);
  }

  Future<void> _rememberCurrentProviderPage() async {
    final current = Uri.tryParse(await _controller.currentUrl() ?? '');
    if (current == null ||
        (current.scheme != 'https' && current.scheme != 'http') ||
        current.path.contains('/payments/checkout/') ||
        trustedPaymentRedirectOutcome(current, apiBaseUrl) != null) {
      return;
    }
    _lastProviderWebUri = current;
  }

  void _scheduleExternalPageRestore() {
    _externalRestoreTimer?.cancel();
    _externalRestoreTimer = Timer(const Duration(milliseconds: 250), () {
      if (!_hasOpenedExternalApp ||
          _externalAppOpened ||
          _externalLaunchInProgress) {
        return;
      }
      unawaited(_restoreProviderPageAfterExternalApp());
    });
  }

  Future<void> _createOrder() async {
    // A retry must release the previous subsidized reservation before creating
    // its replacement. Ordinary voucher orders never enter this branch.
    await _releaseReservation();
    if (!mounted) return;
    setState(() {
      _loading = true;
      _error = null;
      _lastExternalUrl = null;
      _lastProviderWebUri = null;
      _externalAppOpened = false;
      _hasOpenedExternalApp = false;
      _externalLaunchInProgress = false;
      _mVaccineExternal = false;
      _externalReturnRestored = false;
      _providerPageLost = false;
      _approvalPending = false;
      _checkoutStarted = false;
      _checkoutTerminated = false;
      _confirmationAttempt = 0;
    });
    _orderId = null;
    _orderAmount = null;
    _pendingPayment = null;
    _cancellationAttempted = false;
    try {
      final order = widget.isSubsidized
          ? await ApiClient(widget.session).createSubsidizedVoucherOrder(
              productId: widget.product.id,
              couponId: widget.couponId,
              userCouponId: widget.userCouponId,
              pointAmount: widget.pointAmount,
              quantity: widget.quantity)
          : await ApiClient(widget.session).createVoucherOrder(
              productId: widget.product.id,
              couponId: widget.couponId,
              userCouponId: widget.userCouponId,
              pointAmount: widget.pointAmount,
              quantity: widget.quantity);
      final checkoutUrl = order['checkout_url'] as String?;
      _orderId = order['order_id'] as String?;
      _orderAmount = (order['amount'] as num?)?.round();
      // The route can be popped while order creation is in flight. Release the
      // newly-created reservation instead of loading checkout on a dead State.
      if (!mounted) {
        await _releaseReservation();
        return;
      }
      if (order['point_only'] == true) {
        if (mounted) {
          setState(() {
            _completion = PaymentCompletionData.pointOnly(order);
            _completed = true;
            _loading = false;
          });
        }
        return;
      }
      if (checkoutUrl == null || checkoutUrl.isEmpty) {
        throw const ApiException(statusCode: 502, message: '결제 주소를 받지 못했어요.');
      }
      final orderId = _orderId;
      final amount = _orderAmount;
      final checkoutUri = Uri.tryParse(checkoutUrl);
      if (orderId == null ||
          orderId.trim().isEmpty ||
          amount == null ||
          amount <= 0 ||
          checkoutUri == null ||
          (checkoutUri.scheme != 'https' && checkoutUri.scheme != 'http')) {
        throw const ApiException(
            statusCode: 502, message: '결제 주문 정보가 올바르지 않아요.');
      }
      final pending = PendingPayment(
        uid: widget.session.uid,
        orderId: orderId,
        amount: amount,
        createdAt: DateTime.now().toUtc(),
      );
      final store = _pendingStore ??= await PendingPaymentStore.create();
      await store.save(pending);
      _pendingPayment = pending;
      // The checkout GET atomically records provider entry. Set this before
      // navigation so disposal can never race an automatic cancellation.
      _checkoutStarted = true;
      if (mounted) setState(() {}); // back now asks first
      await _controller.loadRequest(checkoutUri);
    } catch (error) {
      await _clearPendingPayment();
      await _releaseReservation(explicitCheckoutTermination: true);
      if (mounted) {
        setState(() {
          _loading = false;
          _error = friendlyLoadError(error);
        });
      }
    }
  }

  FutureOr<NavigationDecision> _navigate(NavigationRequest request) async {
    debugPrint(
      '[GreenEatPaymentWebView] navigate main=${request.isMainFrame} '
      '${paymentWebUriLogLabel(request.url)}',
    );
    final uri = Uri.tryParse(request.url);
    if (uri == null) return NavigationDecision.prevent;
    final redirect = trustedPaymentRedirectOutcome(uri, apiBaseUrl);
    if (redirect == PaymentRedirectOutcome.success) {
      await _confirm();
      return NavigationDecision.prevent;
    }
    if (redirect == PaymentRedirectOutcome.failure ||
        redirect == PaymentRedirectOutcome.close) {
      await _terminateCheckout(
        uri.queryParameters['message'] ?? '결제가 취소되었어요.',
      );
      return NavigationDecision.prevent;
    }
    if (isInWebViewPaymentScheme(uri)) {
      return NavigationDecision.navigate;
    }
    await _recoverExternalNavigation(uri, raw: request.url);
    return NavigationDecision.prevent;
  }

  Future<void> _recoverExternalNavigation(Uri uri, {String? raw}) async {
    if (_lastExternalUrl == uri.toString()) return;
    _lastExternalUrl = uri.toString();
    _mVaccineExternal = isMVaccineIntent(uri);
    _externalReturnRestored = false;
    await _rememberCurrentProviderPage();
    if (!mounted || _checkoutTerminated || _completed) return;
    if (mounted) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    _externalLaunchInProgress = true;
    _hasOpenedExternalApp = true;
    _externalAppOpened = true;
    final result = await _openExternalPaymentUri(uri, raw: raw);
    _externalLaunchInProgress = false;
    if (!mounted) return;
    switch (result) {
      case ExternalPaymentOpenResult.app:
        break;
      case ExternalPaymentOpenResult.fallback:
        _externalAppOpened = false;
        _hasOpenedExternalApp = false;
        setState(() {
          _loading = false;
          _error = '결제 앱이 설치되어 있지 않아 설치 화면을 열었어요. 설치를 마친 뒤 다시 결제해 주세요.';
        });
        break;
      case ExternalPaymentOpenResult.failed:
        _externalAppOpened = false;
        _hasOpenedExternalApp = false;
        setState(() {
          _loading = false;
          _error = '결제 앱을 열 수 없어요. 해당 앱이 설치되어 있는지 확인해 주세요.';
        });
        break;
    }
  }

  Future<void> _clearPendingPayment() async {
    final pending = _pendingPayment;
    if (pending == null) return;
    try {
      final store = _pendingStore ??= await PendingPaymentStore.create();
      final cleared = await store.clear(pending);
      if (cleared || store.load(pending.uid) == null) {
        _pendingPayment = null;
      }
    } catch (error) {
      debugPrint('Pending payment cleanup failed: ${error.runtimeType}');
    }
  }

  void _leavePendingCheckout() {
    _checkoutTerminated = true;
    _confirmationTimer?.cancel();
    _externalAppOpened = false;
    _approvalPending = false;
    // A local exit is not proof that the provider rejected payment, so the
    // record is only retired after the server confirms an owner stop (same
    // rule as web /shop). A paid or uncertain order keeps the Home banner.
    _settleAfterClose();
    if (mounted) Navigator.of(context).pop(false);
  }

  /// Buyer closed the checkout without a success redirect: ask the server and
  /// retire the pending record when it records the stop. Best effort; runs
  /// after this screen is gone, so it must not touch widget state.
  void _settleAfterClose() {
    final pending = _pendingPayment;
    if (pending == null || _completed || _settleStarted) return;
    _settleStarted = true;
    final api = ApiClient(widget.session);
    unawaited(() async {
      final store = _pendingStore ??= await PendingPaymentStore.create();
      await settleClosedCheckout(
        payment: pending,
        store: store,
        readRecovery: api.getPaymentRecovery,
        abandon: api.abandonCheckout,
        confirm: (orderId, amount) =>
            api.confirmPayment(orderId: orderId, amount: amount),
      );
    }());
  }

  Future<void> _terminateCheckout(String message) async {
    _checkoutTerminated = true;
    _confirmationTimer?.cancel();
    _externalAppOpened = false;
    _approvalPending = false;
    await _clearPendingPayment();
    await _releaseReservation(explicitCheckoutTermination: true);
    if (!mounted || _completed) return;
    _dismissLeaveDialog();
    setState(() {
      _loading = false;
      _error = message;
    });
  }

  void _scheduleConfirmation() {
    _confirmationTimer?.cancel();
    if (!mounted || !_approvalPending || _completed || _checkoutTerminated) {
      return;
    }
    _confirmationTimer = Timer(
      const Duration(seconds: 30),
      () => unawaited(_confirm()),
    );
  }

  Future<void> _confirm() async {
    if (!mounted || _confirming || _completed || _checkoutTerminated) return;
    final orderId = _orderId;
    final amount = _orderAmount;
    if (orderId == null || amount == null) {
      if (mounted) setState(() => _error = '결제 승인 정보가 올바르지 않아요.');
      return;
    }
    _confirmationTimer?.cancel();
    final attempt = _confirmationAttempt++;
    setState(() {
      _confirming = true;
      _approvalPending = true;
      _loading = true;
      _error = null;
    });
    try {
      // Vouchers are issued atomically by this authoritative response. Provider
      // redirect query data is deliberately never used to create completion.
      final confirmed = await ApiClient(widget.session)
          .confirmPayment(orderId: orderId, amount: amount);
      await _clearPendingPayment();
      if (mounted) {
        _dismissLeaveDialog();
        setState(() {
          _completion = PaymentCompletionData.fromConfirmDto(confirmed);
          _completed = true;
          _approvalPending = false;
          _loading = false;
        });
      }
    } on ApiException catch (error) {
      if (!mounted || _checkoutTerminated) return;
      if (error.isPaymentPending) {
        final retry = shouldRetryPaymentConfirmation(error, attempt);
        setState(() {
          _loading = false;
          _error = retry
              ? '아직 결제 승인을 기다리고 있어요. 30초마다 자동으로 확인합니다.'
              : '결제 승인이 확인되지 않았어요. 결제를 취소했다면 아래 버튼으로 돌아가 주세요.';
        });
        if (retry) _scheduleConfirmation();
      } else {
        setState(() {
          _loading = false;
          _error = error.message;
        });
      }
    } catch (error) {
      if (mounted && !_checkoutTerminated) {
        setState(() {
          _loading = false;
          _error = friendlyLoadError(error);
        });
      }
    } finally {
      _confirming = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_completed) {
      return PaymentCompletionScreen(
        payment: _completion ??
            PaymentCompletionData.pointOnly(<String, dynamic>{
              'amount': _orderAmount,
              'order_id': _orderId,
            }),
      );
    }
    return PopScope(
        canPop: !_askBeforeLeaving,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) unawaited(_handleBack());
        },
        child: Scaffold(
        backgroundColor: AppColors.bg,
        appBar: AppBar(
          backgroundColor: AppColors.bg,
          surfaceTintColor: AppColors.bg,
          foregroundColor: AppColors.fg,
          title: Text('${widget.paymentTitle} 결제',
              style: const TextStyle(
                  fontFamily: 'Pretendard',
                  fontSize: 17,
                  fontWeight: FontWeight.w800)),
        ),
        // The page stops above the phone's own buttons (recent / home / back) or gesture bar. Without this
        // the payment page runs underneath them on Android 15+ and its bottom line or button is covered.
        body: SafeArea(
            top: false,
            child: Stack(children: [
          WebViewWidget(controller: _controller),
          if (_loading)
            // P1: dark loading cover with a blue ring.
            ColoredBox(
                key: const ValueKey('payment-loading'),
                color: AppColors.bg,
                child: Center(
                    child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 30),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    SizedBox(
                      width: 84,
                      height: 84,
                      child: CircularProgressIndicator(
                        strokeWidth: 5,
                        color: AppColors.blueSoft,
                        backgroundColor: AppColors.pick(const Color(0x295B87FF), AppColors.blue.withValues(alpha: .18)),
                      ),
                    ),
                    if (_approvalPending) ...[
                      const SizedBox(height: 22),
                      Text('결제 승인을 확인하고 있어요',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                              fontFamily: 'Pretendard',
                              color: AppColors.fg,
                              fontSize: 21,
                              fontWeight: FontWeight.w900)),
                      const SizedBox(height: 8),
                      Text('완료 화면으로 자동 전환돼요.',
                          textAlign: TextAlign.center,
                          style: TextStyle(
                              fontFamily: 'Pretendard',
                              color: AppColors.fg2,
                              fontSize: 14)),
                    ],
                  ]),
                ))),
          if (_error != null)
            // P1: same layout as the app error screen (E1).
            ColoredBox(
              key: const ValueKey('payment-error'),
              color: AppColors.bg,
              child: Column(children: [
                Expanded(
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(22, 12, 22, 24),
                    children: [
                      AppErrorPanel(
                        title: _approvalPending
                            ? '결제 확인이 끝나지 않았어요'
                            : '결제를 진행하지 못했어요',
                        subtitle: _approvalPending
                            ? '결제를 마쳤다면 곧 확인돼요.'
                            : '잠시 후 다시 시도해 주세요.',
                        message: paymentErrorTitle(_error!),
                        detail: paymentErrorDetail(_error!),
                      ),
                    ],
                  ),
                ),
                SafeArea(
                  top: false,
                  minimum: const EdgeInsets.fromLTRB(22, 8, 22, 16),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    _ErrorButton(
                      key: const ValueKey('payment-error-primary'),
                      label: _approvalPending ? '결제 상태 다시 확인' : '다시 결제하기',
                      primary: true,
                      onPressed: () async =>
                          _approvalPending ? _confirm() : _createOrder(),
                    ),
                    const SizedBox(height: 8),
                    _ErrorButton(
                      key: const ValueKey('payment-error-secondary'),
                      label: _approvalPending ? '결제를 취소했어요' : '상품 목록으로 돌아가기',
                      primary: false,
                      onPressed: () async => _approvalPending
                          ? _leavePendingCheckout()
                          : Navigator.of(context).pop(false),
                    ),
                  ]),
                ),
              ]),
            ),
        ]))));
  }
}

class BrandBackground extends StatelessWidget {
  const BrandBackground({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
            colors: [Color(0xFFF8F3E3), Color(0xFFF1EDDF), Color(0xFFE7E5D8)],
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter),
      ),
      child: Stack(children: [
        Positioned(
            top: -70,
            right: -45,
            child: _Blob(size: 180, color: kGold.withValues(alpha: .13))),
        Positioned(
            bottom: -80,
            left: -60,
            child: _Blob(size: 210, color: kTangerine.withValues(alpha: .11))),
        child,
      ]),
    );
  }
}

class _Blob extends StatelessWidget {
  const _Blob({required this.size, required this.color});
  final double size;
  final Color color;
  @override
  Widget build(BuildContext context) => Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle));
}

BoxDecoration brandCardDecoration({double radius = 26}) => BoxDecoration(
      color: kCard,
      borderRadius: BorderRadius.circular(radius),
      border: Border.all(color: kLine, width: 1.4),
      boxShadow: const [
        BoxShadow(
            color: Color(0x18312720), blurRadius: 26, offset: Offset(0, 14)),
        BoxShadow(color: Color(0x0D312720), blurRadius: 4, offset: Offset(0, 2))
      ],
    );

/// 좌측 정렬 브랜드 타이틀. 여러 화면에서 공통으로 사용한다.
/// assets/brand/bapdaeri_logo.png를 원본 비율로 표시한다.
class BrandTitle extends StatelessWidget {
  const BrandTitle(
      {super.key, this.height = 40, this.alignment = Alignment.centerLeft});
  final double height;
  final AlignmentGeometry alignment;

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: alignment,
      child: Image.asset(
        'assets/brand/bapdaeri_logo.png',
        height: height,
        fit: BoxFit.contain,
        errorBuilder: (context, error, stackTrace) => Text(
          '밥대리',
          style: TextStyle(
              fontSize: height * 0.66,
              fontWeight: FontWeight.w900,
              color: kCocoa,
              letterSpacing: -1),
        ),
      ),
    );
  }
}

class SproutMark extends StatelessWidget {
  const SproutMark({super.key, this.size = 72, this.light = false});
  final double size;
  final bool light;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: _SproutPainter(
          leaf: light ? Colors.white : kTangerine,
          leafDark: light ? const Color(0xFFEAFBF0) : kMint,
          stem: light ? Colors.white : kCocoa,
        ),
      ),
    );
  }
}

class _SproutPainter extends CustomPainter {
  _SproutPainter(
      {required this.leaf, required this.leafDark, required this.stem});
  final Color leaf;
  final Color leafDark;
  final Color stem;

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width;
    final h = size.height;

    // 줄기: 아래에서 위로 살짝 뻗는 새싹 대
    final stemPaint = Paint()
      ..color = stem
      ..style = PaintingStyle.stroke
      ..strokeWidth = w * .085
      ..strokeCap = StrokeCap.round;
    final stemPath = Path()
      ..moveTo(w * .5, h * .93)
      ..quadraticBezierTo(w * .5, h * .62, w * .5, h * .40);
    canvas.drawPath(stemPath, stemPaint);

    // 오른쪽 잎 (짙은 톤)
    final rightLeaf = Paint()
      ..color = leafDark
      ..style = PaintingStyle.fill;
    final right = Path()
      ..moveTo(w * .5, h * .52)
      ..cubicTo(w * .75, h * .52, w * .97, h * .30, w * .90, h * .06)
      ..cubicTo(w * .66, h * .06, w * .50, h * .27, w * .5, h * .52)
      ..close();
    canvas.drawPath(right, rightLeaf);

    // 왼쪽 잎 (밝은 톤, 위에)
    final leftLeaf = Paint()
      ..color = leaf
      ..style = PaintingStyle.fill;
    final left = Path()
      ..moveTo(w * .5, h * .54)
      ..cubicTo(w * .25, h * .54, w * .03, h * .32, w * .10, h * .08)
      ..cubicTo(w * .34, h * .08, w * .50, h * .29, w * .5, h * .54)
      ..close();
    canvas.drawPath(left, leftLeaf);
  }

  @override
  bool shouldRepaint(covariant _SproutPainter old) =>
      old.leaf != leaf || old.leafDark != leafDark || old.stem != stem;
}

class BrandPanel extends StatelessWidget {
  const BrandPanel({super.key, required this.children});
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Container(
      padding: const EdgeInsets.all(20),
      decoration: brandCardDecoration(),
      child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch, children: children));
}

enum NoticeKind { error, success }

class BrandNotice extends StatelessWidget {
  const BrandNotice({super.key, required this.text, required this.kind});
  final String text;
  final NoticeKind kind;
  @override
  Widget build(BuildContext context) {
    final isError = kind == NoticeKind.error;
    return Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.all(13),
      decoration: BoxDecoration(
          color: isError ? const Color(0xFFFFE8E0) : const Color(0xFFE7F8EE),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
              color:
                  isError ? const Color(0xFFFFB49A) : const Color(0xFFB9E9CC))),
      child: Text(text,
          style: TextStyle(
              color: isError ? const Color(0xFFB42318) : kOrange,
              fontWeight: FontWeight.w800)),
    );
  }
}

class MiniSnackRow extends StatelessWidget {
  const MiniSnackRow({super.key});
  @override
  Widget build(BuildContext context) {
    return const Row(children: [
      _EmojiChip(emoji: '🥗', label: '샐러드'),
      SizedBox(width: 8),
      _EmojiChip(emoji: '🍱', label: '점심'),
      SizedBox(width: 8),
      _EmojiChip(emoji: '☕', label: '카페'),
    ]);
  }
}

class _EmojiChip extends StatelessWidget {
  const _EmojiChip({required this.emoji, required this.label});
  final String emoji;
  final String label;
  @override
  Widget build(BuildContext context) => Expanded(
      child: Container(
          padding: const EdgeInsets.symmetric(vertical: 12),
          decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: kLine)),
          child: Column(children: [
            Text(emoji, style: const TextStyle(fontSize: 24)),
            const SizedBox(height: 4),
            Text(label,
                style:
                    const TextStyle(fontWeight: FontWeight.w900, color: kCocoa))
          ])));
}

class _QuickAction extends StatelessWidget {
  const _QuickAction(
      {required this.icon,
      required this.label,
      required this.color,
      required this.onTap});
  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(24),
      child: Container(
          padding: const EdgeInsets.all(18),
          decoration: brandCardDecoration(radius: 24),
          child: Column(children: [
            Icon(icon, color: color, size: 34),
            const SizedBox(height: 8),
            Text(label,
                style:
                    const TextStyle(fontWeight: FontWeight.w900, fontSize: 16))
          ])));
}

class SectionHeader extends StatelessWidget {
  const SectionHeader({super.key, required this.title, required this.action});
  final String title;
  final String action;
  @override
  Widget build(BuildContext context) =>
      Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        Text(title,
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900)),
        if (action.isNotEmpty)
          Text(action,
              style:
                  const TextStyle(color: kOrange, fontWeight: FontWeight.w900)),
      ]);
}

class _EmptyHistoryCard extends StatelessWidget {
  const _EmptyHistoryCard();

  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(18),
        decoration: brandCardDecoration(radius: 22),
        child: const Row(children: [
          Icon(Icons.receipt_long_outlined, color: kOrange, size: 30),
          SizedBox(width: 12),
          Expanded(
              child: Text('이용내역이 없어요.',
                  style: TextStyle(
                      fontWeight: FontWeight.w900, color: Color(0xFF5C7A66)))),
        ]),
      );
}

class _HistoryTile extends StatelessWidget {
  const _HistoryTile(
      {required this.title,
      required this.meta,
      required this.price,
      required this.emoji});
  final String title;
  final String meta;
  final String price;
  final String emoji;
  @override
  Widget build(BuildContext context) => Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: brandCardDecoration(radius: 22),
      child: Row(children: [
        Text(emoji, style: const TextStyle(fontSize: 30)),
        const SizedBox(width: 12),
        Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: const TextStyle(fontWeight: FontWeight.w900)),
          Text(meta,
              style: const TextStyle(
                  color: Color(0xFF5C7A66), fontWeight: FontWeight.w700))
        ])),
        Text(price,
            style: const TextStyle(fontWeight: FontWeight.w900, color: kCocoa))
      ]));
}

/// Poster lettering in Pretendard Black. The font file holds only the poster's
/// own letters (assets/fonts/PretendardPoster-Black.otf): do not use it for
/// other text.
class _PosterText extends StatelessWidget {
  const _PosterText(this.text,
      {required this.fontSize,
      required this.height,
      this.letterSpacing = 0,
      this.wordSpacing = 0});
  final String text;
  final double fontSize;
  final double height;
  final double letterSpacing;
  final double wordSpacing;

  @override
  Widget build(BuildContext context) => Text(text,
      // The system text size must not change a poster: it is laid out to fit.
      textScaler: TextScaler.noScaling,
      style: TextStyle(
          fontFamily: 'PretendardPoster',
          fontFamilyFallback: const ['Pretendard'],
          color: BrandLoadingScreen.ink,
          fontSize: fontSize,
          height: height,
          letterSpacing: letterSpacing,
          wordSpacing: wordSpacing,
          fontWeight: FontWeight.w900));
}

/// The first screen while the app starts: the brand's yellow poster.
class BrandLoadingScreen extends StatelessWidget {
  const BrandLoadingScreen({super.key});

  static const yellow = Color(0xFFFDE403);
  static const ink = Color(0xFF111111);

  @override
  Widget build(BuildContext context) => AnnotatedRegion<SystemUiOverlayStyle>(
        // Dark status-bar icons on the yellow ground.
        value: SystemUiOverlayStyle.dark.copyWith(
          statusBarColor: Colors.transparent,
          systemNavigationBarColor: yellow,
          systemNavigationBarIconBrightness: Brightness.dark,
        ),
        child: Scaffold(
          key: const Key('brand-loading-screen'),
          backgroundColor: yellow,
          body: SafeArea(
            child: LayoutBuilder(builder: (context, box) {
              final width = box.maxWidth;
              // Sizes and places are fractions of the screen, measured from the
              // poster artwork.
              final side = width * 0.072;
              return Padding(
                padding: EdgeInsets.fromLTRB(side, 0, width * 0.03, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(height: box.maxHeight * 0.105),
                    // The logo file has an empty margin: pull its ink to the edge line.
                    Transform.translate(
                      offset: Offset(-width * 0.02, 0),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Image.asset(
                        'assets/brand/bapdaeri_logo.png',
                        key: const Key('splash-logo'),
                        height: width * 0.155,
                        fit: BoxFit.contain,
                      ),
                      SizedBox(width: width * 0.012),
                      _PosterText('밥대리',
                          fontSize: width * 0.114,
                          height: 1,
                          letterSpacing: -width * 0.003),
                    ])),
                    SizedBox(height: box.maxHeight * 0.035),
                    // The widest line decides the size: it always fits the screen.
                    SizedBox(
                      width: width * 0.876,
                      child: const FittedBox(
                        key: Key('splash-headline'),
                        fit: BoxFit.fitWidth,
                        alignment: Alignment.topLeft,
                        child: _PosterText('식사 결제,\nQR 한 번이면\n끝!',
                            fontSize: 60, height: 1.09, letterSpacing: -0.5, wordSpacing: -5),
                      ),
                    ),
                    Image.asset('assets/brand/splash_stroke.png',
                        width: width * 0.35,
                        height: width * 0.35 * 105 / 600,
                        fit: BoxFit.contain),
                    // Whatever height is left: the picture never covers the words.
                    Expanded(
                      child: Stack(children: [
                        Positioned.fill(
                          child: Padding(
                            padding: EdgeInsets.only(
                                right: width * 0.045,
                                top: box.maxHeight * 0.02,
                                bottom: box.maxHeight * 0.058),
                            child: Align(
                              alignment: Alignment.bottomRight,
                              child: ConstrainedBox(
                                constraints:
                                    BoxConstraints(maxWidth: width * 0.62),
                                // Sized before the picture loads.
                                child: AspectRatio(
                                  key: const Key('splash-mascot'),
                                  aspectRatio: 1000 / 1020,
                                  child: Image.asset(
                                      'assets/brand/splash_bowl.png',
                                      fit: BoxFit.contain),
                                ),
                              ),
                            ),
                          ),
                        ),
                        // Small sign that the app is working (not in the poster).
                        Positioned(
                          left: 0,
                          bottom: box.maxHeight * 0.05,
                          child: const SizedBox.square(
                            dimension: 22,
                            child: CircularProgressIndicator(
                              key: Key('splash-spinner'),
                              color: ink,
                              backgroundColor: Color(0x22111111),
                              strokeWidth: 2.5,
                            ),
                          ),
                        ),
                      ]),
                    ),
                  ],
                ),
              );
            }),
          ),
        ),
      );
}
