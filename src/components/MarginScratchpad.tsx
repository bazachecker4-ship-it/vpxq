import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getStroke } from 'perfect-freehand';
import { Eraser, PenTool, RotateCcw, Trash2 } from 'lucide-react';

interface StrokeRecord {
  id: string;
  color: string;
  size: number;
  isHighlighter?: boolean;
  points: Array<[number, number, number]>;
}

const STORAGE_KEY = 'nexus_margin_strokes_v1';

const PEN_PRESETS = [
  { id: 'blue', label: 'Синяя паста', color: '#174A83', size: 3.4, isHighlighter: false },
  { id: 'red', label: 'Красные правки', color: '#C34438', size: 3.0, isHighlighter: false },
  { id: 'green', label: 'Зелёная заметка', color: '#397A55', size: 3.0, isHighlighter: false },
  { id: 'marker', label: 'Маркер', color: '#E89A36', size: 12, isHighlighter: true },
];

function getSvgPathFromStroke(stroke: number[][]): string {
  if (!stroke.length) return '';
  const d = stroke.reduce<Array<string | number>>(
    (acc, [x0, y0], i, arr) => {
      const [x1, y1] = arr[(i + 1) % arr.length];
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      return acc;
    },
    ['M', ...stroke[0], 'Q']
  );
  d.push('Z');
  return d.join(' ');
}

function renderPerfectStrokePath(record: StrokeRecord): string {
  const outline = getStroke(record.points, {
    size: record.size,
    thinning: record.isHighlighter ? 0.12 : 0.52,
    smoothing: 0.55,
    streamline: 0.5,
    easing: (t) => t,
    start: {
      taper: record.isHighlighter ? 4 : 10,
      cap: true,
    },
    end: {
      taper: record.isHighlighter ? 4 : 14,
      cap: true,
    },
    simulatePressure: true,
  });
  return getSvgPathFromStroke(outline);
}

const DEFAULT_NOTE_STROKES: StrokeRecord[] = [
  {
    id: 'demo_arrow',
    color: '#174A83',
    size: 3.2,
    points: [
      [26, 36, 0.4],
      [54, 28, 0.55],
      [96, 26, 0.65],
      [138, 30, 0.5],
      [124, 21, 0.45],
      [138, 30, 0.6],
      [124, 39, 0.4],
    ],
  },
  {
    id: 'demo_check',
    color: '#397A55',
    size: 3.4,
    points: [
      [158, 28, 0.45],
      [168, 41, 0.7],
      [194, 15, 0.5],
    ],
  },
];

export const MarginScratchpad: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [strokes, setStrokes] = useState<StrokeRecord[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage failure
    }
    return DEFAULT_NOTE_STROKES;
  });
  const [activeStroke, setActiveStroke] = useState<StrokeRecord | null>(null);
  const [presetId, setPresetId] = useState<string>('blue');
  const svgRef = useRef<SVGSVGElement | null>(null);

  const activePreset = useMemo(
    () => PEN_PRESETS.find((p) => p.id === presetId) || PEN_PRESETS[0],
    [presetId]
  );

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(strokes.slice(-60)));
    } catch {
      // ignore storage quota
    }
  }, [strokes]);

  const toLocalPoint = useCallback((e: React.PointerEvent<SVGSVGElement>): [number, number, number] => {
    const svg = svgRef.current;
    if (!svg) return [0, 0, 0.5];
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 520;
    const y = ((e.clientY - rect.top) / Math.max(1, rect.height)) * 150;
    const pressure = e.pressure && e.pressure > 0 ? e.pressure : 0.5;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10, pressure];
  }, []);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toLocalPoint(e);
    setActiveStroke({
      id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      color: activePreset.color,
      size: activePreset.size,
      isHighlighter: activePreset.isHighlighter,
      points: [pt],
    });
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!activeStroke || e.buttons !== 1) return;
    const pt = toLocalPoint(e);
    setActiveStroke((prev) => (prev ? { ...prev, points: [...prev.points, pt] } : null));
  };

  const finishStroke = () => {
    if (!activeStroke) return;
    if (activeStroke.points.length >= 1) {
      setStrokes((prev) => [...prev, activeStroke].slice(-60));
    }
    setActiveStroke(null);
  };

  const allPaths = useMemo(
    () =>
      strokes.map((s) => ({
        ...s,
        d: renderPerfectStrokePath(s),
      })),
    [strokes]
  );

  const livePath = useMemo(() => {
    if (!activeStroke) return '';
    return renderPerfectStrokePath(activeStroke);
  }, [activeStroke]);

  return (
    <div className={`notebook-card-dashed p-4 space-y-2.5 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PenTool className="w-4 h-4 text-[#174A83]" />
          <span className="font-handwriting text-xl font-bold text-[#174A83]">
            Живые заметки ручкой на полях
          </span>
          <span className="font-mono text-[10px] text-[#252525]/60 hidden sm:inline">
            (движок Perfect-Freehand)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
          {PEN_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPresetId(p.id)}
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded border cursor-pointer whitespace-nowrap ${
                presetId === p.id
                  ? 'border-[#174A83] bg-[#174A83]/10 font-semibold text-[#174A83]'
                  : 'border-[#174A83]/25 text-[#252525]/75 hover:bg-[#174A83]/5'
              }`}
            >
              <span
                className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                style={{ backgroundColor: p.color, opacity: p.isHighlighter ? 0.65 : 1 }}
              />
              {p.label.split(' ')[0]}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setStrokes((prev) => prev.slice(0, -1))}
            disabled={strokes.length === 0}
            title="Отменить последний штрих"
            className="p-1.5 border border-[#174A83]/30 text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-35 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setStrokes([])}
            disabled={strokes.length === 0}
            title="Очистить лист"
            className="p-1.5 border border-[#C34438]/40 text-[#C34438] rounded hover:bg-[#C34438]/10 disabled:opacity-35 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setStrokes(DEFAULT_NOTE_STROKES)}
            title="Образец почерка"
            className="p-1.5 border border-[#174A83]/30 text-[#252525]/70 rounded hover:bg-[#174A83]/10 cursor-pointer"
          >
            <Eraser className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="relative rounded border border-dashed border-[#174A83]/40 overflow-hidden select-none">
        <div className="absolute top-1.5 left-3 pointer-events-none font-cursive text-sm text-[#174A83]/55">
          Нарисуйте пометку, схему или подпись прямо здесь…
        </div>
        <svg
          ref={svgRef}
          viewBox="0 0 520 150"
          className="w-full h-[136px] touch-none cursor-crosshair block"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
        >
          {/* Ruled lines inside scratchpad */}
          <line x1="0" y1="50" x2="520" y2="50" stroke="#174A83" strokeOpacity="0.12" strokeDasharray="3 3" />
          <line x1="0" y1="100" x2="520" y2="100" stroke="#174A83" strokeOpacity="0.12" strokeDasharray="3 3" />
          {allPaths.map((s) => (
            <path
              key={s.id}
              d={s.d}
              fill={s.color}
              fillOpacity={s.isHighlighter ? 0.36 : 0.92}
              style={{ mixBlendMode: 'multiply' }}
            />
          ))}
          {livePath && activeStroke && (
            <path
              d={livePath}
              fill={activeStroke.color}
              fillOpacity={activeStroke.isHighlighter ? 0.36 : 0.92}
              style={{ mixBlendMode: 'multiply' }}
            />
          )}
        </svg>
      </div>
    </div>
  );
};
