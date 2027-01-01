import React, { useMemo } from 'react';
import rough from 'roughjs';
import { getStroke } from 'perfect-freehand';

const roughGen = rough.generator();

function toPathNodes(drawable: ReturnType<typeof roughGen.rectangle>, keyPrefix: string) {
  return roughGen.toPaths(drawable).map((p, idx) => (
    <path
      key={`${keyPrefix}_${idx}`}
      d={p.d}
      stroke={p.stroke}
      strokeWidth={p.strokeWidth}
      fill={p.fill || 'none'}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ));
}

/**
 * Global SVG filters:
 * - #ink-bleed-filter: organic capillary bleed of ballpoint ink into rag paper fibers
 * - #paper-grain-filter: subtle procedural cotton paper texture
 */
export const NotebookInkFilter: React.FC = () => (
  <>
    <svg className="w-0 h-0 absolute pointer-events-none" aria-hidden="true">
      <defs>
        <filter id="ink-bleed-filter" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.055" numOctaves="2" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.2" xChannelSelector="R" yChannelSelector="G" />
        </filter>
        <filter id="paper-grain-filter" x="0%" y="0%" width="100%" height="100%">
          <feTurbulence type="fractalNoise" baseFrequency="0.72" numOctaves="3" stitchTiles="stitch" result="grain" />
          <feColorMatrix
            type="matrix"
            values="0 0 0 0 0.45  0 0 0 0 0.36  0 0 0 0 0.24  0 0 0 0.055 0"
          />
        </filter>
      </defs>
    </svg>
    <div
      className="fixed inset-0 pointer-events-none z-40"
      style={{ filter: 'url(#paper-grain-filter)', opacity: 0.7 }}
      aria-hidden="true"
    />
  </>
);

/**
 * Procedural RoughJS antenna schematic with hachure shading & organic jitter
 */
export const AntennaSchematic: React.FC<{ className?: string }> = ({ className = 'w-16 h-16' }) => {
  const paths = useMemo(() => {
    const base = roughGen.line(18, 90, 82, 90, { stroke: '#174A83', strokeWidth: 1.5, roughness: 1.4, seed: 11 });
    const leftLeg = roughGen.line(25, 90, 50, 38, { stroke: '#174A83', strokeWidth: 1.6, roughness: 1.2, seed: 12 });
    const rightLeg = roughGen.line(75, 90, 50, 38, { stroke: '#174A83', strokeWidth: 1.6, roughness: 1.2, seed: 13 });
    const brace1 = roughGen.line(34, 70, 66, 70, { stroke: '#174A83', strokeWidth: 1.2, roughness: 1.3, seed: 14 });
    const brace2 = roughGen.line(41, 55, 59, 55, { stroke: '#174A83', strokeWidth: 1.2, roughness: 1.3, seed: 15 });
    const mast = roughGen.line(50, 38, 50, 15, { stroke: '#174A83', strokeWidth: 2, roughness: 0.9, seed: 16 });
    const beacon = roughGen.circle(50, 15, 9, {
      stroke: '#C34438',
      fill: '#E89A36',
      fillStyle: 'hachure',
      fillWeight: 1.2,
      hachureGap: 3,
      roughness: 1.2,
      seed: 17,
    });
    const wave1 = roughGen.arc(50, 15, 28, 28, Math.PI * 1.15, Math.PI * 1.85, false, {
      stroke: '#C34438',
      strokeWidth: 1.2,
      roughness: 1.1,
      seed: 18,
    });
    const wave2 = roughGen.arc(50, 15, 44, 44, Math.PI * 1.1, Math.PI * 1.9, false, {
      stroke: '#174A83',
      strokeWidth: 1.1,
      roughness: 1.2,
      seed: 19,
    });
    return [
      ...toPathNodes(base, 'ant_b'),
      ...toPathNodes(leftLeg, 'ant_ll'),
      ...toPathNodes(rightLeg, 'ant_rl'),
      ...toPathNodes(brace1, 'ant_b1'),
      ...toPathNodes(brace2, 'ant_b2'),
      ...toPathNodes(mast, 'ant_m'),
      ...toPathNodes(beacon, 'ant_bc'),
      ...toPathNodes(wave1, 'ant_w1'),
      ...toPathNodes(wave2, 'ant_w2'),
    ];
  }, []);

  return (
    <svg
      viewBox="0 0 100 100"
      className={className}
      style={{ filter: 'url(#ink-bleed-filter)', mixBlendMode: 'multiply' }}
      aria-hidden="true"
    >
      {paths}
    </svg>
  );
};

export const CompassRose: React.FC<{ className?: string }> = ({ className = 'w-12 h-12' }) => {
  const paths = useMemo(() => {
    const outer = roughGen.circle(40, 40, 68, {
      stroke: '#174A83',
      strokeWidth: 1.1,
      roughness: 1.5,
      seed: 21,
    });
    const inner = roughGen.circle(40, 40, 56, {
      stroke: '#C8D5D9',
      strokeWidth: 1,
      roughness: 1.2,
      seed: 22,
    });
    const north = roughGen.polygon(
      [
        [40, 11],
        [45, 38],
        [40, 34],
        [35, 38],
      ],
      {
        stroke: '#C34438',
        fill: '#C34438',
        fillStyle: 'hachure',
        hachureGap: 2.5,
        roughness: 0.9,
        seed: 23,
      }
    );
    const south = roughGen.polygon(
      [
        [40, 69],
        [45, 42],
        [40, 46],
        [35, 42],
      ],
      {
        stroke: '#174A83',
        fill: '#174A83',
        fillStyle: 'hachure',
        hachureGap: 2.5,
        roughness: 0.9,
        seed: 24,
      }
    );
    return [
      ...toPathNodes(outer, 'cr_o'),
      ...toPathNodes(inner, 'cr_i'),
      ...toPathNodes(north, 'cr_n'),
      ...toPathNodes(south, 'cr_s'),
    ];
  }, []);

  return (
    <svg viewBox="0 0 80 80" className={className} style={{ mixBlendMode: 'multiply' }} aria-hidden="true">
      {paths}
      <circle cx="40" cy="40" r="3" fill="#F4EBD8" stroke="#252525" strokeWidth="1.2" />
    </svg>
  );
};

export const CircuitDrawn: React.FC<{ className?: string }> = ({ className = 'w-24 h-12' }) => (
  <svg viewBox="0 0 120 60" className={className} fill="none" stroke="#174A83" strokeWidth="1.4" strokeLinecap="round">
    <path d="M10 30 L30 30 L35 15 L45 45 L55 15 L65 45 L70 30 L90 30" className="ink-draw-path" />
    <circle cx="90" cy="30" r="3" fill="#174A83" />
    <path d="M90 30 L110 30" strokeDasharray="2 2" />
    <path d="M70 30 L70 50 L85 50" stroke="#C34438" className="ink-draw-path" />
    <circle cx="85" cy="50" r="2" fill="#C34438" />
  </svg>
);

export const PaperClipCorner: React.FC<{ className?: string }> = ({ className = 'w-7 h-10' }) => (
  <svg
    viewBox="0 0 36 56"
    className={className}
    fill="none"
    stroke="#174A83"
    strokeWidth="1.8"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M14 14 V38 A 6 6 0 0 0 26 38 V12 A 8 8 0 0 0 10 12 V42 A 10 10 0 0 0 30 42 V18" strokeOpacity="0.65" />
  </svg>
);

export const HandDrawnArrow: React.FC<{ className?: string }> = ({ className = 'w-10 h-6' }) => {
  const strokePath = useMemo(() => {
    const pts = getStroke(
      [
        [4, 18, 0.35],
        [20, 11, 0.55],
        [38, 10, 0.65],
        [56, 14, 0.7],
        [48, 8, 0.45],
        [57, 14, 0.65],
        [49, 20, 0.4],
      ],
      { size: 2.8, thinning: 0.5, smoothing: 0.5, streamline: 0.5, simulatePressure: true }
    );
    if (!pts.length) return '';
    const d = pts.reduce<Array<string | number>>(
      (acc, [x0, y0], i, arr) => {
        const [x1, y1] = arr[(i + 1) % arr.length];
        acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
        return acc;
      },
      ['M', ...pts[0], 'Q']
    );
    d.push('Z');
    return d.join(' ');
  }, []);

  return (
    <svg viewBox="0 0 64 28" className={className} style={{ mixBlendMode: 'multiply' }} aria-hidden="true">
      <path d={strokePath} fill="#174A83" fillOpacity="0.9" />
    </svg>
  );
};

export const RuShieldSketch: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => {
  const shieldPaths = useMemo(() => {
    const poly = roughGen.polygon(
      [
        [16, 3],
        [27, 7.5],
        [27, 16],
        [22, 24],
        [16, 29],
        [10, 24],
        [5, 16],
        [5, 7.5],
      ],
      {
        stroke: '#174A83',
        strokeWidth: 1.5,
        fill: '#174A83',
        fillStyle: 'hachure',
        hachureGap: 4,
        fillWeight: 0.8,
        roughness: 1.2,
        seed: 44,
      }
    );
    return toPathNodes(poly, 'ru_sh');
  }, []);

  return (
    <svg viewBox="0 0 32 32" className={className} style={{ mixBlendMode: 'multiply' }} aria-hidden="true">
      {shieldPaths}
      <path
        d="M11 16 L14.5 19.5 L21.5 12"
        fill="none"
        stroke="#397A55"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const NotebookRuleDivider: React.FC<{ className?: string }> = ({ className = 'w-full h-3.5' }) => {
  const paths = useMemo(() => {
    const l1 = roughGen.line(2, 7, 188, 7, { stroke: '#174A83', strokeWidth: 1.1, roughness: 1.4, bowing: 1.5, seed: 51 });
    const l2 = roughGen.line(212, 7, 398, 7, { stroke: '#174A83', strokeWidth: 1.1, roughness: 1.4, bowing: 1.5, seed: 52 });
    const diamond = roughGen.polygon(
      [
        [200, 2],
        [207, 7],
        [200, 12],
        [193, 7],
      ],
      { stroke: '#174A83', fill: '#E89A36', fillStyle: 'hachure', hachureGap: 2.5, roughness: 1.1, seed: 53 }
    );
    return [...toPathNodes(l1, 'nrd_1'), ...toPathNodes(l2, 'nrd_2'), ...toPathNodes(diamond, 'nrd_d')];
  }, []);

  return (
    <svg viewBox="0 0 400 14" preserveAspectRatio="none" className={className} style={{ mixBlendMode: 'multiply' }} aria-hidden="true">
      {paths}
    </svg>
  );
};

export const InkStampSeal: React.FC<{
  label: string;
  tone?: 'blue' | 'green' | 'red';
  className?: string;
}> = ({ label, tone = 'blue', className = '' }) => {
  const colors =
    tone === 'green'
      ? 'border-[#397A55]/80 text-[#397A55] bg-[#397A55]/5'
      : tone === 'red'
      ? 'border-[#C34438]/80 text-[#C34438] bg-[#C34438]/5'
      : 'border-[#174A83]/75 text-[#174A83] bg-[#174A83]/5';

  return (
    <span
      className={`inline-block px-2 py-0.5 border-[1.5px] border-dashed rounded-sm font-digital text-[11px] tracking-wider uppercase -rotate-2 select-none ${colors} ${className}`}
      style={{ filter: 'url(#ink-bleed-filter)', mixBlendMode: 'multiply' }}
    >
      {label}
    </span>
  );
};
