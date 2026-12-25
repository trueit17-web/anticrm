import { useEffect, useRef } from "react";

// Falling snow over the page that catches on the tops of table rows. Drawn on
// one canvas that lets every click through.
const ROWS = "tr, .batch-row";
const MAX_STUCK = 500;

interface Flake { x: number; y: number; r: number; speed: number; phase: number }
// A flake lying on a row, placed relative to it so it follows scrolling.
interface Stuck { row: Element; dx: number; r: number; born: number; life: number }

// The part of a row that is really on screen: tables scroll sideways inside
// their wrapper.
function visibleRect(row: Element) {
  const r = row.getBoundingClientRect();
  const box = row.closest("table")?.parentElement?.getBoundingClientRect();
  return { top: r.top, left: box ? Math.max(r.left, box.left) : r.left, right: box ? Math.min(r.right, box.right) : r.right, rowLeft: r.left };
}

// Not hidden under the sticky header, a dialog or anything else.
function uncovered(row: Element, x: number, y: number): boolean {
  const hit = document.elementFromPoint(x, y + 2);
  return !!hit && row.contains(hit);
}

export function NewYearSnow() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let stuck: Stuck[] = [];
    let rows: Element[] = [];
    let scanned = 0;
    let last = performance.now();
    let frame = 0;

    const flake = (anywhere: boolean): Flake => ({
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : -10,
      r: 1.2 + Math.random() * 2.2,
      speed: 25 + Math.random() * 40,
      phase: Math.random() * Math.PI * 2,
    });

    function resize() {
      const ratio = window.devicePixelRatio || 1;
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      flakes = Array.from({ length: Math.min(180, Math.round(width / 9)) }, () => flake(true));
    }

    // Now and then: which rows are on screen, and drop snow from rows that are
    // gone or got covered.
    function scan() {
      rows = [...document.querySelectorAll(ROWS)].filter((row) => {
        const r = row.getBoundingClientRect();
        return r.height > 0 && r.bottom > 0 && r.top < height;
      });
      const onScreen = new Set(rows);
      stuck = stuck.filter((s) => {
        if (!onScreen.has(s.row)) return false;
        const r = visibleRect(s.row);
        const x = r.rowLeft + s.dx;
        return x < r.left || x > r.right || uncovered(s.row, x, r.top);
      });
    }

    function dot(x: number, y: number, rx: number, ry: number, alpha: number) {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    function draw(now: number) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (now - scanned > 400) {
        scanned = now;
        scan();
      }
      const rects = new Map(rows.map((row) => [row, visibleRect(row)]));
      ctx.clearRect(0, 0, width, height);
      // White with a cool outline, so it shows on light tables too.
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "rgba(105, 145, 195, 0.65)";
      ctx.lineWidth = 0.8;

      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const before = f.y;
        f.y += f.speed * dt;
        f.x += Math.sin(now / 900 + f.phase) * 18 * dt;

        let caught = false;
        if (stuck.length < MAX_STUCK) {
          for (const [row, r] of rects) {
            if (before < r.top && f.y >= r.top && f.x > r.left && f.x < r.right) {
              if (Math.random() < 0.18 && uncovered(row, f.x, r.top)) {
                stuck.push({ row, dx: f.x - r.rowLeft, r: f.r, born: now, life: 6000 + Math.random() * 9000 });
                caught = true;
              }
              break;
            }
          }
        }
        if (caught || f.y > height + 10) flakes[i] = flake(false);
        else dot(f.x, f.y, f.r, f.r, 0.9);
      }

      stuck = stuck.filter((s) => now - s.born < s.life);
      for (const s of stuck) {
        const r = rects.get(s.row);
        if (!r) continue;
        const x = r.rowLeft + s.dx;
        if (x < r.left || x > r.right) continue;
        // Melts away over the last quarter of its life.
        const left = 1 - (now - s.born) / s.life;
        dot(x, r.top, s.r * 2.2, s.r, Math.min(1, left * 4));
      }
      ctx.globalAlpha = 1;
      frame = requestAnimationFrame(draw);
    }

    resize();
    window.addEventListener("resize", resize);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className="newyear-snow" aria-hidden="true" />;
}
