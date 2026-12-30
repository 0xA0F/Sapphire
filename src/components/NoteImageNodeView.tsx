import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Maximize2, Paintbrush, PenTool, RotateCcw } from 'lucide-react';
import type { NoteImageCallbacks } from '../editor/extensions';

const VIEWPORT_MARGIN_PX = 900;
const MAX_BOX_CACHE = 600;

interface MeasuredBox {
  w: number;
  h: number;
}

const measuredBoxCache = new Map<string, MeasuredBox>();

function rememberBox(key: string, box: MeasuredBox) {
  if (!key || box.w < 16 || box.h < 16) return;
  if (measuredBoxCache.has(key)) measuredBoxCache.delete(key);
  measuredBoxCache.set(key, box);
  if (measuredBoxCache.size > MAX_BOX_CACHE) {
    const oldest = measuredBoxCache.keys().next().value;
    if (oldest !== undefined) measuredBoxCache.delete(oldest);
  }
}

function getSizeClassFromRoot(scrollEl: Element | null): string {
  if (!scrollEl) return 'medium';
  if (scrollEl.classList.contains('img-size-small')) return 'small';
  if (scrollEl.classList.contains('img-size-large')) return 'large';
  return 'medium';
}

type IntersectCallback = (inView: boolean, rootRect: DOMRectReadOnly | null) => void;

interface SharedObserverEntry {
  observer: IntersectionObserver;
  targets: Map<Element, IntersectCallback>;
}

const sharedObservers = new WeakMap<Element, SharedObserverEntry>();

function observeInRoot(root: Element, target: Element, cb: IntersectCallback): () => void {
  let entry = sharedObservers.get(root);
  if (!entry) {
    const targets = new Map<Element, IntersectCallback>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const item of entries) {
          const handler = targets.get(item.target);
          if (handler) handler(item.isIntersecting, item.rootBounds);
        }
      },
      {
        root,
        rootMargin: `${VIEWPORT_MARGIN_PX}px 0px ${VIEWPORT_MARGIN_PX}px 0px`,
        threshold: 0,
      }
    );
    entry = { observer, targets };
    sharedObservers.set(root, entry);
  }

  entry.targets.set(target, cb);
  entry.observer.observe(target);

  return () => {
    const current = sharedObservers.get(root);
    if (!current) return;
    current.observer.unobserve(target);
    current.targets.delete(target);
    if (current.targets.size === 0) {
      current.observer.disconnect();
      sharedObservers.delete(root);
    }
  };
}

export const NoteImageNodeView: React.FC<NodeViewProps> = ({
  node,
  selected,
  updateAttributes,
  getPos,
  extension,
}) => {
  const { src, alt, noteImg, drawingId, customWidth } = node.attrs;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const probeRef = useRef<HTMLSpanElement | null>(null);
  const scrollRootRef = useRef<Element | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const callbacks: NoteImageCallbacks | undefined = extension.options?.callbacks;

  const isDrawing = Boolean(drawingId);
  const [inViewport, setInViewport] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [sizeClass, setSizeClass] = useState('medium');
  const [boxState, setBoxState] = useState<(MeasuredBox & { key: string }) | null>(null);

  const cacheKey = `${src || ''}|${customWidth || ''}|${sizeClass}`;
  const cacheKeyRef = useRef(cacheKey);
  cacheKeyRef.current = cacheKey;

  const recordCurrentSize = useCallback(() => {
    const imgEl = imgRef.current;
    if (!imgEl) return;
    const rect = imgEl.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) return;
    const next = {
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    };
    const key = cacheKeyRef.current;
    rememberBox(key, next);
    setBoxState((prev) =>
      prev && prev.key === key && prev.w === next.w && prev.h === next.h
        ? prev
        : { ...next, key }
    );
  }, []);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const onBeforePrint = () => setIsPrinting(true);
    const onAfterPrint = () => setIsPrinting(false);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, []);

  useLayoutEffect(() => {
    const wrapEl = probeRef.current?.parentElement || null;
    if (!wrapEl) {
      setInViewport(true);
      return;
    }

    const scrollEl = wrapEl.closest('.editor-scroll');
    scrollRootRef.current = scrollEl;
    setSizeClass(getSizeClassFromRoot(scrollEl));

    if (!scrollEl || typeof IntersectionObserver === 'undefined') {
      setInViewport(true);
      return;
    }

    // Synchronous initial visibility check so above-the-fold images mount on the very first frame (zero flicker)
    const rootRect = scrollEl.getBoundingClientRect();
    const wrapRect = wrapEl.getBoundingClientRect();
    if (rootRect.width > 0 && rootRect.height > 0) {
      const visibleNow =
        wrapRect.bottom >= rootRect.top - VIEWPORT_MARGIN_PX &&
        wrapRect.top <= rootRect.bottom + VIEWPORT_MARGIN_PX;
      setInViewport(visibleNow);
    } else {
      setInViewport(false);
    }

    const unobserve = observeInRoot(scrollEl, wrapEl, (isInView) => {
      setSizeClass(getSizeClassFromRoot(scrollEl));
      if (!isInView) {
        recordCurrentSize();
      }
      setInViewport(isInView);
    });

    return unobserve;
  }, [recordCurrentSize]);

  const shouldRenderImg = inViewport || selected || isResizing || isPrinting;

  const getSafePos = () => (typeof getPos === 'function' ? getPos() : undefined);

  const openLightboxNow = () => {
    callbacks?.onOpenLightbox(src, { pos: getSafePos(), noteImg, drawingId, alt });
  };

  const handleOpenLightbox = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    openLightboxNow();
  };

  const handleEditOrAnnotate = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    callbacks?.onEditOrAnnotate({ pos: getSafePos(), src, noteImg, drawingId, alt });
  };

  const handleImageClick = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    // Debounce single-click so double-clicking a drawing jumps straight to BrushModal without flashing Lightbox
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      openLightboxNow();
    }, 220);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    if (isDrawing) {
      callbacks?.onEditOrAnnotate({ pos: getSafePos(), src, noteImg, drawingId, alt });
    } else {
      openLightboxNow();
    }
  };

  const handleResetWidth = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    updateAttributes({ customWidth: null });
  };

  const handleStartResize = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = imgRef.current?.getBoundingClientRect().width || Number(customWidth) || 320;
    setIsResizing(true);

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(96, Math.min(1400, Math.round(startW + (ev.clientX - startX))));
      updateAttributes({ customWidth: next });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      requestAnimationFrame(() => {
        recordCurrentSize();
        setIsResizing(false);
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleImgLoad = () => {
    setSizeClass(getSizeClassFromRoot(scrollRootRef.current));
    recordCurrentSize();
  };

  const cachedBox =
    boxState && boxState.key === cacheKey ? boxState : measuredBoxCache.get(cacheKey);
  const renderedWidth =
    (cachedBox ? cachedBox.w : undefined) ||
    (customWidth ? Number(customWidth) : undefined) ||
    (imgRef.current?.getBoundingClientRect().width || 0);
  const isCompactThumb = renderedWidth > 0 && renderedWidth < 210;
  const isTinyThumb = renderedWidth > 0 && renderedWidth < 130;

  const placeholderStyle: React.CSSProperties = cachedBox
    ? { width: `${cachedBox.w}px`, height: `${cachedBox.h}px`, maxWidth: '100%' }
    : customWidth
      ? { width: '100%', height: `${Math.max(120, Math.round(Number(customWidth) * 0.62))}px` }
      : {};

  const wrapStyle: React.CSSProperties = customWidth
    ? { width: `min(100%, ${customWidth}px)` }
    : {};

  return (
    <NodeViewWrapper
      as="span"
      className={`note-img-wrap${selected ? ' is-selected' : ''}${customWidth ? ' has-custom-width' : ''}${isDrawing ? ' is-drawing' : ''}${isCompactThumb ? ' is-compact-thumb' : ''}${isTinyThumb ? ' is-tiny-thumb' : ''}`}
      style={wrapStyle}
      data-drag-handle
      contentEditable={false}
    >
      <span ref={probeRef} style={{ display: 'none' }} aria-hidden="true" />
      {shouldRenderImg ? (
        <img
          ref={imgRef}
          src={src}
          alt={alt || (isDrawing ? '绘图' : '图片')}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={handleImgLoad}
          onClick={handleImageClick}
          onDoubleClick={handleDoubleClick}
        />
      ) : (
        <span
          className="note-img-placeholder"
          data-virtualized="true"
          style={placeholderStyle}
          role="img"
          aria-label={alt || (isDrawing ? '绘图' : '图片')}
          onClick={handleImageClick}
          onDoubleClick={handleDoubleClick}
        />
      )}

      {isDrawing && (
        <span className="note-img-badge" title="可双击编辑的矢量绘图">
          画板
        </span>
      )}

      <span className="note-img-actions">
        <button
          type="button"
          className="note-img-btn"
          title="放大查看"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleOpenLightbox}
        >
          <Maximize2 size={13} />
        </button>
        <button
          type="button"
          className="note-img-btn is-primary"
          title={isDrawing ? '重新打开画板编辑每一笔' : '在截图上用画笔标注'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleEditOrAnnotate}
        >
          {isDrawing ? <Paintbrush size={13} /> : <PenTool size={13} />}
          <span className="note-img-btn-label">{isDrawing ? '编辑绘图' : '标注'}</span>
        </button>
        {customWidth ? (
          <button
            type="button"
            className="note-img-btn"
            title="还原为全局三档尺寸"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleResetWidth}
          >
            <RotateCcw size={13} />
          </button>
        ) : null}
      </span>

      <span
        className="note-img-resize"
        title="拖拽调整此图大小"
        onMouseDown={handleStartResize}
      />
    </NodeViewWrapper>
  );
};
