import React, { useEffect, useRef } from 'react';
import { Eraser, Palette } from 'lucide-react';
import {
  STANDARD_COLORS,
  THEME_BASE_COLORS,
  THEME_SHADE_ROWS,
  normalizeHex,
} from '../editor/colorUtils';

interface Props {
  selectedColor: string;
  customColors: string[];
  customLabel: string;
  clearTitle?: string;
  onSelectColor: (hex: string) => void;
  onPreviewCustomColor?: (hex: string) => void;
  onCommitCustomColor: (hex: string) => void;
  onClear?: () => void;
  onBeforeNativePicker?: () => void;
  className?: string;
  style?: React.CSSProperties;
}

export const ColorMatrixPopover = React.forwardRef<HTMLDivElement, Props>(
  (
    {
      selectedColor,
      customColors,
      customLabel,
      clearTitle,
      onSelectColor,
      onPreviewCustomColor,
      onCommitCustomColor,
      onClear,
      onBeforeNativePicker,
      className = 'color-matrix-popover',
      style,
    },
    ref
  ) => {
    const nativeInputRef = useRef<HTMLInputElement | null>(null);
    const pendingCustomRef = useRef<string | null>(null);
    const commitRef = useRef(onCommitCustomColor);
    commitRef.current = onCommitCustomColor;

    const normSelected = normalizeHex(selectedColor, '').toLowerCase();

    useEffect(() => {
      const el = nativeInputRef.current;
      if (!el) return;
      const onNativeChange = (e: Event) => {
        const val = (e.target as HTMLInputElement).value;
        if (val) {
          pendingCustomRef.current = null;
          commitRef.current(val);
        }
      };
      el.addEventListener('change', onNativeChange);
      return () => el.removeEventListener('change', onNativeChange);
    }, []);

    return (
      <div
        ref={ref}
        className={className}
        style={style}
        role="dialog"
        aria-label={customLabel}
        onMouseDown={(e) => {
          // Keep editor selection intact when interacting with swatches or empty popover space
          if ((e.target as HTMLElement).tagName !== 'INPUT') {
            e.preventDefault();
          }
        }}
      >
        <div className="cm-section-label">主题颜色</div>
        <div className="cm-row">
          {THEME_BASE_COLORS.map((c) => {
            const active = normSelected === c.hex.toLowerCase();
            return (
              <button
                key={c.hex}
                type="button"
                className={`cm-swatch${active ? ' active' : ''}`}
                data-cm-color={c.hex}
                title={`${c.name} (${c.hex})`}
                style={{ background: c.hex }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectColor(c.hex)}
              />
            );
          })}
        </div>

        <div className="cm-matrix">
          {THEME_SHADE_ROWS.flatMap((row, rIdx) =>
            row.map((hex, cIdx) => {
              const active = normSelected === hex.toLowerCase();
              return (
                <button
                  key={`${rIdx}-${cIdx}-${hex}`}
                  type="button"
                  className={`cm-swatch${active ? ' active' : ''}`}
                  data-cm-color={hex}
                  title={hex}
                  style={{ background: hex }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSelectColor(hex)}
                />
              );
            })
          )}
        </div>

        <div className="cm-section-label">标准颜色</div>
        <div className="cm-row">
          {STANDARD_COLORS.map((c) => {
            const active = normSelected === c.hex.toLowerCase();
            return (
              <button
                key={c.hex}
                type="button"
                className={`cm-swatch${active ? ' active' : ''}`}
                data-cm-color={c.hex}
                title={`${c.name} (${c.hex})`}
                style={{ background: c.hex }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectColor(c.hex)}
              />
            );
          })}
        </div>

        <div className="cm-section-label">{customLabel}</div>
        <div className="cm-row">
          {customColors.map((hex) => {
            const active = normSelected === hex.toLowerCase();
            return (
              <button
                key={hex}
                type="button"
                className={`cm-swatch${active ? ' active' : ''}`}
                data-cm-custom-color={hex}
                title={`自定义颜色 (${hex})`}
                style={{ background: hex }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelectColor(hex)}
              />
            );
          })}
        </div>

        <div className="cm-footer">
          {onClear && (
            <button
              type="button"
              className="cm-action-btn"
              data-role="cm-clear-btn"
              title={clearTitle || '清除颜色'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onClear}
            >
              <Eraser size={16} />
            </button>
          )}
          <label
            className="cm-action-btn cm-picker-label"
            data-role="cm-native-picker"
            title="自定义取色并加入常用"
            onMouseDown={onBeforeNativePicker}
          >
            <Palette size={16} />
            <input
              ref={nativeInputRef}
              type="color"
              value={normalizeHex(selectedColor, '#dc2626')}
              onInput={(e) => {
                const val = (e.target as HTMLInputElement).value;
                pendingCustomRef.current = val;
                if (onPreviewCustomColor) onPreviewCustomColor(val);
                else onSelectColor(val);
              }}
              onChange={() => {
                // Handled by native DOM change listener so commit fires reliably on dialog close
              }}
              onBlur={() => {
                if (pendingCustomRef.current) {
                  const val = pendingCustomRef.current;
                  pendingCustomRef.current = null;
                  onCommitCustomColor(val);
                }
              }}
            />
          </label>
        </div>
      </div>
    );
  }
);

ColorMatrixPopover.displayName = 'ColorMatrixPopover';
