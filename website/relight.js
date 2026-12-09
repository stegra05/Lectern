// Real-time WebGL2 studio relighting and metric-depth 3D parallax driven by
// Nano Banana 3 camera-space normal maps and monocular depth maps.

const VERT_SRC = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const FRAG_SRC = `#version 300 es
precision highp float;

uniform sampler2D uColor;
uniform sampler2D uNormal;
uniform sampler2D uDepth;
uniform vec2 uPointer;
uniform vec2 uLightUv;
uniform float uParallax;
uniform float uRelight;

in vec2 vUv;
out vec4 outColor;

void main() {
  vec2 uv = vUv;
  if (uParallax > 0.0001) {
    float d0 = texture(uDepth, uv).r;
    vec2 shift = uPointer * uParallax;
    vec2 uv1 = clamp(vUv - shift * (d0 - 0.5), 0.003, 0.997);
    float d1 = texture(uDepth, uv1).r;
    uv = clamp(vUv - shift * ((d0 + d1) * 0.5 - 0.5), 0.003, 0.997);
  }

  vec3 albedo = texture(uColor, uv).rgb;
  vec3 normSample = texture(uNormal, uv).rgb;
  float depth = texture(uDepth, uv).r;

  vec3 N = normalize(normSample * 2.0 - 1.0);
  vec3 V = vec3(0.0, 0.0, 1.0);

  vec3 fragPos = vec3(uv.x, 1.0 - uv.y, depth * 0.35);
  vec3 lightPos = vec3(uLightUv.x, 1.0 - uLightUv.y, 0.64);
  vec3 toLight = lightPos - fragPos;
  float dist = length(toLight);
  vec3 L = toLight / max(dist, 0.001);

  float atten = 1.0 / (1.0 + 1.4 * dist * dist);
  float ndotl = max(dot(N, L), 0.0);

  vec3 H = normalize(L + V);
  float bevelMask = 1.0 - smoothstep(0.85, 0.99, abs(N.z));
  float specBroad = pow(max(dot(N, H), 0.0), 24.0) * 0.11;
  float specCrisp = pow(max(dot(N, H), 0.0), 56.0) * (0.22 + 0.36 * bevelMask);
  float spec = (specBroad + specCrisp) * atten;

  float diffuseGain = mix(1.0, 0.94 + 0.16 * ndotl * atten * 1.4, uRelight);
  vec3 warmTint = vec3(1.0, 0.986, 0.96);
  vec3 lit = albedo * diffuseGain + warmTint * spec * uRelight;

  outColor = vec4(clamp(lit, 0.0, 1.0), 1.0);
}
`

const BUFFER_W = 1280
const BUFFER_H = 720

function compile(gl, type, src) {
  const sh = gl.createShader(type)
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh)
    return null
  }
  return sh
}

function loadTex(gl, src) {
  return new Promise((resolve) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = async () => {
      try {
        if (typeof img.decode === 'function') await img.decode()
      } catch {}
      const tex = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
      resolve({ tex })
    }
    img.onerror = () => resolve(null)
    img.src = src
  })
}

export function createRelightSurface(canvas, { colorSrc, normalSrc, depthSrc }) {
  canvas.width = BUFFER_W
  canvas.height = BUFFER_H

  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  })
  if (!gl) return null

  const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC)
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
  if (!vs || !fs) return null

  const prog = gl.createProgram()
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null

  const buf = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

  const locPos = gl.getAttribLocation(prog, 'aPos')
  gl.enableVertexAttribArray(locPos)
  gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0)

  gl.viewport(0, 0, BUFFER_W, BUFFER_H)
  gl.useProgram(prog)

  const locs = {
    uColor: gl.getUniformLocation(prog, 'uColor'),
    uNormal: gl.getUniformLocation(prog, 'uNormal'),
    uDepth: gl.getUniformLocation(prog, 'uDepth'),
    uPointer: gl.getUniformLocation(prog, 'uPointer'),
    uLightUv: gl.getUniformLocation(prog, 'uLightUv'),
    uParallax: gl.getUniformLocation(prog, 'uParallax'),
    uRelight: gl.getUniformLocation(prog, 'uRelight'),
  }

  let ready = false
  let textures = null
  let lastDrawn = null
  let pendingState = { px: 0, py: 0, lx: 0.4, ly: 0.34, parallax: 0.012, relight: 0.85 }

  function bindTextures() {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, textures[0].tex)
    gl.uniform1i(locs.uColor, 0)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, textures[1].tex)
    gl.uniform1i(locs.uNormal, 1)

    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, textures[2].tex)
    gl.uniform1i(locs.uDepth, 2)
  }

  function draw(state = pendingState, force = false) {
    pendingState = state
    if (!ready || !textures) return
    if (
      !force &&
      lastDrawn &&
      Math.abs(state.px - lastDrawn.px) < 0.0005 &&
      Math.abs(state.py - lastDrawn.py) < 0.0005 &&
      Math.abs(state.lx - lastDrawn.lx) < 0.0005 &&
      Math.abs(state.ly - lastDrawn.ly) < 0.0005
    ) {
      return
    }
    lastDrawn = { px: state.px, py: state.py, lx: state.lx, ly: state.ly }
    gl.uniform2f(locs.uPointer, state.px, state.py)
    gl.uniform2f(locs.uLightUv, state.lx, state.ly)
    gl.uniform1f(locs.uParallax, state.parallax)
    gl.uniform1f(locs.uRelight, state.relight)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  Promise.all([loadTex(gl, colorSrc), loadTex(gl, normalSrc), loadTex(gl, depthSrc)]).then(
    (res) => {
      if (res.some((r) => !r)) return
      textures = res
      ready = true
      bindTextures()
      draw(pendingState, true)
      canvas.classList.add('is-ready')
      canvas.parentElement?.classList.add('has-relight')
    },
  )

  return {
    draw,
    isReady: () => ready,
  }
}
