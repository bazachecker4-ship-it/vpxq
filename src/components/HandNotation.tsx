import React from 'react';

type NotationType = 'underline' | 'box' | 'circle' | 'highlight' | 'strike-through' | 'bracket';

interface Props {
  children: React.ReactNode;
  type?: NotationType;
  color?: string;
  strokeWidth?: number;
  padding?: number | [number, number] | [number, number, number, number];
  iterations?: number;
  brackets?: 'left' | 'right' | 'top' | 'bottom' | Array<'left' | 'right' | 'top' | 'bottom'>;
  multiline?: boolean;
  show?: boolean;
  delayMs?: number;
  className?: string;
}

export const HandNotation: React.FC<Props> = ({
  children,
  type = 'underline',
  color = '#174A83',
  strokeWidth = 1.8,
  show = true,
  className = '',
}) => {
  if (!show) {
    return <span className={`inline-block ${className}`}>{children}</span>;
  }

  if (type === 'highlight') {
    return (
      <span
        className={`inline-block rounded-sm px-1.5 py-0.5 ${className}`}
        style={{ backgroundColor: color }}
      >
        {children}
      </span>
    );
  }

  if (type === 'circle' || type === 'box') {
    return (
      <span
        className={`inline-block px-2 py-0.5 border-dashed ${type === 'circle' ? 'rounded-full' : 'rounded'} ${className}`}
        style={{ borderColor: color, borderWidth: Math.max(1, strokeWidth) }}
      >
        {children}
      </span>
    );
  }

  if (type === 'strike-through') {
    return (
      <span
        className={`inline-block line-through ${className}`}
        style={{ textDecorationColor: color, textDecorationThickness: Math.max(1, strokeWidth) }}
      >
        {children}
      </span>
    );
  }

  return (
    <span
      className={`inline-block underline decoration-wavy underline-offset-4 ${className}`}
      style={{ textDecorationColor: color, textDecorationThickness: Math.max(1, strokeWidth) }}
    >
      {children}
    </span>
  );
};
