/**
 * Lightweight WebGL1 fragment-shader helpers for Ambient mesh and Visualizer.
 * Runs in a single fullscreen draw call (~0% CPU, silky 60 FPS even on GT 710).
 * Callers cleanly fall back to Canvas2D if initialization returns null.
 */

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type)
  if (!sh) return null
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh)
    return null
  }
  return sh
}

function createProgram(
  gl: WebGLRenderingContext,
  vsSrc: string,
  fsSrc: string
): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  if (!vs || !fs) return null
  const prog = gl.createProgram()
  if (!prog) return null
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog)
    return null
  }
  return prog
}

const FULLSCREEN_VS = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const AMBIENT_FS = `
precision mediump float;
varying vec2 vUv;
uniform float uTime;
uniform float uAspect;
uniform float uLive;
uniform vec3 uColor;

float blob(vec2 p, vec2 c, float r) {
  vec2 d = (p - c) * vec2(uAspect, 1.0);
  return pow(max(0.0, 1.0 - length(d) / r), 2.1);
}

void main() {
  vec2 uv = vUv;
  float t = uTime;
  vec2 c0 = vec2(0.25 + sin(t * 0.9) * 0.14, 0.78 - cos(t * 0.7) * 0.10);
  vec2 c1 = vec2(0.78 + cos(t * 0.65) * 0.14, 0.24 - sin(t * 0.8) * 0.12);
  vec2 c2 = vec2(0.52 + sin(t * 0.55 + 1.8) * 0.20, 0.52 - cos(t * 0.6 + 1.2) * 0.18);

  vec3 col0 = uColor;
  vec3 col1 = clamp(uColor + vec3(0.16, -0.08, 0.08), 0.0, 1.0);
  vec3 col2 = clamp(uColor + vec3(-0.12, 0.14, 0.0), 0.0, 1.0);

  float w0 = blob(uv, c0, 0.85) * mix(0.18, 0.34, uLive);
  float w1 = blob(uv, c1, 0.92) * mix(0.14, 0.28, uLive);
  float w2 = blob(uv, c2, 0.74) * mix(0.09, 0.20, uLive);

  vec3 sum = col0 * w0 + col1 * w1 + col2 * w2;
  float a = clamp(w0 + w1 + w2, 0.0, 0.88);
  gl_FragColor = vec4(sum, a);
}
`

export interface AmbientWebGL {
  render: (time: number, accentRgb: [number, number, number], live: number) => void
  resize: (w: number, h: number) => void
  dispose: () => void
}

export function createAmbientWebGL(canvas: HTMLCanvasElement): AmbientWebGL | null {
  try {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false
    })
    if (!gl) return null
    const prog = createProgram(gl, FULLSCREEN_VS, AMBIENT_FS)
    if (!prog) return null

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

    const aPos = gl.getAttribLocation(prog, 'aPos')
    const uTime = gl.getUniformLocation(prog, 'uTime')
    const uAspect = gl.getUniformLocation(prog, 'uAspect')
    const uLive = gl.getUniformLocation(prog, 'uLive')
    const uColor = gl.getUniformLocation(prog, 'uColor')

    gl.useProgram(prog)
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    let aspect = 1.6
    return {
      resize(w: number, h: number) {
        canvas.width = Math.max(1, w)
        canvas.height = Math.max(1, h)
        aspect = w / Math.max(1, h)
        gl.viewport(0, 0, canvas.width, canvas.height)
      },
      render(time: number, accentRgb: [number, number, number], live: number) {
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.uniform1f(uTime, time)
        gl.uniform1f(uAspect, aspect)
        gl.uniform1f(uLive, live)
        gl.uniform3f(uColor, accentRgb[0] / 255, accentRgb[1] / 255, accentRgb[2] / 255)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      },
      dispose() {
        gl.deleteBuffer(buf)
        gl.deleteProgram(prog)
      }
    }
  } catch {
    return null
  }
}

const VIS_FS = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uSpec;
uniform float uBars;
uniform float uAspect;
uniform vec3 uColor;
uniform int uMode; // 0 = bars, 1 = wave, 2 = radial, 3 = minimal

float sampleLevel(float u) {
  return texture2D(uSpec, vec2(clamp(u, 0.0, 1.0), 0.5)).a;
}

void main() {
  vec2 uv = vUv;
  float alpha = 0.0;

  if (uMode == 0) {
    float idx = floor(uv.x * uBars);
    float local = fract(uv.x * uBars);
    float lvl = sampleLevel((idx + 0.5) / uBars);
    float h = max(0.015, lvl * 0.94);
    float halfW = 0.31;
    float edge = abs(local - 0.5);
    float maskX = 1.0 - smoothstep(halfW - 0.04, halfW + 0.02, edge);
    float maskY = 1.0 - smoothstep(h - 0.01, h + 0.01, uv.y);
    alpha = maskX * maskY * mix(0.42, 0.06, uv.y / max(0.02, h));
  } else if (uMode == 1) {
    float lvl = sampleLevel(uv.x);
    float h = max(0.015, lvl * 0.88);
    float fill = (1.0 - smoothstep(h - 0.008, h + 0.008, uv.y)) * mix(0.42, 0.03, uv.y);
    float line = (1.0 - smoothstep(0.006, 0.022, abs(uv.y - h))) * 0.62;
    alpha = max(fill, line);
  } else if (uMode == 2) {
    vec2 p = vec2((uv.x - 0.5) * uAspect, uv.y);
    float r = length(p);
    float ang = atan(p.y, p.x); // 0..PI above baseline
    float u = clamp(1.0 - ang / 3.14159265, 0.0, 1.0);
    float lvl = sampleLevel(u);
    float baseR = 0.28;
    float outerR = baseR + 0.04 + lvl * 0.54;
    float spokes = abs(fract(u * uBars) - 0.5);
    float mAng = 1.0 - smoothstep(0.24, 0.34, spokes);
    float mRad = smoothstep(baseR - 0.015, baseR, r) * (1.0 - smoothstep(outerR - 0.015, outerR + 0.01, r));
    alpha = mAng * mRad * 0.52;
  } else {
    float idx = floor(uv.x * uBars);
    float local = fract(uv.x * uBars);
    float lvl = sampleLevel((idx + 0.5) / uBars);
    float y = 0.04 + lvl * 0.28;
    float maskX = 1.0 - smoothstep(0.38, 0.44, abs(local - 0.5));
    float maskY = 1.0 - smoothstep(0.012, 0.026, abs(uv.y - y));
    alpha = maskX * maskY * (0.14 + lvl * 0.72);
  }

  gl_FragColor = vec4(uColor * alpha, alpha);
}
`

export interface BarsWebGL {
  render: (levels: Float32Array, accentRgb: [number, number, number], mode: number) => void
  resize: (w: number, h: number) => void
  dispose: () => void
}

export function createBarsWebGL(canvas: HTMLCanvasElement, barCount: number): BarsWebGL | null {
  try {
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false
    })
    if (!gl) return null
    const prog = createProgram(gl, FULLSCREEN_VS, VIS_FS)
    if (!prog) return null

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

    const tex = gl.createTexture()
    const bytes = new Uint8Array(barCount)
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.ALPHA, barCount, 1, 0, gl.ALPHA, gl.UNSIGNED_BYTE, bytes)

    const aPos = gl.getAttribLocation(prog, 'aPos')
    const uSpec = gl.getUniformLocation(prog, 'uSpec')
    const uBars = gl.getUniformLocation(prog, 'uBars')
    const uAspect = gl.getUniformLocation(prog, 'uAspect')
    const uColor = gl.getUniformLocation(prog, 'uColor')
    const uMode = gl.getUniformLocation(prog, 'uMode')

    gl.useProgram(prog)
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
    gl.uniform1i(uSpec, 0)
    gl.uniform1f(uBars, barCount)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

    let aspect = 4.0
    return {
      resize(w: number, h: number) {
        canvas.width = Math.max(1, w)
        canvas.height = Math.max(1, h)
        aspect = w / Math.max(1, h)
        gl.viewport(0, 0, canvas.width, canvas.height)
      },
      render(levels: Float32Array, accentRgb: [number, number, number], mode: number) {
        for (let i = 0; i < barCount; i++) {
          bytes[i] = Math.max(0, Math.min(255, Math.round((levels[i] ?? 0) * 255)))
        }
        gl.bindTexture(gl.TEXTURE_2D, tex)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, barCount, 1, gl.ALPHA, gl.UNSIGNED_BYTE, bytes)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        gl.uniform1f(uAspect, aspect)
        gl.uniform1i(uMode, mode)
        gl.uniform3f(uColor, accentRgb[0] / 255, accentRgb[1] / 255, accentRgb[2] / 255)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      },
      dispose() {
        gl.deleteTexture(tex)
        gl.deleteBuffer(buf)
        gl.deleteProgram(prog)
      }
    }
  } catch {
    return null
  }
}
