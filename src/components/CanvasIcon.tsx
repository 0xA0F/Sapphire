import React from 'react';

interface Props {
  size?: number;
  className?: string;
}

/** Minimal vector-canvas icon: rounded artboard frame with a smooth S-curve & anchor point. */
export const CanvasIcon: React.FC<Props> = ({ size = 15, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <rect x="3" y="3" width="18" height="18" rx="4.5" />
    <path d="M7.5 16c2-5.5 5 2 8-6.5" />
    <circle cx="16.2" cy="8.2" r="1.4" fill="currentColor" stroke="none" />
  </svg>
);
