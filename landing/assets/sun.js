/*
 * Sunday hero — a ray-traced sun with orbiting agents, drawn by one
 * fragment shader. No libraries. Scroll and pointer feed uniforms.
 *
 *   <canvas class="sun-canvas" data-sun></canvas>
 *
 * The noise function is Ian McEwan / Ashima Arts' 3D simplex noise
 * (MIT licence, https://github.com/ashima/webgl-noise).
 */
(function () {
  'use strict';

  const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

  const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform float uTime;
uniform float uScroll;   // 0 at top of hero, 1 when hero has scrolled away
uniform vec2  uMouse;    // -1..1, eased

// ---- Ashima 3D simplex noise (MIT) ---------------------------------------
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
// ---------------------------------------------------------------------------

float fbm(vec3 p){
  float a=0.5, s=0.0;
  for(int i=0;i<5;i++){ s+=a*snoise(p); p*=2.03; a*=0.5; }
  return s;
}

mat2 rot(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }

vec3 sunRamp(float t){
  // deep ember -> coral -> amber -> white-hot
  vec3 c1=vec3(0.45,0.06,0.02), c2=vec3(1.0,0.36,0.16), c3=vec3(1.0,0.70,0.22), c4=vec3(1.0,0.95,0.80);
  vec3 c = mix(c1,c2,smoothstep(0.0,0.35,t));
  c = mix(c,c3,smoothstep(0.35,0.7,t));
  return mix(c,c4,smoothstep(0.75,1.0,t));
}

float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }

void main(){
  vec2 uv = (gl_FragCoord.xy - 0.5*uRes) / uRes.y;
  float t = uTime;

  // sun rises then drifts up as the hero scrolls away
  float aspect = uRes.x / uRes.y;
  // wide screens: sun sits upper-right, clear of the headline; tall: top-centre
  vec2 sunPos = mix(vec2(0.0, 0.16), vec2(0.22*aspect, 0.12), smoothstep(1.0, 1.6, aspect));
  sunPos += vec2(0.0, uScroll*0.30) + uMouse*0.03;
  float R = (aspect > 1.0 ? 0.24 : 0.19) - uScroll*0.05;
  vec2 p = uv - sunPos;
  float d = length(p);

  // ---- background: night sky to dusk, stars, perspective grid -----------
  vec3 col = mix(vec3(0.018,0.016,0.03), vec3(0.09,0.03,0.05), smoothstep(-0.5,0.4,-uv.y));
  vec2 sg = floor(uv*160.0);
  float star = step(0.9965, hash(sg)) * (0.5+0.5*sin(t*2.0+hash(sg+3.1)*40.0));
  col += star * 0.55 * smoothstep(-0.1,0.4,uv.y);

  float horizon = -0.22 + uScroll*0.05;
  if (uv.y < horizon) {
    float depth = (horizon - uv.y);
    float z = 0.12 / depth;                       // perspective divide
    vec2 g = vec2((uv.x - uMouse.x*0.05) * z, z + t*0.35);
    vec2 gf = abs(fract(g) - 0.5);
    float line = smoothstep(0.035*z, 0.0, min(gf.x, gf.y) * 1.0);
    float fade = smoothstep(0.0, 0.25, depth) * exp(-depth*1.6);
    col += vec3(1.0,0.45,0.18) * line * fade * 0.55;
    col += vec3(0.9,0.3,0.1) * exp(-depth*30.0) * 0.12; // horizon haze
  }

  // ---- corona -------------------------------------------------------------
  float ang = atan(p.y, p.x);
  float rays = fbm(vec3(ang*3.0, d*4.0 - t*0.35, t*0.08));
  float corona = exp(-max(d-R, 0.0)*7.0) * (0.55 + 0.45*rays);
  col += sunRamp(0.55) * corona * 0.9;
  col += vec3(1.0,0.5,0.2) * exp(-d*2.2) * 0.22;   // wide bloom

  // ---- orbit rings + agents (back halves, drawn before the sun) --------
  vec3 rings = vec3(0.0); vec3 ringsFront = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float a = R * (1.55 + fi*0.48);
    float b = a * (0.20 + fi*0.03);
    float tilt = -0.32 + fi*0.24 + uMouse.x*0.05;
    vec2 q = rot(tilt) * p;
    float e = length(q / vec2(a, b));
    float ringD = abs(e - 1.0) * b;
    float ring = smoothstep(0.0025, 0.0, ringD) * 0.35 + exp(-ringD*900.0)*0.25;
    // agents: three satellites per ring
    float agents = 0.0;
    for (int k = 0; k < 3; k++) {
      float th = t*(0.32 - fi*0.07) + fi*1.7 + float(k)*2.094;
      vec2 s = vec2(a*cos(th), b*sin(th));
      float sd = length(q - s);
      agents += exp(-sd*sd*9000.0) * 1.4 + exp(-sd*60.0)*0.08;
    }
    vec3 rc = mix(vec3(1.0,0.62,0.25), vec3(1.0,0.85,0.6), fi/2.0);
    vec3 contrib = rc * (ring + agents);
    if (q.y > 0.0) rings += contrib; else ringsFront += contrib;  // y>0 = far side
  }
  col += rings * (d > R ? 1.0 : 0.0);

  // ---- the sun: ray-traced sphere with boiling plasma --------------------
  if (d < R) {
    float z = sqrt(R*R - d*d);
    vec3 n = normalize(vec3(p, z));
    vec3 sp = n;
    sp.xz = rot(t*0.05 + uMouse.x*0.3) * sp.xz;
    sp.yz = rot(uMouse.y*0.2) * sp.yz;
    float plasma = fbm(sp*3.2 + vec3(0.0, 0.0, t*0.12));
    float cells  = fbm(sp*9.0 - vec3(t*0.2));
    float limb = mix(0.45, 1.0, pow(n.z, 0.5));     // limb darkening (never black)
    float heat = clamp(0.45 + plasma*0.55 + cells*0.18, 0.0, 1.0) * limb;
    vec3 surf = sunRamp(heat*0.85 + 0.15*limb);
    surf += vec3(1.0,0.8,0.5) * pow(1.0 - n.z, 3.0) * 0.6;   // rim light
    float edge = smoothstep(R + 0.0015, R - 0.0025, d);
    col = mix(col, surf, edge);
  }
  col += ringsFront;

  // ---- grade --------------------------------------------------------------
  col *= 1.0 - 0.35*smoothstep(0.6, 1.4, length(uv*vec2(0.8,1.0)));  // vignette
  col = col / (1.0 + col*0.35);                                       // soft tonemap
  col = pow(col, vec3(0.95));
  col *= 1.0 - uScroll*0.55;
  gl_FragColor = vec4(col, 1.0);
}
`;

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn('[sun] shader:', gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  function start(canvas) {
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const gl = canvas.getContext('webgl', { antialias: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) { canvas.classList.add('sun-fallback'); return; }

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) { canvas.classList.add('sun-fallback'); return; }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { canvas.classList.add('sun-fallback'); return; }
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, 'uRes');
    const uTime = gl.getUniformLocation(prog, 'uTime');
    const uScroll = gl.getUniformLocation(prog, 'uScroll');
    const uMouse = gl.getUniformLocation(prog, 'uMouse');

    // Render at a capped resolution: the shader is per-pixel, so this is the
    // main performance lever. Smaller screens get more, big screens less.
    let scale = 1;
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      const px = w * h * dpr * dpr;
      const budget = 1.6e6;                       // ~1.6 MP per frame
      scale = Math.min(dpr, Math.sqrt(budget / Math.max(1, w * h)));
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      gl.viewport(0, 0, canvas.width, canvas.height);
      void px;
    }
    resize();
    window.addEventListener('resize', resize, { passive: true });

    const host = canvas.closest('[data-sun-host]') || canvas.parentElement;
    let mx = 0, my = 0, tx = 0, ty = 0;
    window.addEventListener('pointermove', (e) => {
      tx = (e.clientX / innerWidth) * 2 - 1;
      ty = -((e.clientY / innerHeight) * 2 - 1);
    }, { passive: true });

    function scrollProgress() {
      const r = host.getBoundingClientRect();
      return Math.min(1, Math.max(0, -r.top / Math.max(1, r.height)));
    }

    let visible = true;
    new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) loop(); })
      .observe(host);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) loop(); });

    const t0 = performance.now();
    let raf = 0;
    function frame(now) {
      raf = 0;
      mx += (tx - mx) * 0.05; my += (ty - my) * 0.05;
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, reduce ? 12.0 : (now - t0) / 1000);
      gl.uniform1f(uScroll, scrollProgress());
      gl.uniform2f(uMouse, reduce ? 0 : mx, reduce ? 0 : my);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      canvas.classList.add('is-ready');
      if (!reduce) loop();
    }
    function loop() {
      if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
    }
    if (reduce) {
      // one still frame, redrawn on scroll so the sun still "rises"
      addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(frame); }, { passive: true });
    }
    loop();
  }

  document.querySelectorAll('canvas[data-sun]').forEach(start);
})();
