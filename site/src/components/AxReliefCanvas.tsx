import { useEffect, useRef } from "react";

/**
 * True WebGL1 GLSL Fragment Shader rendering the monumental black-on-black
 * sculpted AX Shared-Spine relief.
 * Computes exact signed distance to the 5 AX quads in fragment space and lights
 * the matte obsidian bevel with an orbiting pure silver-white studio key light
 * plus gentle cursor parallax and whisper-subtle sapphire ambient falloff.
 * Zero 2D wireframe outline strokes.
 */

const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
varying vec2 vUv;

uniform vec2 uRes;
uniform float uTime;
uniform vec2 uMouse;
uniform float uScrollFade;

// Exact signed distance to a convex CCW 4-vertex polygon (2D)
float sdQuad(vec2 p, vec2 v0, vec2 v1, vec2 v2, vec2 v3) {
  vec2 e0 = v1 - v0, e1 = v2 - v1, e2 = v3 - v2, e3 = v0 - v3;
  vec2 p0 = p - v0,  p1 = p - v1,  p2 = p - v2,  p3 = p - v3;

  vec2 pq0 = p0 - e0 * clamp(dot(p0, e0) / dot(e0, e0), 0.0, 1.0);
  vec2 pq1 = p1 - e1 * clamp(dot(p1, e1) / dot(e1, e1), 0.0, 1.0);
  vec2 pq2 = p2 - e2 * clamp(dot(p2, e2) / dot(e2, e2), 0.0, 1.0);
  vec2 pq3 = p3 - e3 * clamp(dot(p3, e3) / dot(e3, e3), 0.0, 1.0);

  float s = sign(e0.x * e3.y - e0.y * e3.x);
  vec2 d = min(
    min(
      vec2(dot(pq0, pq0), s * (p0.x * e0.y - p0.y * e0.x)),
      vec2(dot(pq1, pq1), s * (p1.x * e1.y - p1.y * e1.x))
    ),
    min(
      vec2(dot(pq2, pq2), s * (p2.x * e2.y - p2.y * e2.x)),
      vec2(dot(pq3, pq3), s * (p3.x * e3.y - p3.y * e3.x))
    )
  );
  return -sqrt(d.x) * sign(d.y);
}

// Smooth union for cohesive sculpted bevel transitions
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

// Exact official Alexel Studio AX Shared-Spine Monogram mapped to normalized [-1..1]
float mapAX(vec2 p) {
  // Convert SVG viewBox (0..106, 0..96) centered at (53, 48) with Y flipped up
  float d1 = sdQuad(p, vec2(-0.3125, 0.6667), vec2(-0.0417, 0.6667), vec2(-0.6250, -0.6667), vec2(-0.8958, -0.6667));
  float d2 = sdQuad(p, vec2(-0.4250, -0.2083), vec2(-0.1208, -0.2083), vec2(-0.2438, -0.3958), vec2(-0.5063, -0.3958));
  float d3 = sdQuad(p, vec2(-0.3125, 0.6667), vec2(-0.0417, 0.6667), vec2(0.8333, -0.6667), vec2(0.5625, -0.6667));
  float d4 = sdQuad(p, vec2(0.5625, 0.6667), vec2(0.8333, 0.6667), vec2(0.4427, 0.0715), vec2(0.3073, 0.2777));
  float d5 = sdQuad(p, vec2(0.0781, -0.0715), vec2(0.2135, -0.2777), vec2(-0.0417, -0.6667), vec2(-0.3125, -0.6667));

  float d = min(min(d1, d2), d3);
  d = min(d, min(d4, d5));
  return smin(d, min(d1, d3), 0.008);
}

void main() {
  vec2 frag = gl_FragCoord.xy;
  vec2 uv = (frag - 0.5 * uRes) / min(uRes.x, uRes.y);

  // Monumental centered scale matching sculpted gallery relief
  float scale = mix(1.42, 1.18, clamp(uRes.x / 1600.0, 0.0, 1.0));
  vec2 parallax = (uMouse - 0.5) * 0.04;
  vec2 p = uv * scale - parallax;

  float d = mapAX(p);

  // Estimate bevel surface normal via finite differences
  vec2 eps = vec2(0.004, 0.0);
  vec2 grad = vec2(
    mapAX(p + eps.xy) - mapAX(p - eps.xy),
    mapAX(p + eps.yx) - mapAX(p - eps.yx)
  );
  float gLen = max(length(grad), 0.0001);
  vec2 n2 = grad / gLen;

  // Orbiting studio key light + secondary gentle counter-rim light
  float a1 = uTime * 0.28 + 0.65;
  vec2 l1 = vec2(cos(a1) * 0.92, sin(a1 * 0.85) * 0.78) + (uMouse - 0.5) * 0.35;
  float a2 = a1 + 3.14159;
  vec2 l2 = vec2(cos(a2) * 0.85, sin(a2 * 0.7) * 0.7);

  float keyProx = exp(-length(p - l1) * 1.42);
  float fillProx = exp(-length(p - l2) * 1.9);

  // Pure #0A0A0A base obsidian ground
  vec3 col = vec3(0.0392, 0.0392, 0.0392);

  // Soft outer volumetric silver-white rim halo pooling softly from beveled edge
  float outerHalo = exp(-max(d, 0.0) * 11.5) * (1.0 - smoothstep(-0.02, 0.005, -d));
  float wideBloom = exp(-max(d, 0.0) * 4.2) * 0.38;

  // Directional grazing factor so only sides facing the orbiting light catch silver sheen
  vec2 dir1 = normalize(l1 - p + vec2(0.0001));
  vec2 dir2 = normalize(l2 - p + vec2(0.0001));
  float rimDir1 = pow(clamp(dot(n2, dir1) * 0.5 + 0.5, 0.0, 1.0), 2.1);
  float rimDir2 = pow(clamp(dot(n2, dir2) * 0.5 + 0.5, 0.0, 1.0), 2.6);

  vec3 silver = vec3(0.92, 0.95, 0.99);
  vec3 obsidianBlue = vec3(0.28, 0.44, 0.68);

  // Sculpted interior relief (matte dark obsidian with soft bevel catching grazing light)
  float inside = smoothstep(0.004, -0.004, d);
  float bevel = exp(-abs(d) * 28.0);
  float interiorRidge = smoothstep(-0.14, 0.0, d);

  // Deep matte face slightly lifted from #0A0A0A so silhouette breathes cleanly
  vec3 faceCol = vec3(0.048, 0.050, 0.056)
    + silver * (0.045 * keyProx * interiorRidge + 0.015 * fillProx)
    + obsidianBlue * (0.028 * wideBloom);

  // Chiseled edge catchlight — smooth volumetric gradient, never a sharp flat outline
  float edgeSheen = bevel * (0.28 * keyProx * (0.35 + 0.65 * rimDir1) + 0.11 * fillProx * rimDir2);
  vec3 haloCol = silver * (outerHalo * (0.26 * keyProx * (0.3 + 0.7 * rimDir1) + 0.085 * fillProx * rimDir2))
    + silver * (wideBloom * 0.055 * keyProx)
    + obsidianBlue * (wideBloom * 0.075 * (0.4 + 0.6 * fillProx));

  col = mix(col + haloCol, faceCol + silver * edgeSheen, inside);

  // Subtle radial vignette keeps outer frame velvety obsidian black
  float vig = smoothstep(1.55, 0.35, length(uv));
  col = mix(vec3(0.0392, 0.0392, 0.0392), col, vig * uScrollFade + (1.0 - vig) * 0.0);

  // Anti-banding dither for silky smooth dark OLED gradients
  float dither = fract(sin(dot(frag, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  col += dither / 255.0;

  gl_FragColor = vec4(col, 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export function AxReliefCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: true,
      powerPreference: "low-power",
      depth: false,
      stencil: false,
    });
    if (!gl) {
      canvas.setAttribute("data-fallback", "true");
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      canvas.setAttribute("data-fallback", "true");
      return;
    }

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      canvas.setAttribute("data-fallback", "true");
      return;
    }

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const aPos = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "uRes");
    const uTime = gl.getUniformLocation(prog, "uTime");
    const uMouse = gl.getUniformLocation(prog, "uMouse");
    const uScrollFade = gl.getUniformLocation(prog, "uScrollFade");

    gl.useProgram(prog);

    let rafId = 0;
    let mx = 0.5;
    let my = 0.5;
    let tx = 0.5;
    let ty = 0.5;
    let width = 0;
    let height = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = Math.max(1, Math.floor(window.innerWidth * dpr));
      height = Math.max(1, Math.floor(window.innerHeight * dpr));
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    };

    const onMove = (e: MouseEvent) => {
      if (window.innerWidth > 0 && window.innerHeight > 0) {
        tx = e.clientX / window.innerWidth;
        ty = 1.0 - e.clientY / window.innerHeight;
      }
    };

    const render = (now: number) => {
      mx += (tx - mx) * 0.045;
      my += (ty - my) * 0.045;
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const scrollNorm = Math.max(0, Math.min(1, window.scrollY / maxScroll));
      const scrollFade = Math.max(0.24, 1.0 - window.scrollY / Math.max(window.innerHeight * 1.4, 960));

      // Monumental GPU scroll zoom-in + subtle upward drift behind the entire journey
      if (!reduced) {
        const sc = 1.0 + scrollNorm * 0.24;
        const ty = -scrollNorm * 36;
        canvas.style.transform = `scale(${sc.toFixed(4)}) translate3d(0, ${ty.toFixed(1)}px, 0)`;
      }

      gl.uniform2f(uRes, width, height);
      gl.uniform1f(uTime, reduced ? 1.2 : now * 0.001);
      gl.uniform2f(uMouse, mx, my);
      gl.uniform1f(uScrollFade, scrollFade);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (!reduced) {
        rafId = window.requestAnimationFrame(render);
      }
    };

    resize();
    window.addEventListener("resize", resize);
    window.addEventListener("mousemove", onMove, { passive: true });
    rafId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", onMove);
      gl.deleteBuffer(buf);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(prog);
    };
  }, []);

  return (
    <>
      <canvas className="ax-relief-canvas" ref={canvasRef} aria-hidden="true" />
      {/* Static obsidian fallback when WebGL is disabled */}
      <svg className="ax-relief-fallback" viewBox="0 0 106 96" fill="none" aria-hidden="true">
        <polygon points="38,16 51,16 23,80 10,80" />
        <polygon points="32.6,58 47.2,58 41.3,67 28.7,67" />
        <polygon points="38,16 51,16 93,80 80,80" />
        <polygon points="80,16 93,16 74.25,44.57 67.75,34.67" />
        <polygon points="56.75,51.43 63.25,61.33 51,80 38,80" />
      </svg>
    </>
  );
}
