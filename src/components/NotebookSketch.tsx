import React from 'react';

export const AntennaSchematic: React.FC<{ className?: string }> = ({ className = 'w-16 h-16' }) => (
  <svg viewBox="0 0 100 100" className={className} fill="none" stroke="#174A83" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    {/* Base plate */}
    <path d="M20 90 L80 90" strokeDasharray="3 2" />
    <path d="M25 90 L50 40 L75 90" />
    <path d="M35 70 L65 70" />
    <path d="M42 55 L58 55" />
    {/* Central mast */}
    <path d="M50 40 L50 15" strokeWidth="2" />
    <circle cx="50" cy="15" r="4" fill="#E89A36" fillOpacity="0.3" />
    {/* Radio waves */}
    <path d="M35 15 A 15 15 0 0 1 65 15" stroke="#C34438" strokeDasharray="2 2" />
    <path d="M25 15 A 25 25 0 0 1 75 15" stroke="#174A83" strokeDasharray="4 2" />
    <path d="M15 15 A 35 35 0 0 1 85 15" stroke="#174A83" strokeOpacity="0.4" strokeDasharray="3 3" />
  </svg>
);

export const CompassRose: React.FC<{ className?: string }> = ({ className = 'w-12 h-12' }) => (
  <svg viewBox="0 0 80 80" className={className} fill="none" stroke="#174A83" strokeWidth="1.4">
    <circle cx="40" cy="40" r="32" strokeDasharray="2 3" strokeOpacity="0.5" />
    <circle cx="40" cy="40" r="36" stroke="#C8D5D9" />
    {/* Compass Needle */}
    <polygon points="40,12 45,38 40,34" fill="#C34438" stroke="#C34438" />
    <polygon points="40,68 45,42 40,46" fill="#174A83" stroke="#174A83" />
    <polygon points="40,12 35,38 40,34" fill="#C34438" stroke="#C34438" />
    <polygon points="40,68 35,42 40,46" fill="#174A83" stroke="#174A83" />
    <circle cx="40" cy="40" r="3" fill="#F4EBD8" stroke="#252525" />
  </svg>
);

export const CircuitDrawn: React.FC<{ className?: string }> = ({ className = 'w-24 h-12' }) => (
  <svg viewBox="0 0 120 60" className={className} fill="none" stroke="#174A83" strokeWidth="1.4" strokeLinecap="round">
    <path d="M10 30 L30 30 L35 15 L45 45 L55 15 L65 45 L70 30 L90 30" />
    <circle cx="90" cy="30" r="3" fill="#174A83" />
    <path d="M90 30 L110 30" strokeDasharray="2 2" />
    <path d="M70 30 L70 50 L85 50" stroke="#C34438" />
    <circle cx="85" cy="50" r="2" fill="#C34438" />
  </svg>
);
