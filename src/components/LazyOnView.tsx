import React, { useEffect, useRef, useState } from 'react';

interface LazyOnViewProps {
  children: React.ReactNode;
  fallback: React.ReactNode;
  rootMargin?: string;
  forceMount?: boolean;
  className?: string;
}

/**
 * Defers mounting heavy/lazy below-the-fold widgets until they approach the viewport,
 * keeping initial page load fast and preventing startup request bursts.
 */
export const LazyOnView: React.FC<LazyOnViewProps> = ({
  children,
  fallback,
  rootMargin = '280px',
  forceMount = false,
  className,
}) => {
  const [visible, setVisible] = useState(forceMount);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (forceMount) {
      setVisible(true);
      return;
    }
    if (visible) return;
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      const timer = window.setTimeout(() => setVisible(true), 1200);
      return () => window.clearTimeout(timer);
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin }
    );
    io.observe(node);
    return () => io.disconnect();
  }, [forceMount, rootMargin, visible]);

  return (
    <div ref={ref} className={className}>
      {visible ? children : fallback}
    </div>
  );
};
