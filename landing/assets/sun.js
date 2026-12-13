/*
 * Sunday hero — a sun setting over glowing topographic terrain, drawn by a
 * single fragment shader. No libraries. Scroll and pointer feed uniforms.
 *
 *   <canvas class="sun-canvas" data-sun></canvas>
 *
 * Noise: Ian McEwan / Ashima Arts 3D simplex noise (MIT licence,
 * https://github.com/ashima/webgl-noise).
 */
(function () {
  'use strict';

  const VERT = 'attribute vec2 aPos;void main(){gl_Position=vec4(aPos,0.0,1.0);}';

  const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform float uTime;
uniform float uScroll;
uniform vec2  uMouse;

vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fbm(vec3 p){ float a=0.5,s=0.0; for(int i=0;i<4;i++){ s+=a*snoise(p); p*=2.02; a*=0.5; } return s; }
float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }

// Theme: #0a0e22 twilight ink, #f59e0b amber, #fbbf24 gold, #ea580c orange
const vec3 INK   = vec3(0.039,0.055,0.133);
const vec3 SKY   = vec3(0.063,0.086,0.224);   // upper sky, deep twilight blue
const vec3 SEA_F = vec3(0.090,0.135,0.300);   // sea at the horizon, catches the sky
const vec3 SEA_N = vec3(0.032,0.058,0.150);   // sea close to the viewer
const vec3 AMBER = vec3(0.961,0.620,0.043);
const vec3 GOLD  = vec3(0.984,0.749,0.141);
const vec3 ORNG  = vec3(0.918,0.345,0.047);

void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5*uRes) / uRes.y;
  float t = uTime;
  vec2 m = uMouse * 0.04;

  float horizon = 0.02 + uScroll*0.10 - m.y;
  vec3 col = INK;

  // ---- sky -----------------------------------------------------------------
  float sky = smoothstep(horizon, horizon + 0.9, uv.y);
  col = mix(mix(SKY, ORNG*0.24, 0.62), SKY*0.7, sky);
  vec2 sg = floor(uv*170.0);
  col += step(0.9972, hash(sg)) * (0.4 + 0.4*sin(t*1.7 + hash(sg+7.0)*50.0)) * smoothstep(horizon+0.15, horizon+0.6, uv.y);

  // ---- sun (sinks behind the horizon as you scroll) ----------------------
  vec2 sunC = vec2(0.0 + m.x, horizon + 0.20 - uScroll*0.34);
  float R = 0.21;
  float d = length(uv - sunC);
  float bands = step(0.0, sin((uv.y - sunC.y)*95.0 + t*1.4) + mix(1.6, -0.9, smoothstep(sunC.y - 0.02, sunC.y - R, uv.y)));
  float disc = smoothstep(R, R - 0.003, d) * step(horizon, uv.y);
  vec3 sunCol = mix(ORNG, GOLD, smoothstep(sunC.y - R, sunC.y + R, uv.y));
  col = mix(col, sunCol, disc * bands);
  col += AMBER * exp(-max(d - R, 0.0) * 9.0) * 0.45 * step(horizon, uv.y);
  col += ORNG * exp(-abs(uv.y - horizon) * 40.0) * 0.35;                 // horizon line glow

  // ---- terrain: glowing contour lines in perspective -------------------
  if (uv.y < horizon) {
    float depth = horizon - uv.y;
    float z = 0.35 / depth;                                               // distance into the scene
    vec2 g = vec2((uv.x - m.x*0.5) * z, z - t*0.25);                     // ground-plane coords
    float h = fbm(vec3(g*0.22, t*0.03));
    float lines = h * 9.0;
    float w = fwidthSafe(lines);
    float dl = abs(fract(lines - 0.5) - 0.5);                  // distance to nearest contour
    float contour = 1.0 - smoothstep(0.0, w*1.5, dl);
    float dm = abs(fract(lines/5.0 - 0.5) - 0.5) * 5.0;        // every 5th line is a major one
    float major = 1.0 - smoothstep(0.0, w*2.0, dm);
    float fog = exp(-z*0.10);
    float near = smoothstep(0.0, 0.05, depth);
    vec3 lineCol = mix(ORNG, GOLD, smoothstep(-0.4, 0.6, h));
    vec3 sea = mix(SEA_N, SEA_F, exp(-depth*5.0));                     // lighter toward the horizon
    sea += ORNG * 0.20 * exp(-depth*13.0);                                // warm band where sky meets water
    sea += SKY * 0.35 * (0.5 + 0.5*sin(g.y*3.0 + h*6.0));                  // slow swell
    col = sea;
    col += lineCol * (contour*0.55 + major*0.95) * fog * near;           // wave crests catch the light
    vec2 gp = floor(gl_FragCoord.xy / 2.5);                                 // tiny, screen-sized points
    float glint = step(0.993, hash(gp + floor(t*3.0))) * exp(-abs(uv.x - sunC.x)*6.0) * exp(-depth*4.0);
    col += GOLD * glint * (0.5 + 0.5*sin(t*6.0 + g.x*30.0)) * near * 0.8;   // sparkles under the sun
    // sun reflection streak on the terrain
    float streak = exp(-abs(uv.x - sunC.x) * 9.0) * exp(-depth * 3.5);
    col += AMBER * streak * 0.35 * (0.6 + 0.4*sin(z*14.0 - t*3.0));
  }

  // ---- grade ---------------------------------------------------------------
  col *= 1.0 - 0.45*smoothstep(0.55, 1.3, length(uv*vec2(0.75,1.0)));
  col *= 1.0 - uScroll*0.5;
  gl_FragColor = vec4(col, 1.0);
}
`;
  // fwidth needs OES_standard_derivatives in WebGL1; fall back to a fixed width.
  function fragSource(hasDeriv) {
    const head = hasDeriv
      ? '#extension GL_OES_standard_derivatives : enable\n'
      : '';
    const fw = hasDeriv
      ? 'float fwidthSafe(float v){ return max(fwidth(v), 0.0001); }\n'
      : 'float fwidthSafe(float v){ return 0.04; }\n';
    return head + FRAG.replace('void main(){', fw + 'void main(){');
  }

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn('[sun]', gl.getShaderInfoLog(s)); return null; }
    return s;
  }

  function start(canvas) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) { canvas.classList.add('sun-fallback'); return; }
    const deriv = !!gl.getExtension('OES_standard_derivatives');
    // precision line must come after #extension, so prepend the extension first
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragSource(deriv));
    if (!vs || !fs) { canvas.classList.add('sun-fallback'); return; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.classList.add('sun-fallback'); return; }
    gl.useProgram(prog);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = (n) => gl.getUniformLocation(prog, n);
    const uRes = U('uRes'), uTime = U('uTime'), uScroll = U('uScroll'), uMouse = U('uMouse');

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const scale = Math.min(dpr, Math.sqrt(1.6e6 / Math.max(1, w * h)));   // ~1.6 MP cap
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    resize();
    addEventListener('resize', resize, { passive: true });

    const host = canvas.closest('[data-sun-host]') || canvas.parentElement;
    let mx = 0, my = 0, tx = 0, ty = 0;
    addEventListener('pointermove', (e) => { tx = (e.clientX / innerWidth) * 2 - 1; ty = -((e.clientY / innerHeight) * 2 - 1); }, { passive: true });
    const progress = () => { const r = host.getBoundingClientRect(); return Math.min(1, Math.max(0, -r.top / Math.max(1, r.height))); };

    let visible = true, raf = 0;
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) loop(); }).observe(host);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });
    const t0 = performance.now();
    function frame(now) {
      raf = 0;
      mx += (tx - mx) * 0.05; my += (ty - my) * 0.05;
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, reduce ? 8.0 : (now - t0) / 1000);
      gl.uniform1f(uScroll, progress());
      gl.uniform2f(uMouse, reduce ? 0 : mx, reduce ? 0 : my);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      canvas.classList.add('is-ready');
      if (!reduce) loop();
    }
    function loop() { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame); }
    if (reduce) addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(frame); }, { passive: true });
    loop();
  }

  document.querySelectorAll('canvas[data-sun]').forEach(start);
})();
