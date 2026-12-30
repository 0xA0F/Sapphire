import React, { useEffect, useMemo, useState } from 'react';
import { X, FolderInput } from 'lucide-react';
import type { Folder, NoteSummary } from '../types';
import { renderEmphasisText } from './HighlightText';

interface MoveProps {
  folder?: Folder;
  note?: NoteSummary;
  folders: Folder[];
  onClose: () => void;
  onMove: (targetParentId: string) => void;
}

function getDescendantIds(folderId: string, folders: Folder[]): Set<string> {
  const blocked = new Set<string>([folderId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of folders) {
      if (f.parent_id && blocked.has(f.parent_id) && !blocked.has(f.folder_id)) {
        blocked.add(f.folder_id);
        changed = true;
      }
    }
  }
  return blocked;
}

export const FolderMoveModal: React.FC<MoveProps> = ({ folder, note, folders, onClose, onMove }) => {
  const initialSelected = folder ? folder.parent_id || '' : note?.folder_id || '';
  const [selected, setSelected] = useState<string>(initialSelected);
  const blocked = useMemo(
    () => (folder ? getDescendantIds(folder.folder_id, folders) : new Set<string>()),
    [folder, folders]
  );

  const options = useMemo(() => {
    const out: { id: string; label: string; depth: number }[] = [];
    const walk = (parentId: string, depth: number) => {
      const children = folders
        .filter((f) => (f.parent_id || '') === parentId)
        .sort((a, b) => a.sort_order - b.sort_order);
      for (const c of children) {
        if (blocked.has(c.folder_id)) continue;
        out.push({ id: c.folder_id, label: c.name, depth });
        walk(c.folder_id, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }, [folders, blocked]);

  const titleText = folder
    ? `移动分组「${folder.name}」`
    : `移动笔记「${note?.title || '未命名笔记'}」`;
  const rootLabel = folder ? '📁 移回顶层（根级分组）' : '📄 移回顶层（未分组）';
  const hintText = folder
    ? '已自动过滤本分组及其子分组，避免循环嵌套。'
    : '选择要移入的目标分组。';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title">
            <FolderInput size={17} />
            <span>{renderEmphasisText(titleText)}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="move-list">
            <button
              type="button"
              className={`move-item${selected === '' ? ' active' : ''}`}
              onClick={() => setSelected('')}
            >
              {rootLabel}
            </button>
            {options.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`move-item${selected === opt.id ? ' active' : ''}`}
                style={{ paddingLeft: `${14 + opt.depth * 18}px` }}
                onClick={() => setSelected(opt.id)}
              >
                📂 {opt.label}
              </button>
            ))}
          </div>
          <p className="modal-hint">{hintText}</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn-primary" onClick={() => onMove(selected)}>
            确认移动
          </button>
        </div>
      </div>
    </div>
  );
};

interface TextPromptProps {
  title: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  onCancel: () => void;
  onConfirm: (value: string) => void;
}

export const TextPromptModal: React.FC<TextPromptProps> = ({
  title,
  label,
  defaultValue = '',
  placeholder = '',
  confirmText = '确定',
  onCancel,
  onConfirm,
}) => {
  const [val, setVal] = useState(defaultValue);

  useEffect(() => {
    setVal(defaultValue);
  }, [defaultValue]);

  const submit = () => {
    const clean = val.trim();
    if (!clean) return;
    onConfirm(clean);
  };

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal-card modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <button type="button" className="icon-btn" onClick={onCancel}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          {label && <label className="field-label">{label}</label>}
          <input
            autoFocus
            className="text-input"
            value={val}
            placeholder={placeholder}
            onChange={(e) => setVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
              if (e.key === 'Escape') onCancel();
            }}
          />
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            取消
          </button>
          <button type="button" className="btn-primary" disabled={!val.trim()} onClick={submit}>
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ConfirmProps {
  title: string;
  message: string;
  confirmText?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ConfirmModal: React.FC<ConfirmProps> = ({
  title,
  message,
  confirmText = '确定',
  danger = false,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal-card modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <button type="button" className="icon-btn" onClick={onCancel}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <p className="confirm-message">{renderEmphasisText(message)}</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn-secondary" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className={danger ? 'btn-danger' : 'btn-primary'}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
};
