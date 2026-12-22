import 'package:flutter/material.dart';

import '../theme/app_colors.dart';

/// Turns a photo address into something an [Image] can show. Tests pass their own.
typedef MenuPhotoProvider = ImageProvider Function(String url);

ImageProvider _network(String url) => NetworkImage(url);

/// How photos are loaded when a widget is not given its own provider. Tests replace it.
MenuPhotoProvider defaultMenuPhotoProvider = _network;

/// The addresses worth showing: trimmed, non-empty, no repeats, at most [maxMenuPhotos].
List<String> menuPhotoUrls(Iterable<dynamic>? urls, {String? fallback}) {
  final out = <String>[];
  for (final url in [...?urls, fallback]) {
    final text = url is String ? url.trim() : '';
    if (text.isNotEmpty && !out.contains(text)) out.add(text);
  }
  return out.length > maxMenuPhotos ? out.sublist(0, maxMenuPhotos) : out;
}

const maxMenuPhotos = 5;

/// Photos of today's buffet menu on the home card: 4:3, one at a time, swiped sideways.
/// A tap opens [MenuPhotoViewer] on the photo that is showing.
class MenuPhotoCarousel extends StatefulWidget {
  const MenuPhotoCarousel(
      {super.key,
      required this.urls,
      this.title = '오늘 뷔페 메뉴',
      this.provider});
  final List<String> urls;
  final String title;
  final MenuPhotoProvider? provider;
  MenuPhotoProvider get _load => provider ?? defaultMenuPhotoProvider;

  @override
  State<MenuPhotoCarousel> createState() => _MenuPhotoCarouselState();
}

class _MenuPhotoCarouselState extends State<MenuPhotoCarousel> {
  final _pages = PageController();
  int _index = 0;

  @override
  void didUpdateWidget(MenuPhotoCarousel old) {
    super.didUpdateWidget(old);
    // The menu was reloaded with fewer photos: do not stay on a page that is gone.
    if (_index >= widget.urls.length) {
      _index = 0;
      if (_pages.hasClients) _pages.jumpToPage(0);
    }
  }

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  Future<void> _open() async {
    final last = await showMenuPhotoViewer(context,
        urls: widget.urls,
        initialIndex: _index,
        title: widget.title,
        provider: widget.provider);
    // Come back to the photo the viewer ended on.
    if (!mounted || last == null || last == _index) return;
    if (last < widget.urls.length && _pages.hasClients) _pages.jumpToPage(last);
  }

  @override
  Widget build(BuildContext context) {
    final many = widget.urls.length > 1;
    return Column(mainAxisSize: MainAxisSize.min, children: [
      ClipRRect(
        borderRadius: BorderRadius.circular(14),
        child: AspectRatio(
          aspectRatio: 4 / 3,
          child: Stack(fit: StackFit.expand, children: [
            Semantics(
              button: true,
              label: many
                  ? '${widget.title} 사진 ${_index + 1}/${widget.urls.length}, 눌러서 크게 보기'
                  : '${widget.title} 사진, 눌러서 크게 보기',
              child: GestureDetector(
                key: const ValueKey('menu-photo-open'),
                behavior: HitTestBehavior.opaque,
                onTap: _open,
                child: PageView.builder(
                  key: const ValueKey('menu-photo-pages'),
                  controller: _pages,
                  itemCount: widget.urls.length,
                  onPageChanged: (i) => setState(() => _index = i),
                  itemBuilder: (_, i) => Image(
                    image: widget._load(widget.urls[i]),
                    fit: BoxFit.cover,
                    gaplessPlayback: true,
                    loadingBuilder: (_, child, progress) => progress == null
                        ? child
                        : ColoredBox(color: AppColors.cardHi),
                    errorBuilder: (_, __, ___) => _PhotoMissing(
                        background: AppColors.cardHi, color: AppColors.fg2),
                  ),
                ),
              ),
            ),
            if (many)
              Positioned(
                right: 10,
                top: 10,
                child: IgnorePointer(
                  child: _Pill(
                      key: const ValueKey('menu-photo-count'),
                      text: '${_index + 1} / ${widget.urls.length}'),
                ),
              ),
            const Positioned(
              right: 10,
              bottom: 10,
              child: IgnorePointer(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                      color: Color(0x8C000000), shape: BoxShape.circle),
                  child: SizedBox(
                      width: 30,
                      height: 30,
                      child: Icon(Icons.open_in_full_rounded,
                          size: 15, color: Colors.white)),
                ),
              ),
            ),
          ]),
        ),
      ),
      if (many) ...[
        const SizedBox(height: 10),
        _Dots(
            count: widget.urls.length,
            index: _index,
            on: AppColors.fg,
            off: AppColors.fg2.withValues(alpha: 0.35)),
      ],
    ]);
  }
}

/// Opens the full-screen viewer. Completes with the index it was closed on.
Future<int?> showMenuPhotoViewer(BuildContext context,
        {required List<String> urls,
        int initialIndex = 0,
        String title = '오늘 뷔페 메뉴',
        MenuPhotoProvider? provider}) =>
    Navigator.of(context, rootNavigator: true).push<int>(PageRouteBuilder<int>(
      opaque: false,
      barrierColor: Colors.black,
      transitionDuration: const Duration(milliseconds: 180),
      reverseTransitionDuration: const Duration(milliseconds: 140),
      pageBuilder: (_, __, ___) => MenuPhotoViewer(
          urls: urls,
          initialIndex: initialIndex,
          title: title,
          provider: provider),
      transitionsBuilder: (_, animation, __, child) =>
          FadeTransition(opacity: animation, child: child),
    ));

/// Full-screen photos on black: the whole photo, never cropped. Swipe sideways for the next one,
/// pinch (or double tap) to zoom, ✕ / back / swipe down to close.
class MenuPhotoViewer extends StatefulWidget {
  const MenuPhotoViewer(
      {super.key,
      required this.urls,
      this.initialIndex = 0,
      this.title = '오늘 뷔페 메뉴',
      this.provider});
  final List<String> urls;
  final int initialIndex;
  final String title;
  final MenuPhotoProvider? provider;
  MenuPhotoProvider get _load => provider ?? defaultMenuPhotoProvider;

  @override
  State<MenuPhotoViewer> createState() => _MenuPhotoViewerState();
}

class _MenuPhotoViewerState extends State<MenuPhotoViewer> {
  late int _index = widget.initialIndex.clamp(0, widget.urls.length - 1);
  late final _pages = PageController(initialPage: _index);
  late final _zoom =
      List.generate(widget.urls.length, (_) => TransformationController());
  bool _zoomed = false;

  @override
  void dispose() {
    _pages.dispose();
    for (final controller in _zoom) {
      controller.dispose();
    }
    super.dispose();
  }

  void _close() => Navigator.of(context).pop(_index);

  void _zoomChanged(int i) {
    final zoomed = _zoom[i].value.getMaxScaleOnAxis() > 1.01;
    if (zoomed != _zoomed) setState(() => _zoomed = zoomed);
  }

  void _toggleZoom(int i, Offset at) {
    if (_zoom[i].value.getMaxScaleOnAxis() > 1.01) {
      _zoom[i].value = Matrix4.identity();
    } else {
      const scale = 2.5;
      _zoom[i].value = Matrix4.identity()
        ..translateByDouble(
            -at.dx * (scale - 1), -at.dy * (scale - 1), 0, 1)
        ..scaleByDouble(scale, scale, 1, 1);
    }
    _zoomChanged(i);
  }

  @override
  Widget build(BuildContext context) {
    final many = widget.urls.length > 1;
    return PopScope<int>(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: Scaffold(
        key: const ValueKey('menu-photo-viewer'),
        backgroundColor: Colors.black,
        body: SafeArea(
          child: Column(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 6, 12, 6),
              child: Row(children: [
                Text(many ? '${_index + 1} / ${widget.urls.length}' : '',
                    key: const ValueKey('menu-photo-viewer-count'),
                    style: const TextStyle(
                        color: Colors.white,
                        fontSize: 15,
                        fontWeight: FontWeight.w700)),
                const Spacer(),
                Material(
                  color: const Color(0x29FFFFFF),
                  shape: const CircleBorder(),
                  child: IconButton(
                    key: const ValueKey('menu-photo-close'),
                    tooltip: '닫기',
                    onPressed: _close,
                    icon: const Icon(Icons.close_rounded, color: Colors.white),
                  ),
                ),
              ]),
            ),
            Expanded(
              // Swiping down closes, but only while the photo is at its normal size.
              child: Dismissible(
                key: const ValueKey('menu-photo-dismiss'),
                direction:
                    _zoomed ? DismissDirection.none : DismissDirection.down,
                dismissThresholds: const {DismissDirection.down: 0.18},
                onDismissed: (_) => _close(),
                child: PageView.builder(
                  key: const ValueKey('menu-photo-viewer-pages'),
                  controller: _pages,
                  // While zoomed, a sideways drag moves around the photo instead of changing it.
                  physics: _zoomed
                      ? const NeverScrollableScrollPhysics()
                      : const PageScrollPhysics(),
                  itemCount: widget.urls.length,
                  onPageChanged: (i) {
                    _zoom[_index].value = Matrix4.identity();
                    setState(() {
                      _index = i;
                      _zoomed = false;
                    });
                  },
                  itemBuilder: (_, i) => GestureDetector(
                    onDoubleTapDown: (details) =>
                        _toggleZoom(i, details.localPosition),
                    onDoubleTap: () {},
                    child: InteractiveViewer(
                      transformationController: _zoom[i],
                      minScale: 1,
                      maxScale: 4,
                      panEnabled: _zoomed,
                      onInteractionUpdate: (_) => _zoomChanged(i),
                      onInteractionEnd: (_) => _zoomChanged(i),
                      child: SizedBox.expand(
                        child: Image(
                          image: widget._load(widget.urls[i]),
                          fit: BoxFit.contain,
                          gaplessPlayback: true,
                          loadingBuilder: (_, child, progress) =>
                              progress == null
                                  ? child
                                  : const Center(
                                      child: SizedBox(
                                          width: 26,
                                          height: 26,
                                          child: CircularProgressIndicator(
                                              strokeWidth: 2.4,
                                              color: Colors.white54))),
                          errorBuilder: (_, __, ___) => const _PhotoMissing(
                              background: Colors.black,
                              color: Color(0xFFA7A39C)),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 10, 20, 4),
              child: Text(widget.title,
                  textAlign: TextAlign.center,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                      color: Colors.white,
                      fontSize: 15,
                      fontWeight: FontWeight.w700)),
            ),
            Text(many ? '좌우로 넘겨 보세요 · 두 손가락으로 확대' : '두 손가락으로 확대',
                style: const TextStyle(color: Color(0xFFA7A39C), fontSize: 12)),
            const SizedBox(height: 10),
            if (many)
              _Dots(
                  count: widget.urls.length,
                  index: _index,
                  on: Colors.white,
                  off: const Color(0xFF4A4742)),
            const SizedBox(height: 16),
          ]),
        ),
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({super.key, required this.text});
  final String text;
  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: BoxDecoration(
            color: const Color(0x8C000000),
            borderRadius: BorderRadius.circular(999)),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
          child: Text(text,
              style: const TextStyle(
                  color: Colors.white,
                  fontSize: 12,
                  fontWeight: FontWeight.w700)),
        ),
      );
}

class _Dots extends StatelessWidget {
  const _Dots(
      {required this.count,
      required this.index,
      required this.on,
      required this.off});
  final int count;
  final int index;
  final Color on;
  final Color off;
  @override
  Widget build(BuildContext context) => ExcludeSemantics(
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          for (var i = 0; i < count; i++)
            AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              margin: const EdgeInsets.symmetric(horizontal: 3),
              width: i == index ? 16 : 6,
              height: 6,
              decoration: BoxDecoration(
                  color: i == index ? on : off,
                  borderRadius: BorderRadius.circular(3)),
            ),
        ]),
      );
}

class _PhotoMissing extends StatelessWidget {
  const _PhotoMissing({required this.background, required this.color});
  final Color background;
  final Color color;
  @override
  Widget build(BuildContext context) => ColoredBox(
        color: background,
        child: Center(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.image_not_supported_outlined, color: color, size: 28),
            const SizedBox(height: 6),
            Text('사진을 불러오지 못했어요',
                style: TextStyle(
                    color: color, fontSize: 12, fontWeight: FontWeight.w700)),
          ]),
        ),
      );
}
