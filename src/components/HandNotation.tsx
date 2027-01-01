import React, { useEffect, useRef } from 'react';
import { annotate } from 'rough-notation';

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
  padding = 3,
  iterations = 2,
  brackets,
  multiline = true,
  show = true,
  delayMs = 120,
  className = '',
}) => {
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !show) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const annotation = annotate(el, {
      type,
      color,
      strokeWidth,
      padding,
      iterations,
      brackets,
      multiline,
      animate: !prefersReduced,
      animationDuration: prefersReduced ? 0 : 620,
    });

    const timer = window.setTimeout(() => {
      annotation.show();
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      annotation.remove();
    };
  }, [type, color, strokeWidth, iterations, multiline, show, delayMs, JSON.stringify(padding), JSON.stringify(brackets)]);

  return (
    <span ref={ref} className={`inline-block ${className}`}>
      {children}
    </span>
  );
};
