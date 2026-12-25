// The holiday version of the leaders' wreaths: a fir wreath, decorated in the
// colour of the place. 1st wears a Santa hat, 2nd and 3rd a star, 4th and 5th
// get the greenery and berries only.

interface Colors { base: string; highlight: string; shadow: string }

// Needle sprigs laid round a circle, in two greens.
const SPRIGS = Array.from({ length: 30 }, (_, i) => ({ deg: i * 12, dark: i % 2 === 0 }));
const NEEDLES = "M0 0 L4.2 -2.6 M0 0 L4.8 0 M0 0 L4.2 2.6 M1.6 0 L3.6 -3.6 M1.6 0 L3.6 3.6";

function at(deg: number, radius = 15): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [radius * Math.cos(rad), radius * Math.sin(rad)];
}

export function HolidayWreath({ rank, colors }: { rank: 1 | 2 | 3 | 4 | 5; colors?: Colors }) {
  const podium = rank <= 3 && colors;
  return (
    <svg
      className={`week-leader-wreath${rank === 1 ? " week-leader-wreath-gold" : ""}${podium ? "" : " week-leader-wreath-small"}`}
      viewBox={podium ? "-20 -22 40 42" : "-20 -20 40 40"}
      aria-hidden="true"
      style={{ ["--wreath-glow" as string]: colors?.shadow ?? "rgba(190, 225, 255, 0.5)" }}
    >
      <g fill="none" strokeLinecap="round" strokeWidth="1.1">
        {SPRIGS.map(({ deg, dark }) => {
          const [x, y] = at(deg, dark ? 14.4 : 15.4);
          return <path key={deg} d={NEEDLES} stroke={dark ? "#1d6b43" : "#3aa66a"} transform={`translate(${x} ${y}) rotate(${deg + 98})`} />;
        })}
      </g>

      {podium ? (
        <>
          {[-18, 22, 158, 198].map((deg) => {
            const [x, y] = at(deg);
            return (
              <g key={deg}>
                <circle cx={x} cy={y} r="2.4" fill={colors.base} />
                <circle cx={x - 0.7} cy={y - 0.8} r="0.8" fill={colors.highlight} />
              </g>
            );
          })}
          {/* bow at the foot of the wreath */}
          <g fill={colors.base} stroke={colors.highlight} strokeWidth="0.4" strokeLinejoin="round">
            <path d="M0 15 L-7 11.5 L-7 18 Z M0 15 L7 11.5 L7 18 Z" />
            <path d="M-1 16 L-4 21 M1 16 L4 21" stroke={colors.base} strokeWidth="1.6" fill="none" />
            <circle cx="0" cy="15" r="1.9" />
          </g>
          {rank === 1 ? (
            <g transform="rotate(-10 0 -15)">
              <path d="M-9 -13 Q-5 -23 3 -21.5 Q10 -20 12 -13.5 Q7 -17 6 -13 Z" fill="#cc2f3a" />
              <rect x="-10" y="-14.5" width="18" height="3.6" rx="1.8" fill="#fff" />
              <circle cx="12" cy="-12.6" r="2.3" fill="#fff" />
            </g>
          ) : (
            <path
              d="M0 -20.5 L1.6 -16.9 L5.5 -16.5 L2.6 -13.9 L3.4 -10 L0 -12 L-3.4 -10 L-2.6 -13.9 L-5.5 -16.5 L-1.6 -16.9Z"
              fill={colors.base}
              stroke={colors.highlight}
              strokeWidth="0.6"
              strokeLinejoin="round"
            />
          )}
        </>
      ) : (
        <g fill="#d7343f">
          {[-90, 30, 150].map((deg) => {
            const [x, y] = at(deg);
            return <circle key={deg} cx={x} cy={y} r="2" />;
          })}
        </g>
      )}
    </svg>
  );
}
