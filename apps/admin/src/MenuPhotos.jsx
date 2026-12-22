import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Maximize2, X } from 'lucide-react';
import './menuPhotos.css';

// A row of photos, one visible at a time, moved by swiping (touch) or the arrows (mouse, keyboard).
function useStrip(count, start = 0) {
  const ref = useRef(null);
  const [index, setShown] = useState(Math.min(start, Math.max(0, count - 1)));
  // The photo showing right now, readable from a key handler that was attached a render ago.
  const latest = useRef(index);
  const setIndex = (value) => { latest.current = value; setShown(value); };
  // While an arrow press is still sliding, the photo it is heading for is the current one:
  // the positions passed on the way must not flicker through the counter.
  const heading = useRef(null);
  const settle = () => { heading.current = null; };
  const go = (next, smooth = true) => {
    const strip = ref.current;
    if (!strip) return;
    const target = Math.max(0, Math.min(count - 1, next));
    heading.current = smooth ? target : null;
    strip.scrollTo({ left: target * strip.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
    setIndex(target);
  };
  const onScroll = () => {
    const strip = ref.current;
    if (!strip || !strip.clientWidth) return;
    const now = Math.round(strip.scrollLeft / strip.clientWidth);
    if (heading.current !== null) { if (now === heading.current) settle(); return; }
    if (now !== latest.current && now >= 0 && now < count) setIndex(now);
  };
  // A finger or the wheel takes over from a slide that is still running.
  const handlers = { onScroll, onTouchStart: settle, onWheel: settle };
  return { ref, index, go, handlers, step: (by) => go(latest.current + by), now: () => latest.current };
}

function Dots({ count, index }) {
  return <div className="menu-photo-dots" aria-hidden="true">{Array.from({ length: count }, (_, i) => <i key={i} className={i === index ? 'on' : ''} />)}</div>;
}

function Photo({ src, alt }) {
  const [failed, setFailed] = useState(false);
  return failed
    ? <div className="menu-photo-missing">사진을 불러오지 못했어요</div>
    : <img src={src} alt={alt} draggable="false" onError={() => setFailed(true)} />;
}

/** Today's menu photos on a card: 4:3, swiped sideways. A click opens the whole photo. */
export function MenuPhotoCarousel({ urls, title = '오늘 뷔페 메뉴' }) {
  const strip = useStrip(urls.length);
  const [open, setOpen] = useState(false);
  if (!urls.length) return null;
  const many = urls.length > 1;
  return <div className="menu-photos" data-testid="menu-photos">
    <div className="menu-photo-frame">
      <div className="menu-photo-strip" ref={strip.ref} {...strip.handlers}>
        {urls.map((url, i) => <button type="button" className="menu-photo-slide" key={url} onClick={() => setOpen(true)}
          aria-label={many ? `${title} 사진 ${i + 1}/${urls.length} 크게 보기` : `${title} 사진 크게 보기`}><Photo src={url} alt="" /></button>)}
      </div>
      {many && <span className="menu-photo-count" data-testid="menu-photo-count">{strip.index + 1} / {urls.length}</span>}
      <span className="menu-photo-zoom" aria-hidden="true"><Maximize2 size={14} /></span>
      {many && strip.index > 0 && <button type="button" className="menu-photo-arrow prev" aria-label="이전 사진" onClick={() => strip.step(-1)}><ChevronLeft size={18} /></button>}
      {many && strip.index < urls.length - 1 && <button type="button" className="menu-photo-arrow next" aria-label="다음 사진" onClick={() => strip.step(1)}><ChevronRight size={18} /></button>}
    </div>
    {many && <Dots count={urls.length} index={strip.index} />}
    {open && <MenuPhotoViewer urls={urls} title={title} start={strip.index} onClose={(last) => { setOpen(false); strip.go(last, false); }} />}
  </div>;
}

/** Whole photos on black, never cropped. Swipe or arrows for the next one; ✕, Esc or the dark edge closes. */
export function MenuPhotoViewer({ urls, title = '오늘 뷔페 메뉴', start = 0, onClose }) {
  const strip = useStrip(urls.length, start);
  const closeRef = useRef(null);
  const many = urls.length > 1;
  const close = () => onClose(strip.now());
  // Open on the photo that was showing on the card.
  useLayoutEffect(() => { strip.go(start, false); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    // preventScroll: focusing the photo that was tapped must not pull the card back to it.
    return () => { document.body.style.overflow = overflow; previous?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
      else if (event.key === 'ArrowRight') strip.step(1);
      else if (event.key === 'ArrowLeft') strip.step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return createPortal(<div className="menu-photo-viewer" role="dialog" aria-modal="true" aria-label={`${title} 사진 크게 보기`} data-testid="menu-photo-viewer">
    <div className="menu-photo-viewer-top">
      <span data-testid="menu-photo-viewer-count">{many ? `${strip.index + 1} / ${urls.length}` : ''}</span>
      <button type="button" ref={closeRef} className="menu-photo-close" aria-label="닫기" onClick={close}><X size={22} /></button>
    </div>
    <div className="menu-photo-viewer-body">
      <div className="menu-photo-strip" ref={strip.ref} {...strip.handlers}>
        {urls.map((url, i) => <div className="menu-photo-slide" key={url} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
          <Photo src={url} alt={many ? `${title} 사진 ${i + 1}/${urls.length}` : `${title} 사진`} /></div>)}
      </div>
      {many && strip.index > 0 && <button type="button" className="menu-photo-arrow prev" aria-label="이전 사진" onClick={() => strip.step(-1)}><ChevronLeft size={22} /></button>}
      {many && strip.index < urls.length - 1 && <button type="button" className="menu-photo-arrow next" aria-label="다음 사진" onClick={() => strip.step(1)}><ChevronRight size={22} /></button>}
    </div>
    <p className="menu-photo-viewer-title">{title}</p>
    {many && <p className="menu-photo-viewer-hint">좌우로 넘겨 보세요</p>}
    {many && <Dots count={urls.length} index={strip.index} />}
  </div>, document.body);
}
