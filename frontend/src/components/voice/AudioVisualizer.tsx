"use client";

import { useEffect, useRef } from "react";

/** Draw from the call's existing microphone stream; never acquire a second mic. */
export function AudioVisualizer({ analyser }: { analyser?: AnalyserNode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const bars = new Uint8Array(analyser?.frequencyBinCount ?? 1);
    let frame = 0;
    function draw() {
      if (!canvas || !ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (analyser) {
        analyser.getByteFrequencyData(bars);
        const width = canvas.width / bars.length;
        ctx.fillStyle = "#A8BFA3";
        bars.forEach((value, i) => {
          const height = Math.max(1, value * canvas.height / 255);
          ctx.fillRect(i * width, canvas.height - height, Math.max(1, width - 1), height);
        });
        frame = requestAnimationFrame(draw);
      } else {
        ctx.fillStyle = "#D8C8AD";
        ctx.fillRect(0, canvas.height / 2, canvas.width, 1);
      }
    }
    draw();
    return () => cancelAnimationFrame(frame);
  }, [analyser]);

  return <canvas ref={canvasRef} width={280} height={48} aria-hidden="true" className="w-full max-w-xs" />;
}
