import { useEffect, useRef } from "react";

/** Twinkling stars, as fractions of the viewport. Visual only, so unseeded randomness is fine. */
const TWINKLERS = Array.from({ length: 14 }, () => ({
  left: `${(Math.random() * 100).toFixed(2)}%`,
  top: `${(Math.random() * 100).toFixed(2)}%`,
  delay: `${(Math.random() * 6).toFixed(2)}s`,
  duration: `${(3 + Math.random() * 4).toFixed(2)}s`,
}));

/**
 * Static stars drawn once to a canvas (and again on resize), plus a few CSS twinklers. Star
 * positions are fractions of the screen, so a resize stretches the field rather than reshuffling it.
 */
export function Starfield() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const stars = Array.from({ length: 260 }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.5 + Math.random() * Math.random() * 1.3,
      a: 0.25 + Math.random() * 0.7,
      // Most stars white, some tinted toward the star's red.
      warm: Math.random() < 0.45,
    }));

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      // Roughly one star per 7000 px², so phones don't look crowded.
      const count = Math.min(stars.length, Math.round((w * h) / 7000));
      for (let i = 0; i < count; i++) {
        const s = stars[i]!;
        ctx.globalAlpha = s.a;
        ctx.fillStyle = s.warm ? "#ffb3a8" : "#ffffff";
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    draw();
    window.addEventListener("resize", draw);
    return () => window.removeEventListener("resize", draw);
  }, []);

  return (
    <div className="starfield" aria-hidden="true">
      <canvas ref={canvasRef} />
      {TWINKLERS.map((t, i) => (
        <span key={i} className="twinkle" style={{ left: t.left, top: t.top, animationDelay: t.delay, animationDuration: t.duration }} />
      ))}
    </div>
  );
}
