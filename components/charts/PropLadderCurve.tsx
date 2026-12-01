"use client";

import type { LadderRung } from "@/lib/playerModel";

/**
 * One player's probability curve, with the uncertainty drawn rather than
 * printed, and the games it rests on shown underneath.
 *
 * The chart exists because the table's honest headline — a 90% range 30-odd
 * points wide — reads as a pair of numbers to skip past. Drawn, it is the
 * loudest thing on the row: the band is the answer, and the curve through it
 * is only its middle. A reader who takes nothing else away should take away
 * that the band is tall.
 *
 * One series, so no legend: the row names the player and the axis names the
 * stat. The grid is recessive, the band carries the accent at low opacity and
 * the curve at full, which is the "one hue plus gray" emphasis form rather
 * than a categorical palette — there are no categories here to tell apart.
 *
 * The rug along the bottom is each actual game. It is deliberately NOT
 * aggregated: ticks that pile up at one value, or scatter across twenty, tell
 * you what kind of player this is in a way a standard deviation does not.
 */

/*
 * The viewBox is sized near how wide the card actually renders, not small and
 * scaled up. A 260-unit box stretched across an 834px card multiplies every
 * font size by three: 7px type arrives as 22px, swamping the chart it labels
 * and colliding with the rug. Drawing at roughly final size keeps the type
 * proportionate at any width, and the max-width below stops it stretching on
 * a desktop.
 */
const W = 620;
const H = 190;
const PAD_L = 42;
const PAD_R = 14;
const PAD_T = 12;
const RUG_H = 22;
const AXIS_H = 18;
const PLOT_H = H - PAD_T - RUG_H - AXIS_H - 10;
const FS = 11;

export function PropLadderCurve({
  rungs,
  observed,
  stat,
}: {
  rungs: LadderRung[];
  observed: number[];
  stat: string;
}) {
  if (rungs.length < 2) return null;

  // The x domain spans the ladder AND the observed games, so a game outside
  // the quoted range is visible rather than clipped away.
  const xs = [...rungs.map((r) => r.line), ...observed];
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  const span = xMax - xMin || 1;
  const x = (v: number) => PAD_L + ((v - xMin) / span) * (W - PAD_L - PAD_R);
  const y = (p: number) => PAD_T + (1 - p) * PLOT_H;

  const curve = rungs.map((r) => `${x(r.line)},${y(r.pOver)}`).join(" ");
  const band =
    rungs.map((r) => `${x(r.line)},${y(r.hi)}`).join(" ") +
    " " +
    [...rungs].reverse().map((r) => `${x(r.line)},${y(r.lo)}`).join(" ");

  const rugY = PAD_T + PLOT_H + 14;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="w-full max-w-[620px]"
      role="img"
      aria-label={`Probability of going over each ${stat} line, with a 90% uncertainty band and the player's ${observed.length} games marked`}
    >
      {/* Recessive reference lines at 0, 50 and 100%. */}
      {[0, 0.5, 1].map((p) => (
        <g key={p}>
          <line
            x1={PAD_L}
            y1={y(p)}
            x2={W - PAD_R}
            y2={y(p)}
            stroke="var(--border)"
            strokeWidth="1"
            opacity={p === 0.5 ? 0.8 : 0.5}
            strokeDasharray={p === 0.5 ? "2 2" : undefined}
          />
          <text
            x={PAD_L - 6}
            y={y(p) + 4}
            fontSize={FS}
            textAnchor="end"
            fill="var(--muted-2)"
          >
            {p * 100}%
          </text>
        </g>
      ))}

      {/* The uncertainty band — the point of the chart. */}
      <polygon points={band} fill="var(--accent)" opacity="0.18" />

      {/* The curve through its middle. */}
      <polyline
        points={curve}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinejoin="round"
      />

      {/* A marker per quoted rung, with the numbers on hover. */}
      {rungs.map((r) => (
        <g key={r.line}>
          <circle
            cx={x(r.line)}
            cy={y(r.pOver)}
            r="4"
            fill="var(--surface)"
            stroke="var(--accent)"
            strokeWidth="2"
          />
          {/* Hit target larger than the mark. */}
          <circle cx={x(r.line)} cy={y(r.pOver)} r="14" fill="transparent">
            <title>
              {`over ${r.line}: ${(r.pOver * 100).toFixed(0)}% (90% range ${(r.lo * 100).toFixed(0)}–${(r.hi * 100).toFixed(0)}%)`}
            </title>
          </circle>
        </g>
      ))}

      {/* Every actual game, one tick each. */}
      {observed.map((v, i) => (
        <line
          key={`${v}-${i}`}
          x1={x(v)}
          y1={rugY}
          x2={x(v)}
          y2={rugY + RUG_H - 9}
          stroke="var(--muted-2)"
          strokeWidth="2"
          opacity="0.7"
        >
          <title>{`one game: ${v} ${stat}`}</title>
        </line>
      ))}
      <text
        x={PAD_L - 6}
        y={rugY + RUG_H - 10}
        fontSize={FS - 1}
        textAnchor="end"
        fill="var(--muted-2)"
      >
        games
      </text>
      <text x={PAD_L} y={H - 4} fontSize={FS} fill="var(--muted-2)">
        {xMin}
      </text>
      <text
        x={W - PAD_R}
        y={H - 4}
        fontSize={FS}
        textAnchor="end"
        fill="var(--muted-2)"
      >
        {xMax} {stat}
      </text>
    </svg>
  );
}
