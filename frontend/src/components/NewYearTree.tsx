import { useState } from "react";
import { NewYearSnow } from "./NewYearSnow";
import { isNewYearSeason } from "../lib/season";

// A decorated tree in the corner for the holidays, with falling snow. Each can
// be put away (remembered in this browser).
const HIDDEN_KEY = "newYearTreeHidden";
const SNOW_KEY = "newYearSnow";

// Fir tiers, bottom to top, so each upper one overlaps the one below. The
// bottom edge is scalloped into branch tips.
const TIERS = [
  "M100 118 C122 160 150 196 184 222 Q168 222 160 230 Q146 220 134 233 Q120 222 108 236 Q100 226 92 236 Q80 222 66 233 Q54 220 40 230 Q32 222 16 222 C50 196 78 160 100 118Z",
  "M100 80 C118 116 142 148 168 170 Q154 171 147 179 Q135 170 123 183 Q112 173 100 186 Q88 173 77 183 Q65 170 53 179 Q46 171 32 170 C58 148 82 116 100 80Z",
  "M100 46 C114 74 132 100 152 118 Q140 119 133 127 Q122 118 112 131 Q100 120 88 131 Q78 118 67 127 Q60 119 48 118 C68 100 86 74 100 46Z",
  "M100 26 C110 46 122 64 136 76 Q126 76 120 84 Q110 76 100 88 Q90 76 80 84 Q74 76 64 76 C78 64 90 46 100 26Z",
];

const GARLANDS = ["M76 66 Q102 86 126 68", "M62 104 Q104 136 142 104", "M48 154 Q100 190 158 152", "M32 207 Q102 246 172 206"];

// [x, y] of the bulbs, sitting on the garlands.
const BULBS: [number, number][] = [
  [82, 71], [94, 76], [107, 76], [119, 72],
  [70, 110], [84, 118], [99, 120], [115, 119], [130, 112],
  [58, 161], [73, 168], [90, 172], [108, 171], [126, 167], [145, 160],
  [44, 214], [60, 221], [80, 226], [101, 227], [122, 225], [142, 220], [160, 214],
];
const BULB_COLORS = ["#ffd66b", "#ff6b6b", "#7fd6ff", "#fff3d6"];

// [x, y, radius, colour] of the baubles.
const BAUBLES: [number, number, number, string][] = [
  [92, 52, 5, "#d7343f"],
  [116, 100, 6.5, "#e8b04a"],
  [78, 96, 5.5, "#3f7fd0"],
  [66, 142, 6.5, "#d7343f"],
  [104, 152, 7.5, "#e8b04a"],
  [138, 146, 6, "#8e56c2"],
  [56, 196, 7, "#3f7fd0"],
  [96, 204, 6.5, "#d7343f"],
  [134, 198, 7.5, "#e9e6dc"],
  [162, 212, 5, "#d7343f"],
];

export function NewYearTree() {
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN_KEY) === "1");
  // Off at first for those who asked the system for less motion.
  const [snow, setSnow] = useState(() => {
    const saved = localStorage.getItem(SNOW_KEY);
    return saved ? saved === "1" : !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });
  if (!isNewYearSeason()) return null;

  function toggleSnow() {
    localStorage.setItem(SNOW_KEY, snow ? "0" : "1");
    setSnow(!snow);
  }

  const snowControls = (
    <>
      {snow && <NewYearSnow />}
      <button
        type="button"
        className={`newyear-snow-toggle${snow ? "" : " newyear-snow-off"}`}
        onClick={toggleSnow}
        aria-pressed={snow}
        title={snow ? "Выключить снег" : "Включить снег"}
        aria-label={snow ? "Выключить снег" : "Включить снег"}
      >
        ❄
      </button>
    </>
  );

  function setAway(away: boolean) {
    localStorage.setItem(HIDDEN_KEY, away ? "1" : "0");
    setHidden(away);
  }

  if (hidden) {
    return (
      <>
        {snowControls}
        <button type="button" className="newyear-show" onClick={() => setAway(false)} title="Показать ёлку" aria-label="Показать ёлку">
          🎄
        </button>
      </>
    );
  }

  return (
    <>
      {snowControls}
      <div className="newyear-tree">
        <button type="button" className="newyear-hide" onClick={() => setAway(true)} title="Убрать ёлку" aria-label="Убрать ёлку">
          ×
        </button>
        <svg viewBox="0 0 200 280" role="img" aria-label="Новогодняя ёлка">
          <defs>
            <linearGradient id="ny-fir" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#2f8f5b" />
              <stop offset="1" stopColor="#0f4a32" />
            </linearGradient>
            <radialGradient id="ny-shine" cx="0.35" cy="0.3" r="0.75">
              <stop offset="0" stopColor="#fff" stopOpacity="0.85" />
              <stop offset="0.35" stopColor="#fff" stopOpacity="0.15" />
              <stop offset="1" stopColor="#000" stopOpacity="0.3" />
            </radialGradient>
            <radialGradient id="ny-glow">
              <stop offset="0" stopColor="#ffd66b" stopOpacity="0.85" />
              <stop offset="1" stopColor="#ffd66b" stopOpacity="0" />
            </radialGradient>
          </defs>

          <ellipse cx="100" cy="266" rx="92" ry="11" fill="#eef4fb" opacity="0.9" />
          <rect x="88" y="222" width="24" height="42" rx="3" fill="#6b4226" />

          {TIERS.map((d) => (
            <path key={d} d={d} fill="url(#ny-fir)" stroke="#0b3a27" strokeWidth="1.5" strokeLinejoin="round" />
          ))}
          {/* snow on the branch tips */}
          <g stroke="#eef6ff" strokeWidth="3" strokeLinecap="round" fill="none" opacity="0.85">
            <path d="M20 221 Q30 217 38 219 M162 219 Q171 217 180 221 M36 169 Q45 166 52 167 M148 167 Q156 166 164 169" />
            <path d="M51 117 Q58 115 65 116 M135 116 Q142 115 149 117 M67 75 Q73 73 78 74 M122 74 Q127 73 133 75" />
          </g>

          <g fill="none" stroke="#f3d68a" strokeWidth="1.6" opacity="0.8">
            {GARLANDS.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>

          {BAUBLES.map(([x, y, r, color]) => (
            <g key={`${x}-${y}`}>
              <rect x={x - 1.8} y={y - r - 2.4} width="3.6" height="3" fill="#d9b25a" />
              <circle cx={x} cy={y} r={r} fill={color} />
              <circle cx={x} cy={y} r={r} fill="url(#ny-shine)" />
            </g>
          ))}

          {BULBS.map(([x, y], i) => (
            <circle
              key={`${x}-${y}`}
              className="newyear-bulb"
              cx={x}
              cy={y + 2}
              r="3.2"
              fill={BULB_COLORS[i % BULB_COLORS.length]}
              style={{ color: BULB_COLORS[i % BULB_COLORS.length], animationDelay: `${(i % 4) * 0.45}s` }}
            />
          ))}

          <circle className="newyear-halo" cx="100" cy="24" r="22" fill="url(#ny-glow)" />
          <path d="M100 8 L104.6 18.6 L116 19.6 L107.4 27.2 L110 38.4 L100 32.4 L90 38.4 L92.6 27.2 L84 19.6 L95.4 18.6Z" fill="#ffd257" stroke="#b9842a" strokeWidth="1.2" strokeLinejoin="round" />

          {/* presents */}
          <g stroke="#f6e3ab" strokeWidth="4">
            <rect x="34" y="240" width="34" height="26" rx="2" fill="#c0303b" stroke="none" />
            <path d="M51 240 V266 M34 250 H68" />
            <rect x="132" y="246" width="30" height="21" rx="2" fill="#2f66ad" stroke="none" />
            <path d="M147 246 V267" />
            <rect x="62" y="252" width="22" height="17" rx="2" fill="#7b46ad" stroke="none" />
            <path d="M73 252 V269" />
          </g>
          <g fill="none" stroke="#f6e3ab" strokeWidth="2.5">
            <path d="M51 240 C40 228 36 240 51 240 C66 240 62 228 51 240" />
            <path d="M147 246 C138 236 134 246 147 246 C160 246 156 236 147 246" />
          </g>
        </svg>
      </div>
    </>
  );
}
