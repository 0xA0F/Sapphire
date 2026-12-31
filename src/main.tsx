import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { PopOutWindow } from './components/PopOutWindow';
import { ScratchpadWindow } from './components/ScratchpadWindow';
import './styles/app.css';

interface ErrState {
  error: Error | null;
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrState> {
  state: ErrState = { error: null };

  static getDerivedStateFromError(error: Error): ErrState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[InkBrush ErrorBoundary]', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#15171c',
            color: '#e6edf3',
            padding: '24px',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
          }}
        >
          <div
            style={{
              maxWidth: '560px',
              width: '100%',
              background: '#20242c',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '12px',
              padding: '22px 24px',
            }}
          >
            <h2 style={{ margin: '0 0 10px', fontSize: '18px' }}>界面渲染遇到异常</h2>
            <pre
              style={{
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                background: '#11141a',
                padding: '12px',
                borderRadius: '8px',
                fontSize: '12px',
                color: '#fca5a5',
                margin: '0 0 14px',
              }}
            >
              {this.state.error.message}
              {'\n'}
              {this.state.error.stack || ''}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 16px',
                borderRadius: '7px',
                border: 'none',
                background: '#2563eb',
                color: '#fff',
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              重新加载界面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const searchParams = new URLSearchParams(window.location.search);
const isScratchpad = searchParams.get('scratchpad') === '1';
const isPopOut = searchParams.get('popout') === '1';
const popOutNoteId = searchParams.get('noteId') || '';
const popOutDrawingId = searchParams.get('drawingId') || '';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {isScratchpad ? (
        <ScratchpadWindow />
      ) : isPopOut ? (
        <PopOutWindow noteId={popOutNoteId} drawingId={popOutDrawingId} />
      ) : (
        <App />
      )}
    </ErrorBoundary>
  </React.StrictMode>
);
