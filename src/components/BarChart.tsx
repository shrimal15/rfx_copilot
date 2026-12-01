import type { AnalystChartData } from '../types/analyst';

/** Validated categorical palette (fixed order, never cycled). Colour follows the vendor, not the rank. */
const SERIES_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];

interface BarChartProps {
  data: AnalystChartData;
  /** Stable order of entity names, so a vendor keeps its colour across charts */
  entityOrder?: string[];
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

function fmt(v: number, unit: string): string {
  const s = Math.abs(v) >= 1000 ? v.toLocaleString('en-IN', { maximumFractionDigits: 0 }) : v.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  return unit.startsWith('₹') ? `${unit.includes('Cr') ? '₹' + s + ' Cr' : unit.includes('lakh') ? '₹' + s + ' lakh' : '₹' + s}` : `${s} ${unit}`;
}

export function BarChart({ data, entityOrder = [] }: BarChartProps) {
  const series = data.series.filter((s) => s.values.some((v) => v !== null));
  if (series.length === 0 || data.categories.length === 0) return null;

  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const maxV = niceMax(Math.max(0, ...all));
  const minV = Math.min(0, ...all);
  const range = maxV - (minV < 0 ? niceMax(-minV) * -1 : 0);
  const lo = maxV - range;

  const W = 640;
  const H = 240;
  const padL = 56;
  const padR = 8;
  const padT = 10;
  const padB = 46;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const groupW = plotW / data.categories.length;
  const barGap = 2;
  const barW = Math.max(3, Math.min(36, (groupW * 0.72) / series.length - barGap));
  const y = (v: number) => padT + plotH - ((v - lo) / (maxV - lo)) * plotH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + (maxV - lo) * t);

  const colorFor = (name: string, i: number) => {
    const idx = entityOrder.findIndex((e) => e === name || name.startsWith(e) || e.startsWith(name));
    // Single-series charts use slot 1; multi-series follow the entity's fixed slot
    return SERIES_COLORS[(series.length === 1 ? 0 : idx >= 0 ? idx : i) % SERIES_COLORS.length];
  };
  const rotate = data.categories.length > 8;

  return (
    <figure className="w-full">
      <figcaption className="text-xs font-semibold text-slate-800 mb-1">{data.title}</figcaption>
      {series.length > 1 && (
        <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 mb-1" aria-label="Legend">
          {series.map((s, i) => (
            <span key={s.name} className="inline-flex items-center gap-1">
              <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: colorFor(s.name, i) }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={data.title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth={1} />
            <text x={padL - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill="#666666">
              {Math.abs(t) >= 1000 ? Math.round(t).toLocaleString('en-IN') : Number(t.toFixed(2)).toString()}
            </text>
          </g>
        ))}
        <line x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} stroke="#9ca3af" strokeWidth={1} />
        {data.categories.map((cat, ci) => {
          const gx = padL + ci * groupW + (groupW - series.length * (barW + barGap)) / 2;
          return (
            <g key={cat}>
              {series.map((s, si) => {
                const v = s.values[ci];
                if (v === null || v === undefined) return null;
                const x = gx + si * (barW + barGap);
                const top = Math.min(y(v), y(0));
                const h = Math.max(1, Math.abs(y(v) - y(0)));
                const r = Math.min(4, barW / 2, h);
                const up = v >= 0;
                // Rounded data-end (top for positive, bottom for negative), square at the baseline
                const d = up
                  ? `M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + h} Z`
                  : `M${x},${top} V${top + h - r} Q${x},${top + h} ${x + r},${top + h} H${x + barW - r} Q${x + barW},${top + h} ${x + barW},${top + h - r} V${top} Z`;
                return (
                  <g key={s.name}>
                    {/* Larger invisible hit target for the tooltip */}
                    <rect x={x - 1} y={padT} width={barW + 2} height={plotH} fill="transparent">
                      <title>{`${cat}${series.length > 1 ? ` · ${s.name}` : ''}: ${fmt(v, data.unit)}`}</title>
                    </rect>
                    <path d={d} fill={colorFor(s.name, si)} pointerEvents="none" />
                  </g>
                );
              })}
              <text
                x={padL + ci * groupW + groupW / 2}
                y={H - padB + 14}
                fontSize={10}
                fill="#666666"
                textAnchor={rotate ? 'end' : 'middle'}
                transform={rotate ? `rotate(-35 ${padL + ci * groupW + groupW / 2} ${H - padB + 14})` : undefined}
              >
                {cat.length > 18 ? cat.slice(0, 17) + '…' : cat}
              </text>
            </g>
          );
        })}
        <text x={8} y={padT + 4} fontSize={10} fill="#666666">
          {data.unit}
        </text>
      </svg>
    </figure>
  );
}
