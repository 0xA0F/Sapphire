import React from 'react';

interface Props {
  size?: number;
  className?: string;
}

export const SapphireLogo: React.FC<Props> = ({ size = 28, className }) => {
  return (
    <img
      src="./sapphire-icon.png"
      width={size}
      height={size}
      alt=""
      className={className}
      draggable={false}
      aria-hidden="true"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        display: 'block',
        objectFit: 'contain',
        flexShrink: 0,
      }}
    />
  );
};
