import { useEffect, useRef } from "react";

const AX_QUADS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[38, 16], [51, 16], [23, 80], [10, 80]],
  [[32.6, 58], [47.2, 58], [41.3, 67], [28.7, 67]],
  [[38, 16], [51, 16], [93, 80], [80, 80]],
  [[80, 16], [93, 16], [74.25, 44.57], [67.75, 34.67]],
  [[56.75, 51.43], [63.25, 61.33], [51, 80], [38, 80]],
];

const SEG = AX_QUADS.flatMap((q) => q.flatMap((a, i) => [...a, ...q[(i + 1) % 4]]));

const VS = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";

const FS = `precision highp float;
uniform vec2 uRes; uniform vec3 uBox; uniform float uAng, uK, uPx; uniform vec4 uS[20];
void main() {
  vec2 p = (vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) - uBox.xy) / uBox.z;
  float sd = 1e9; vec2 off = vec2(0.);
  float qBest = 1e9; vec2 qOff = vec2(0.); bool qIn = true;
  for (int i = 0; i < 20; i++) {
    if (i == 0 || i == 4 || i == 8 || i == 12 || i == 16) { qBest = 1e9; qIn = true; }
    vec4 seg = uS[i];
    vec2 a = seg.xy, b = seg.zw, e = b - a, w = p - a;
    if (e.x * w.y - e.y * w.x < 0.) qIn = false;
    vec2 q = w - e * clamp(dot(w, e) / dot(e, e), 0., 1.);
    float d = length(q) * uBox.z / uPx;
    if (d < qBest) { qBest = d; qOff = q; }
    if (i == 3 || i == 7 || i == 11 || i == 15 || i == 19) {
      float qd = qIn ? -qBest : qBest;
      if (qd < sd) { sd = qd; off = qOff; }
    }
  }
  float dOut = max(sd, 0.);
  vec2 dir = vec2(cos(uAng), sin(uAng));
  vec2 u = (p - vec2(51.5, 48.0)) / vec2(44.0, 36.0);
  float lobe = pow(smoothstep(-.55, .95, dot(u, dir) / (length(u) + .35)), 1.65);
  float face = max(dot(normalize(off + 1e-5), dir), 0.);
  float rim = exp(-dOut / 1.25) * (.05 + 1.0 * lobe * (.25 + .75 * face));
  float glow = exp(-dOut / 24.) * lobe * .32;
  float haze = exp(-dOut / 145.) * lobe * .22;
  float out_ = smoothstep(-.6, .6, sd * uPx);
  vec3 tint = vec3(0.76, 0.88, 1.0);
  vec3 bg = vec3(7. / 255., 8. / 255., 10. / 255.);
  vec3 col = bg + tint * out_ * uK * (rim * 1.0 + glow + haze);
  col += (fract(52.9829 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) * out_ * min(uK, 1.) * 2.0 / 255.;
  gl_FragColor = vec4(col, 1.);
}`;

interface AxBackdropShaderProps {
  active: boolean;
}

/**
 * Zero-seam unified signed-distance backlit AX WebGL shader.
 * DPR capped at 1.0, antialias: false, low-power GPU, auto-pauses past hero,
 * with 10-frame median static SVG fallback and webglcontextlost recovery.
 */
export function AxBackdropShader({ active }: AxBackdropShaderProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const cv = canvasRef.current;
    const staticWrap = staticRef.current;
    if (!cv || !staticWrap) return;

    if (!active) {
      cv.hidden = true;
      staticWrap.classList.remove("on");
      staticWrap.style.opacity = "0";
      return;
    }

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let gl: WebGLRenderingContext | null = null;
    if (!still) {
      try {
        gl = cv.getContext("webgl", { antialias: false, powerPreference: "low-power" });
      } catch {
        gl = null;
      }
    }

    const uniforms: Record<string, WebGLUniformLocation | null> = {};
    let prog: WebGLProgram | null = null;
    let buf: WebGLBuffer | null = null;
    const shaders: WebGLShader[] = [];

    if (gl) {
      prog = gl.createProgram();
      let ok = Boolean(prog);
      if (prog) {
        for (const [type, src] of [
          [gl.VERTEX_SHADER, VS],
          [gl.FRAGMENT_SHADER, FS],
        ] as const) {
          const sh = gl.createShader(type);
          if (!sh) {
            ok = false;
            break;
          }
          shaders.push(sh);
          gl.shaderSource(sh, src);
          gl.compileShader(sh);
          if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
            ok = false;
            break;
          }
          gl.attachShader(prog, sh);
        }
      }
      if (ok && prog) {
        gl.linkProgram(prog);
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          gl.useProgram(prog);
          buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0);
          gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
          for (const n of ["uRes", "uBox", "uAng", "uK", "uPx", "uS"]) {
            uniforms[n] = gl.getUniformLocation(prog, n);
          }
          gl.uniform4fv(uniforms.uS, new Float32Array(SEG));
        } else {
          gl = null;
        }
      } else {
        gl = null;
      }
    }

    let W = 0;
    let H = 0;
    let kh = 0;
    let box: [number, number, number] = [0, 0, 1];
    let staticMode = false;
    let perfDone = false;
    let ptrBound = false;
    let pastHero = false;
    let raf = 0;
    let prev = 0;
    let t0 = performance.now();
    let perfWarm = 0;
    let perfSamples: number[] = [];
    let perfPrev = 0;
    const L = { a: -2.15, va: 0, k: 0, vk: 0 };
    const ptr = { a: 0, at: -1e9 };

    const fade = () => {
      const t = Math.min(1, Math.max(0, window.scrollY / ((H || window.innerHeight) * 1.05 || 1)));
      return 1 - t * t * (3 - 2 * t);
    };

    const ptrHandler = (e: PointerEvent) => {
      if (staticMode || fade() <= 0) return;
      const x = (e.clientX - W / 2) / (kh * 0.6);
      const y = (e.clientY - (H * 0.5 - window.scrollY * 0.28)) / (kh * 0.5);
      if (Math.hypot(x, y) < 0.2) return;
      ptr.a = Math.atan2(y, x);
      ptr.at = performance.now();
    };

    const attachPtr = () => {
      if (ptrBound || still || !gl || staticMode) return;
      window.addEventListener("pointermove", ptrHandler, { passive: true });
      ptrBound = true;
    };

    const detachPtr = () => {
      if (!ptrBound) return;
      window.removeEventListener("pointermove", ptrHandler);
      ptrBound = false;
    };

    const useStatic = () => {
      staticMode = true;
      perfDone = true;
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      detachPtr();
      cv.hidden = true;
      staticWrap.classList.add("on");
      staticWrap.style.opacity = String(fade());
    };

    const sizeCanvas = () => {
      W = window.innerWidth;
      H = window.innerHeight;
      kh = Math.min(H * 0.76, 680, W * 0.88);
      if (staticMode || !gl) return;
      const d = Math.min(window.devicePixelRatio || 1, 1);
      const s = kh / 64;
      cv.width = Math.max(1, Math.round(W * d));
      cv.height = Math.max(1, Math.round(H * d));
      gl.viewport(0, 0, cv.width, cv.height);
      gl.uniform2f(uniforms.uRes, cv.width, cv.height);
      gl.uniform1f(uniforms.uPx, d);
      box = [(W / 2 - 51.5 * s) * d, (H * 0.5 - 48.0 * s) * d, s * d];
    };

    const damp = (c: number, tgt: number, v: number, tm: number, dt: number): [number, number] => {
      const o = 2 / tm;
      const x = o * dt;
      const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const ch = c - tgt;
      const tmp = (v + o * ch) * dt;
      return [tgt + (ch + tmp) * e, (v - o * tmp) * e];
    };

    const drawHero = () => {
      if (staticMode || !gl) return;
      gl.uniform3f(uniforms.uBox, box[0], box[1] - window.scrollY * 0.28 * (cv.width / (W || 1)), box[2]);
      gl.uniform1f(uniforms.uAng, L.a);
      gl.uniform1f(uniforms.uK, L.k * fade());
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const loop = (now: number) => {
      if (staticMode || !active) {
        raf = 0;
        return;
      }
      const rawDt = perfPrev ? now - perfPrev : 0;
      perfPrev = now;
      const dt = Math.min((now - (prev || now)) / 1000, 0.05);
      prev = now;
      const s = (now - t0) / 1000;
      const held = now - ptr.at < 2600;
      let ta = held
        ? ptr.a
        : -1.85 + 1.8 * Math.sin(s / 9 - 0.3) + 0.45 * Math.sin(s / 4.2 + 2.4);
      ta = L.a + Math.atan2(Math.sin(ta - L.a), Math.cos(ta - L.a));
      [L.a, L.va] = damp(L.a, ta, L.va, held ? 1.0 : 2.6, dt);
      [L.k, L.vk] = damp(L.k, 0.95 + 0.15 * Math.sin(s / 4.8), L.vk, 1.8, dt);
      drawHero();

      if (!perfDone && !document.hidden && rawDt > 0 && rawDt < 250) {
        if (perfWarm < 1) {
          perfWarm++;
        } else {
          perfSamples.push(rawDt);
          if (perfSamples.length >= 3 && perfSamples.slice(-3).every((v) => v > 60)) {
            useStatic();
            return;
          }
          if (perfSamples.length >= 10) {
            const median = perfSamples.slice().sort((a, b) => a - b)[5];
            if (median > 20) {
              useStatic();
              return;
            }
            perfDone = true;
          }
        }
      }

      if (fade() > 0) {
        raf = window.requestAnimationFrame(loop);
      } else {
        prev = 0;
        perfPrev = 0;
        raf = 0;
      }
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      useStatic();
    };
    cv.addEventListener("webglcontextlost", onContextLost);

    sizeCanvas();
    if (still || !gl) {
      useStatic();
    } else {
      cv.hidden = false;
      staticWrap.classList.remove("on");
      t0 = performance.now();
      L.k = 0;
      L.vk = 0;
      perfWarm = 0;
      perfSamples = [];
      perfPrev = 0;
      if (fade() > 0) {
        raf = window.requestAnimationFrame(loop);
        attachPtr();
      }
    }

    const onScroll = () => {
      const f = fade();
      if (f <= 0) {
        if (!pastHero) {
          cv.hidden = true;
          detachPtr();
          if (staticMode) staticWrap.style.opacity = "0";
          pastHero = true;
        }
      } else {
        if (pastHero) {
          if (!staticMode && gl) {
            cv.hidden = false;
            attachPtr();
          }
          pastHero = false;
        }
        if (staticMode) {
          staticWrap.style.opacity = String(f);
        } else if (!still && !raf && gl) {
          raf = window.requestAnimationFrame(loop);
        } else if (!raf && gl) {
          drawHero();
        }
      }
    };

    const onResize = () => {
      sizeCanvas();
      onScroll();
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      detachPtr();
      cv.removeEventListener("webglcontextlost", onContextLost);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      if (gl) {
        if (buf) gl.deleteBuffer(buf);
        for (const sh of shaders) gl.deleteShader(sh);
        if (prog) gl.deleteProgram(prog);
      }
    };
  }, [active]);

  return (
    <>
      <canvas ref={canvasRef} className="hero-canvas" aria-hidden="true" />
      <div ref={staticRef} className="hero-static" aria-hidden="true">
        <svg viewBox="0 0 106 96" fill="none">
          <g fill="#0b0d12" stroke="rgba(120,175,255,0.22)" strokeWidth="0.45">
            <polygon points="38,16 51,16 23,80 10,80" />
            <polygon points="32.6,58 47.2,58 41.3,67 28.7,67" />
            <polygon points="38,16 51,16 93,80 80,80" />
            <polygon points="80,16 93,16 74.25,44.57 67.75,34.67" />
            <polygon points="56.75,51.43 63.25,61.33 51,80 38,80" />
          </g>
        </svg>
      </div>
    </>
  );
}
