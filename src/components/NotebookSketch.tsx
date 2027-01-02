import React from 'react';

/**
 * Global SVG filters:
 * - #ink-bleed-filter: organic capillary bleed of ballpoint ink into rag paper fibers
 * - subtle cotton rag paper texture overlay
 */
export const NotebookInkFilter: React.FC = () => (
  <>
    <svg className="w-0 h-0 absolute pointer-events-none" aria-hidden="true">
      <defs>
        <filter id="ink-bleed-filter" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.055" numOctaves="2" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="1.2" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
    </svg>
    <div
      className="fixed inset-0 pointer-events-none z-30 opacity-35"
      style={{
        backgroundImage:
          'radial-gradient(rgba(115, 92, 62, 0.14) 0.55px, transparent 0.55px), radial-gradient(rgba(23, 74, 131, 0.06) 0.5px, transparent 0.5px)',
        backgroundSize: '18px 18px, 29px 29px',
        backgroundPosition: '0 0, 9px 11px',
      }}
      aria-hidden="true"
    />
  </>
);

/**
 * Hand-drawn ink antenna schematic (pure lightweight SVG with organic jitter)
 */
export const AntennaSchematic: React.FC<{ className?: string }> = ({ className = 'w-16 h-16' }) => (
  <svg
    viewBox="0 0 100 100"
    className={className}
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ filter: 'url(#ink-bleed-filter)', mixBlendMode: 'multiply' }}
    aria-hidden="true"
  >
    <path d="M18 90 Q50 89.2 82 90.4" stroke="#174A83" strokeWidth="1.6" />
    <path d="M25 90 Q37 64 50 38" stroke="#174A83" strokeWidth="1.6" />
    <path d="M75 90 Q63 64 50 38" stroke="#174A83" strokeWidth="1.6" />
    <path d="M34 70 Q50 69.2 66 70.3" stroke="#174A83" strokeWidth="1.2" />
    <path d="M41 55 Q50 54.4 59 55.2" stroke="#174A83" strokeWidth="1.2" />
    <path d="M50 38 Q49.5 26 50 15" stroke="#174A83" strokeWidth="2" />
    <circle cx="50" cy="15" r="4.5" stroke="#C34438" strokeWidth="1.4" fill="#E89A36" fillOpacity="0.45" />
    <path d="M38 11 A14 14 0 0 1 62 11" stroke="#C34438" strokeWidth="1.3" />
    <path d="M31 7 A22 22 0 0 1 69 7" stroke="#174A83" strokeWidth="1.2" />
  </svg>
);

export const CompassRose: React.FC<{ className?: string }> = ({ className = 'w-12 h-12' }) => (
  <svg
    viewBox="0 0 80 80"
    className={className}
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ mixBlendMode: 'multiply' }}
    aria-hidden="true"
  >
    <circle cx="40" cy="40" r="34" stroke="#174A83" strokeWidth="1.2" strokeDasharray="18 2 14 1.5" />
    <circle cx="40" cy="40" r="28" stroke="#C8D5D9" strokeWidth="1" />
    <polygon points="40,11 45,38 40,34 35,38" stroke="#C34438" strokeWidth="1.1" fill="#C34438" fillOpacity="0.28" />
    <polygon points="40,69 45,42 40,46 35,42" stroke="#174A83" strokeWidth="1.1" fill="#174A83" fillOpacity="0.24" />
    <circle cx="40" cy="40" r="3" fill="#F4EBD8" stroke="#252525" strokeWidth="1.2" />
  </svg>
);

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

export const HandDrawnArrow: React.FC<{ className?: string }> = ({ className = 'w-10 h-6' }) => (
  <svg
    viewBox="0 0 64 28"
    className={className}
    fill="none"
    stroke="#174A83"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ mixBlendMode: 'multiply' }}
    aria-hidden="true"
  >
    <path d="M4 18 Q26 9 56 14" strokeOpacity="0.9" />
    <path d="M48 8 L57 14 L49 20" strokeOpacity="0.9" />
  </svg>
);

export const RuShieldSketch: React.FC<{ className?: string }> = ({ className = 'w-6 h-6' }) => (
  <svg
    viewBox="0 0 32 32"
    className={className}
    fill="none"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={{ mixBlendMode: 'multiply' }}
    aria-hidden="true"
  >
    <polygon
      points="16,3 27,7.5 27,16 22,24 16,29 10,24 5,16 5,7.5"
      stroke="#174A83"
      strokeWidth="1.5"
      fill="#174A83"
      fillOpacity="0.1"
    />
    <path d="M11 16 L14.5 19.5 L21.5 12" stroke="#397A55" strokeWidth="2.3" />
  </svg>
);

export const NotebookRuleDivider: React.FC<{ className?: string }> = ({ className = 'w-full h-3.5' }) => (
  <svg
    viewBox="0 0 400 14"
    preserveAspectRatio="none"
    className={className}
    fill="none"
    strokeLinecap="round"
    style={{ mixBlendMode: 'multiply' }}
    aria-hidden="true"
  >
    <path d="M2 7 Q95 5.8 188 7" stroke="#174A83" strokeWidth="1.15" strokeOpacity="0.8" />
    <path d="M212 7 Q305 8.1 398 7" stroke="#174A83" strokeWidth="1.15" strokeOpacity="0.8" />
    <polygon points="200,2 207,7 200,12 193,7" stroke="#174A83" strokeWidth="1.1" fill="#E89A36" fillOpacity="0.55" />
  </svg>
);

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
