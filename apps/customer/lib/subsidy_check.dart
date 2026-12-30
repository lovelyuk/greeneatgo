import 'dart:async';

import 'package:shared_preferences/shared_preferences.dart';

/// Does this employee's company subsidize vouchers? It decides which vouchers the home card and
/// the QR tab count, so a failed question must never be kept as "no".
///
/// A failure is asked again a few times. After that the last answer stands: from this session, else
/// the one this phone remembers. With neither, [load] throws and the screen shows a dash.
class SubsidyCheck {
  SubsidyCheck({
    required this.ask,
    required this.memoryKey,
    this.retryDelays = const [Duration(seconds: 1), Duration(seconds: 3)],
  });

  final Future<bool> Function() ask;

  /// One per account and company: another company's answer is never used.
  final String memoryKey;
  final List<Duration> retryDelays;

  bool? _known;
  Future<bool>? _running;

  /// The server's answer in this session; null while it has not answered.
  bool? get known => _known;

  /// Callers at the same time share one question.
  Future<bool> load() =>
      _running ??= _load().whenComplete(() => _running = null);

  Future<bool> _load() async {
    for (var attempt = 0;; attempt++) {
      try {
        final answer = await ask();
        _known = answer;
        unawaited(_remember(answer));
        return answer;
      } catch (_) {
        if (attempt < retryDelays.length) {
          await Future<void>.delayed(retryDelays[attempt]);
          continue;
        }
        final last = _known ?? await _remembered();
        if (last == null) rethrow;
        return last;
      }
    }
  }

  Future<void> _remember(bool answer) async {
    try {
      await (await SharedPreferences.getInstance()).setBool(memoryKey, answer);
    } catch (_) {}
  }

  Future<bool?> _remembered() async {
    try {
      return (await SharedPreferences.getInstance()).getBool(memoryKey);
    } catch (_) {
      return null;
    }
  }
}
