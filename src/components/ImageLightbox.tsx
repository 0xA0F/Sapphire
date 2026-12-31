import React, { useEffect, useRef, useState } from 'react';
import { X, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import { CanvasIcon } from './CanvasIcon';
import type { MediaViewportState } from '../types';

interface Props {
  src: string;
  alt?: string;
  isDrawing?: boolean;
  onClose: () => void;
  onAnnotate?: (viewport?: MediaViewportState) => void;
}

export const ImageLightbox: React.FC<Props> = ({
  src,
  alt,
  isDrawing,
  onClose,
  onAnnotate,
}) => {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [animateTransform, setAnimateTransform] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const scaleRef = useRef(scale);
  const offsetRef = useRef(offset);
  const onCloseRef = useRef(onClose);
  const animTimerRef = useRef<number | null>(null);
  scaleRef.current = scale;
  offsetRef.current = offset;
  onCloseRef.current = onClose;

  const triggerAnimate = () => {
    setAnimateTransform(true);
    if (animTimerRef.current !== null) window.clearTimeout(animTimerRef.current);
    animTimerRef.current = window.setTimeout(() => {
      animTimerRef.current = null;
      setAnimateTransform(false);
    }, 160);
  };

  useEffect(() => {
    return () => {
      if (animTimerRef.current !== null) window.clearTimeout(animTimerRef.current);
    };
  }, []);

  const dragRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    didDrag: false,
  });

  const resetView = () => {
    triggerAnimate();
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  // Only reset zoom/pan when the actual image `src` changes (never on parent re-renders!)
  useEffect(() => {
    scaleRef.current = 1;
    offsetRef.current = { x: 0, y: 0 };
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setAnimateTransform(false);
  }, [src]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      if (e.key === '+' || e.key === '=') {
        triggerAnimate();
        const next = Math.min(8, +(scaleRef.current * 1.2).toFixed(3));
        scaleRef.current = next;
        setScale(next);
      }
      if (e.key === '-') {
        triggerAnimate();
        const next = Math.max(0.25, +(scaleRef.current / 1.2).toFixed(3));
        scaleRef.current = next;
        setScale(next);
        if (next <= 1) {
          offsetRef.current = { x: 0, y: 0 };
          setOffset({ x: 0, y: 0 });
        }
      }
      if (e.key === '0') resetView();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Non-passive wheel listener for smooth cursor-centered zoom (trackpad pinch & pan friendly)
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (animTimerRef.current !== null) {
        window.clearTimeout(animTimerRef.current);
        animTimerRef.current = null;
      }
      setAnimateTransform(false);
      if (!e.ctrlKey && e.deltaMode === 0 && Math.abs(e.deltaX) > 0 && scaleRef.current > 1) {
        const nextO = {
          x: offsetRef.current.x - e.deltaX,
          y: offsetRef.current.y - e.deltaY,
        };
        offsetRef.current = nextO;
        setOffset(nextO);
        return;
      }
      const stageRect = stageEl.getBoundingClientRect();
      const mx = e.clientX - (stageRect.left + stageRect.width / 2);
      const my = e.clientY - (stageRect.top + stageRect.height / 2);
      const factor = e.ctrlKey
        ? Math.max(0.5, Math.min(2, Math.exp(-e.deltaY * 0.01)))
        : e.deltaMode === 0 && Math.abs(e.deltaY) < 40
          ? Math.max(0.85, Math.min(1.18, Math.exp(-e.deltaY * 0.004)))
          : e.deltaY < 0
            ? 1.12
            : 1 / 1.12;
      const prevS = scaleRef.current;
      const nextS = Math.max(0.25, Math.min(8, +(prevS * factor).toFixed(4)));
      const prevO = offsetRef.current;
      const ratio = nextS / prevS;
      const nextO = {
        x: mx - (mx - prevO.x) * ratio,
        y: my - (my - prevO.y) * ratio,
      };
      // Gently pull toward center only when zoomed out smaller than fit (avoids abrupt snap at 1.0)
      if (nextS <= 0.98 && e.deltaY > 0) {
        nextO.x *= 0.82;
        nextO.y *= 0.82;
      }
      scaleRef.current = nextS;
      offsetRef.current = nextO;
      setScale(nextS);
      setOffset(nextO);
    };
    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', onWheel);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      originX: offsetRef.current.x,
      originY: offsetRef.current.y,
      didDrag: false,
    };
    setIsDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.hypot(dx, dy) > 4) {
      dragRef.current.didDrag = true;
    }
    const nextO = {
      x: dragRef.current.originX + dx,
      y: dragRef.current.originY + dy,
    };
    offsetRef.current = nextO;
    setOffset(nextO);
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
    setIsDragging(false);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLImageElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (scaleRef.current > 1.05) {
      resetView();
    } else {
      triggerAnimate();
      scaleRef.current = 2;
      setScale(2);
    }
  };

  const handleAnnotateClick = () => {
    if (!onAnnotate) return;
    const rect = imgRef.current?.getBoundingClientRect();
    const viewport: MediaViewportState | undefined =
      rect && rect.width > 0 && rect.height > 0
        ? {
            visualRect: {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            },
            scale: scaleRef.current,
            offset: offsetRef.current,
            previewSrc: src,
          }
        : undefined;
    // Keep Lightbox mounted underneath until BrushModal signals onReady (zero flash!)
    onAnnotate(viewport);
  };

  return (
    <div
      className="lightbox-overlay"
      onClick={() => {
        if (dragRef.current.didDrag) {
          dragRef.current.didDrag = false;
          return;
        }
        onClose();
      }}
    >
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <span className="lightbox-title">
          {alt || (isDrawing ? '矢量绘图' : '图片预览')}
        </span>
        <div className="lightbox-controls">
          <button
            type="button"
            className="lb-btn"
            onClick={() => {
              triggerAnimate();
              const next = Math.max(0.25, +(scaleRef.current / 1.2).toFixed(3));
              scaleRef.current = next;
              setScale(next);
              if (next <= 1) {
                offsetRef.current = { x: 0, y: 0 };
                setOffset({ x: 0, y: 0 });
              }
            }}
            title="缩小 (-)"
          >
            <ZoomOut size={16} />
          </button>
          <span className="lb-scale">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="lb-btn"
            onClick={() => {
              triggerAnimate();
              const next = Math.min(8, +(scaleRef.current * 1.2).toFixed(3));
              scaleRef.current = next;
              setScale(next);
            }}
            title="放大 (+)"
          >
            <ZoomIn size={16} />
          </button>
          <button type="button" className="lb-btn" onClick={resetView} title="还原居中 (0)">
            <RotateCcw size={15} />
          </button>
          {onAnnotate && (
            <button
              type="button"
              className="lb-btn is-accent"
              onClick={handleAnnotateClick}
            >
              <CanvasIcon size={15} />
              <span>{isDrawing ? '编辑绘图' : '标注此图'}</span>
            </button>
          )}
          <button type="button" className="lb-btn" onClick={onClose} title="关闭 (Esc)">
            <X size={17} />
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className="lightbox-stage"
        onClick={() => {
          if (dragRef.current.didDrag) {
            dragRef.current.didDrag = false;
            return;
          }
          onClose();
        }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt || '预览'}
          draggable={false}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            cursor: isDragging ? 'grabbing' : 'grab',
            transition: isDragging || !animateTransform ? 'none' : 'transform 140ms ease-out',
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onDoubleClick={handleDoubleClick}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
    </div>
  );
};
