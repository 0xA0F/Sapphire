import React from 'react';
import { FolderTree, FileText, PlusCircle } from 'lucide-react';

interface Props {
  activePane: 'list' | 'editor';
  onSelectList: () => void;
  onSelectEditor: () => void;
  onNewNote: () => void;
}

export const MobileBottomNav: React.FC<Props> = ({
  activePane,
  onSelectList,
  onSelectEditor,
  onNewNote,
}) => {
  return (
    <nav className="mobile-bottom-nav" aria-label="主导航">
      <button
        type="button"
        className={`m-nav-item${activePane === 'list' ? ' active' : ''}`}
        onClick={onSelectList}
      >
        <span className="m-nav-indicator">
          <FolderTree size={20} />
        </span>
        <span className="m-nav-label">目录</span>
      </button>

      <button
        type="button"
        className={`m-nav-item${activePane === 'editor' ? ' active' : ''}`}
        onClick={onSelectEditor}
      >
        <span className="m-nav-indicator">
          <FileText size={20} />
        </span>
        <span className="m-nav-label">笔记</span>
      </button>

      <button
        type="button"
        className="m-nav-item"
        onClick={onNewNote}
      >
        <span className="m-nav-indicator">
          <PlusCircle size={20} />
        </span>
        <span className="m-nav-label">新建</span>
      </button>
    </nav>
  );
};
