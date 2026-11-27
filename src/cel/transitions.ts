/**
 * transitions.ts — Motivated GLSL3 cinema transitions with 2x2 VRAM parking.
 *
 * Ports four physical/optical fullscreen-triangle transitions from the
 * cinematic-webgl-craft library:
 *   - wash      (1.45s): wave lip, Beer-Lambert murk, Worley lace foam, drain droplets
 *   - daybreak  (1.85s): half-res 40-tap Golden-Angle cat's-eye bokeh + 12-tap cleanup + sparkles
 *   - slam      (0.55s): pre-contact squeeze, radial pressure wave & zoom impulse
 *   - portal-in (0.95s): projective homography zoom into the live 3D ocean
 *
 * All internal render targets park at 2x2 whenever `!active` (zero idle VRAM).
 * Respects `prefers-reduced-motion: reduce` (0.25s clean crossfade).
 */
import * as THREE from 'three';

export type TransitionKind = 'wash' | 'daybreak' | 'slam' | 'portal-in';

export const TRANSITION_DURATIONS: Record<TransitionKind, number> = {
  wash: 1.45,
  daybreak: 1.85,
  slam: 0.55,
  'portal-in': 0.95,
};

const REDUCED_MOTION_DUR = 0.25;
const SLAM_IMPACT_P = 0.285;
const SPARKLE_COLS = 34;
const SPARKLE_ROWS = 20;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const invLerp = (a: number, b: number, v: number): number => clamp01((v - a) / (b - a));
const smoothstep = (t: number): number => {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
};
const smootherstep = (t: number): number => {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

// ---------------------------------------------------------------------------
// Shared GLSL3 fullscreen-triangle snippets (no #version; Three adds GLSL3)
// ---------------------------------------------------------------------------

const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAG_HEAD = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
uniform float uTime;
`;

const GLSL_HASH = /* glsl */ `
float hash11(float p){p=fract(p*.1031);p*=p+33.33;p*=p+p;return fract(p);}
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
float hash13(vec3 p3){p3=fract(p3*.1031);p3+=dot(p3,p3.zyx+31.32);return fract((p3.x+p3.y)*p3.z);}
vec2 hash21(float p){vec3 p3=fract(vec3(p)*vec3(.1031,.1030,.0973));p3+=dot(p3,p3.yzx+33.33);return fract((p3.xx+p3.yz)*p3.zy);}
vec2 hash22(vec2 p){vec3 p3=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));p3+=dot(p3,p3.yzx+33.33);return fract((p3.xx+p3.yz)*p3.zy);}
`;

const GLSL_NOISE =
  GLSL_HASH +
  /* glsl */ `
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return mix(mix(hash12(i),hash12(i+vec2(1.,0.)),f.x),mix(hash12(i+vec2(0.,1.)),hash12(i+vec2(1.,1.)),f.x),f.y);}
float vnoise(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);
 return mix(mix(mix(hash13(i),hash13(i+vec3(1.,0.,0.)),f.x),mix(hash13(i+vec3(0.,1.,0.)),hash13(i+vec3(1.,1.,0.)),f.x),f.y),mix(mix(hash13(i+vec3(0.,0.,1.)),hash13(i+vec3(1.,0.,1.)),f.x),mix(hash13(i+vec3(0.,1.,1.)),hash13(i+vec3(1.,1.,1.)),f.x),f.y),f.z);}
float fbm(vec2 p){float a=.5,s=0.;mat2 m=mat2(.8,.6,-.6,.8);for(int i=0;i<5;i++){s+=a*vnoise(p);p=m*p*2.03;a*=.5;}return s;}
float fbm(vec3 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vnoise(p);p=p*2.03+vec3(1.7,9.2,3.1);a*=.5;}return s;}
`;

const GLSL_COLOR = /* glsl */ `
vec3 toLin(vec3 c){return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(.04045,c));}
vec3 toSrgb(vec3 c){c=max(c,0.);return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
float luma(vec3 c){return dot(c,vec3(.2126,.7152,.0722));}
`;

const GLSL_WATER_GLASS = /* glsl */ `
float ss(float a, float b, float x){ return smoothstep(a, b, x); }

float rivulets(vec2 q, float d, float p){
  float h = 0.;
  for (int L = 0; L < 2; L++) {
    float n = L == 0 ? 7. : 13.;
    float x = q.x * n + float(L) * 3.7;
    float id0 = floor(x);
    for (int j = -1; j <= 1; j++) {
      float id = id0 + float(j);
      vec2 r = hash22(vec2(id, 17. + float(L)));
      if (r.x < .22) continue;
      float life = ss(0., .12, d) * (1. - ss(.62 + .2 * r.y, .80 + .17 * r.y, p));
      float me = .20 * sin(q.y * (5. + 5. * r.x) + id * 1.7) + .09 * sin(q.y * 17. + id) + .3 * (vnoise(vec2(q.y * 3., id)) - .5);
      float cx = id + .5 + me + (r.y - .5) * .4;
      float wd = (L == 0 ? .115 : .085) * (.6 + .6 * r.y) * (.7 + .5 * vnoise(vec2(q.y * 6. + p * 9., id * 3.))) * mix(1., .45, ss(.5, .9, p));
      float e = (x - cx) / wd;
      float bead = .65 + .55 * ss(.35, .8, vnoise(vec2(q.y * 9. + p * (10. + 8. * r.x), id * 5.)));
      h = max(h, life * bead * sqrt(max(0., 1. - e * e)) * wd * (L == 0 ? 1. : .8));
    }
  }
  return h * 1.2;
}

float beads(vec2 q, float n, float seed, float d, float big, float p){
  vec2 x = q * n;
  x.x += .5 * mod(floor(x.y), 2.);
  vec2 id = floor(x), f = fract(x) - .5;
  vec2 r = hash22(id + seed), r2 = hash22(id + seed + 9.);
  if (r.x < big) return 0.;
  float dry = .60 + .36 * r.y;
  float rad = (.13 + .30 * r2.y * r2.y) * (1. - ss(dry - .20, dry, p));
  rad *= ss(.00, .10, d - .05 * r2.x);
  vec2 c = (r2 - .5) * .34;
  vec2 e = f - c;
  e.x *= 1. + .25 * (r.x - .5);
  e.y *= mix(1., .82, r2.x);
  float wob = 1. + .14 * (vnoise(normalize(e + 1e-4) * 1.3 + id * 7.) - .5);
  float h = rad * rad * wob - dot(e, e);
  return h > 0. ? sqrt(h) / n * 1.5 : 0.;
}

float sliders(vec2 q, float n, float seed, float p){
  float x = q.x * n;
  float id = floor(x);
  float h = 0.;
  for (int j = -1; j <= 1; j++) {
    float c = id + float(j);
    vec2 r = hash22(vec2(c, seed)), r2 = hash22(vec2(c, seed + 5.));
    float t0 = .42 + .18 * r.y;
    float t = (p - t0) * 2.6;
    if (t < 0. || r.x < .25) continue;
    float go = t * (.42 + .4 * r2.y) + .05 * sin(t * 9. + c) + .035 * sin(t * 21. + c * 2.);
    float y = 1.12 - .35 * r2.x - go * 1.15;
    float sx = c + .5 + (r2.x - .5) * .5 + .12 * sin(y * 9. + c) + .06 * sin(y * 23.);
    vec2 e = vec2((x - sx) / n, q.y - y);
    float rad = (.010 + .014 * r2.y) * (1. - ss(.80, .97, p));
    e.y *= e.y > 0. ? .62 : 1.;
    float a = rad * rad - dot(e, e);
    h = max(h, a > 0. ? sqrt(a) : 0.);
    float tx = c + .5 + (r2.x - .5) * .5 + .12 * sin(q.y * 9. + c) + .06 * sin(q.y * 23.);
    float above = q.y - y;
    if (above > 0. && above < .55) {
      float cell = q.y * 64.;
      vec2 b = hash22(vec2(floor(cell), c + seed));
      float rr = .0048 * b.x * b.x * (1. - above / .55) * (1. - ss(.7, .92, p));
      vec2 g = vec2((x - tx) / n + (b.y - .5) * .006, (fract(cell) - .5) / 64.);
      float z = rr * rr * 1.6 - dot(g, g);
      h = max(h, z > 0. ? sqrt(z) : 0.);
      h = max(h, .0016 * ss(rad * .62, 0., abs(x - tx) / n) * ss(.28, 0., above));
    }
  }
  return h * 1.35;
}
`;

// ---------------------------------------------------------------------------
// Shaders for Copy, Fade, Mip, Wash, Daybreak, Slam, Portal-In
// ---------------------------------------------------------------------------

const COPY_FRAG = /* glsl */ `
uniform sampler2D tA;
void main(){ o = texture(tA, vUv); }
`;

const FADE_FRAG = /* glsl */ `
uniform sampler2D tA, tB;
uniform float p;
void main(){
  o = mix(texture(tA, vUv), texture(tB, vUv), smoothstep(0.0, 1.0, p));
}
`;

const MIP_FRAG =
  GLSL_COLOR +
  /* glsl */ `
uniform sampler2D tA;
void main(){
  o = vec4(toLin(clamp(texture(tA, vUv).rgb, 0.0, 1.0)), 1.0);
}
`;

const WASH_HEIGHT_FRAG =
  GLSL_NOISE +
  GLSL_WATER_GLASS +
  /* glsl */ `
uniform float p, uAsp;
float lip(vec2 q){
  float k = clamp(p / .36, 0., 1.);
  k = k * (.55 + .45 * k);
  vec2 dir = normalize(vec2(.34, 1.));
  float s = dot(q, dir);
  float F = mix(-.30, 2.05 + .30 * (uAsp - 1.78), k);
  return F - s + .10 * (fbm(q * 2.3 + vec2(p * 2., 0.)) - .5) * 2. + .030 * sin(q.x * 9. + p * 20.) + .018 * (vnoise(q * 13.) - .5);
}
float drain(vec2 q){
  float k = clamp((p - .40) / .46, 0., 1.);
  k = k * k * (3. - 2. * k);
  float L = mix(1.32, -.55, k);
  float col = .30 * (fbm(vec2(q.x * 2.1, 3.)) - .5) * 2.
            + .17 * (vnoise(vec2(q.x * 9. + .35 * sin(q.y * 5.), 9.)) - .5) * 2. * ss(.40, .6, p)
            + .05 * (vnoise(vec2(q.x * 26. + .3 * sin(q.y * 9.), 4.)) - .5);
  return q.y - L - col;
}
float sheet(vec2 q, float a, float d){
  float c = ss(-.005, .16, a) * ss(.02, -.14, d);
  vec2 fl = vec2(p * 1.6, p > .4 ? (p - .4) * 3.2 : -p * 2.2);
  vec2 w = vec2(fbm(q * 2. + fl), fbm(q * 2. + fl + 5.2));
  float wv = fbm(q * vec2(3.2, 2.2) + w * 1.4 + fl * 1.3) + .35 * vnoise(q * vec2(17., 8.) + w * 4. + fl * 4.);
  float st = vnoise(vec2(q.x * 30. + 3. * w.x, q.y * 2.5 + fl.y * 2.));
  float lipB = ss(0., .05, a) * ss(.22, .05, a) * .55 + ss(.02, -.02, d) * ss(-.10, -.02, d) * .28;
  return c * (.35 + .85 * wv + .18 * st * ss(.38, .55, p)) + lipB * c;
}
void main(){
  vec2 q = vUv * vec2(uAsp, 1.);
  float a = lip(q);
  float d = p > .36 ? drain(q) : -1.;
  float s = 0., w = 0.;
  if (a > -.02 && d < .05) s = sheet(q, a, d) * .085;
  if (p > .40 && d > -.05) {
    w = rivulets(q, d, p) * .11;
    w = max(w, sliders(q, 11., 3., p));
    w = max(w, beads(q, 17., 1., d, .42, p));
    w = max(w, beads(q, 38., 4., d, .45, p));
    w = max(w, beads(q, 84., 8., d, .62, p));
  }
  o = vec4(s, w, a, d);
}
`;

const WASH_COMPOSITE_FRAG =
  GLSL_COLOR +
  GLSL_NOISE +
  /* glsl */ `
uniform sampler2D tA, tB, mA, mB, tH;
uniform float p, uAsp;
float ss(float a, float b, float x){ return smoothstep(a, b, x); }
vec2 worley(vec2 x){
  vec2 n = floor(x), f = fract(x);
  float d1 = 9., d2 = 9.;
  for (int j = -1; j <= 1; j++)
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(i, j);
      vec2 o2 = .15 + .7 * hash22(n + g);
      float d = dot(g + o2 - f, g + o2 - f);
      if (d < d1) { d2 = d1; d1 = d; }
      else if (d < d2) d2 = d;
    }
  return sqrt(vec2(d1, d2));
}
void main(){
  vec2 q = vUv * vec2(uAsp, 1.);
  vec4 h4 = texture(tH, vUv);
  float a = h4.z, d = h4.w;
  bool dryA = a < -.012 && p < .4;
  bool gone = p > .985;
  if (dryA) {
    float sh = exp((a + .012) * 16.);
    vec3 c = toLin(clamp(texture(tA, vUv).rgb, 0., 1.));
    if (sh < .004) { o = texture(tA, vUv); return; }
    c *= 1. - .30 * sh * ss(0., .08, p);
    o = vec4(toSrgb(c), 1.);
    return;
  }
  if (gone) { o = texture(tB, vUv); return; }
  vec2 tx = 1. / vec2(textureSize(tH, 0));
  float e = tx.y;
  vec2 hl = texture(tH, vUv - vec2(tx.x, 0.)).xy;
  vec2 hr = texture(tH, vUv + vec2(tx.x, 0.)).xy;
  vec2 hd = texture(tH, vUv - vec2(0., tx.y)).xy;
  vec2 hu = texture(tH, vUv + vec2(0., tx.y)).xy;
  vec3 h0 = vec3(h4.xy, h4.x + h4.y);
  vec2 sm = hl + hr + hd + hu;
  if (h0.z <= 0. && sm.x + sm.y <= 0. && p > .4) {
    o = texture(tB, vUv);
    return;
  }
  vec2 gs = vec2(hr.x - hl.x, hu.x - hd.x) / (2. * e);
  vec2 gw = vec2(hr.y - hl.y, hu.y - hd.y) / (2. * e);
  vec2 g = gs + gw;
  float isW = ss(0., .0012, h0.y);
  vec3 n = normalize(vec3(-g, 1.));
  float thick = clamp(h0.x / .085, 0., 2.);
  vec2 off = -gs * .055 * clamp(.5 + thick, 0., 1.6) - clamp(gw, -2.5, 2.5) * .085 * isW;
  off = clamp(off, -.35, .35);
  vec2 uv = vUv + off / vec2(uAsp, 1.);
  uv = abs(uv);
  uv = 1. - abs(1. - uv);
  float lod = clamp(thick * 1.5 + length(gs) * 1.4 - .4, 0., 4.5);
  float sw = ss(.36, .44, p + .02 * (vnoise(q * 4.) - .5));
  vec3 ca = p < .46 ? vec3(
    textureLod(mA, uv - .0025 * n.xy, lod).r,
    textureLod(mA, uv, lod).g,
    textureLod(mA, uv + .0025 * n.xy, lod).b
  ) : vec3(0.);
  vec3 cb = p > .34 ? vec3(
    textureLod(mB, uv - .0025 * n.xy, lod).r,
    textureLod(mB, uv, lod).g,
    textureLod(mB, uv + .0025 * n.xy, lod).b
  ) : vec3(0.);
  vec3 c = mix(ca, cb, sw);
  float depth = thick * ss(0., .3, a) * ss(.03, -.25, d);
  float murk = ss(.18, .36, p) * (1. - ss(.45, .66, p));
  vec3 ab = exp(-depth * vec3(1.25, .36, .30) * (.55 + 1.6 * murk));
  vec3 sc = mix(vec3(.010, .10, .125), vec3(.06, .30, .33), ss(.2, 1.1, thick + n.y * .6));
  c = c * ab + sc * (1. - ab.g) * mix(1.4, .92, murk);
  vec3 body = mix(
    vec3(.012, .085, .105),
    vec3(.07, .33, .36),
    ss(.15, 1.15, thick + n.y * .7 + .35 * (vnoise(q * 6. + vec2(0., -p * 3.)) - .5))
  );
  float bw = fbm(vec2(q.x * 1.6 + 1.4 * vnoise(q * 2.6 + p * 2.), q.y * 5.2 - p * (p < .4 ? 3. : -3.)));
  body *= .55 + .95 * bw + .5 * dot(n, normalize(vec3(-.35, .75, .2)));
  c = mix(c, body, .72 * murk * ss(.0, .5, depth));
  vec3 L = normalize(vec3(-.35, .75, .55)), hv = normalize(L + vec3(0., 0., 1.));
  float fr = pow(1. - n.z, 3.5);
  vec3 sky = mix(vec3(.25, .42, .5), vec3(.95, 1., 1.), ss(-.3, .9, n.y));
  c = mix(c, sky, clamp(fr * .75, 0., .6) * (isW > 0. ? .75 : 1.));
  float sp = pow(max(dot(n, hv), 0.), isW > .5 ? 90. : 140.);
  c += vec3(1., .99, .96) * sp * (isW > .5 ? .85 : .55 * ss(0., .3, thick));
  if (isW > 0.) {
    float rim = ss(.45, 1.6, length(gw));
    c *= 1. - .50 * rim * ss(-.2, .9, n.y) * isW;
    c += isW * rim * ss(.1, .9, -n.y) * vec3(.16, .18, .19);
  }
  float foam = 0.;
  if (d < .06 && a > -.02 && p < .84) {
    vec2 fq = q + vec2(-p * .55, p < .4 ? -p * 1.1 : (p - .4) * 1.5);
    vec2 wq = fq + .16 * vec2(fbm(fq * 3.1), fbm(fq * 3.1 + 9.)) + .028 * vec2(vnoise(fq * 19.), vnoise(fq * 19. + 4.));
    float ht = ss(.28, .66, fbm(fq * 4.7 + 11.));
    vec2 w1 = worley(wq * 13.), w2 = worley(wq * 31. + 3.), w3 = worley(wq * 70.);
    float lace = ss(.03 + .26 * ht, .0, w1.y - w1.x) * .8 + ss(.05 + .34 * ht, .0, w2.y - w2.x) * .75 * (.35 + .65 * ht);
    float fizz = ss(.46, .16, w3.x) * .75 * (.3 + .7 * ht) + ss(.3, .05, w2.x) * .3;
    float pat = fbm(fq * vec2(3.4, 4.2) + 2.);
    float nearLip = exp(-max(a, 0.) * 9.), trail = exp(-max(a, 0.) * 2.0);
    float edgeD = exp(-abs(d + .05) * 15.) * ss(.42, .5, p) * (1. - ss(.66, .82, p));
    float amt = nearLip * 1.35 + trail * .75 * ss(.35, .65, pat) + murk * .95 * ss(.42, .68, pat) + edgeD * .55 * ss(.35, .6, pat);
    amt *= ss(-.012, .02, a) * ss(.03, -.03, d);
    float brk = .35 + 1.1 * ss(.3, .62, fbm(fq * 9.));
    foam = clamp(amt * (.25 + lace * brk + fizz * brk) - .18, 0., 1.);
    foam = max(foam, ss(.035, .0, a) * ss(-.012, .004, a) * (.55 + .45 * fizz) * .9);
    float fs = .70 + .30 * clamp(vnoise(fq * 30.) + .6 * n.y + .25 * w2.x, 0., 1.);
    c = mix(c, vec3(.90, .945, .955) * fs, foam * .96);
  }
  float cover = ss(-.012, .0, a);
  vec3 base = toLin(clamp((p < .4 ? texture(tA, vUv) : texture(tB, vUv)).rgb, 0., 1.));
  float wet = p < .4 ? cover : clamp(ss(0., .0010, h0.z), 0., 1.);
  wet = max(wet, foam);
  c = mix(base, c, wet * (1. - ss(.955, .985, p)));
  o = vec4(toSrgb(min(c, vec3(1.))), 1.);
}
`;

const BOKEH40_FRAG =
  GLSL_NOISE +
  /* glsl */ `
uniform sampler2D tM;
uniform float uR, uAsp, uHi, uExp;
uniform vec2 uDrift;
void main(){
  float j = hash12(gl_FragCoord.xy) * 6.2831;
  float sy = float(textureSize(tM, 0).y);
  float lod = max(0., log2(max(1e-5, uR) * sy / 4.6));
  vec3 s = vec3(0.);
  float w = 0.;
  vec2 fc = vUv - .5;
  float cat = clamp(length(fc * vec2(1., .8)) * 1.15, 0., .75);
  vec2 cd = normalize(fc + 1e-5);
  for (int i = 0; i < 40; i++) {
    float f = (float(i) + .5) / 40.;
    float a = float(i) * 2.399963 + j;
    vec2 d = vec2(cos(a), sin(a)) * sqrt(f);
    d -= cd * dot(d, cd) * cat * .45;
    vec3 c = textureLod(tM, clamp(vUv + uDrift + d * uR * vec2(1. / uAsp, 1.), 0.001, 0.999), lod).rgb;
    float l = dot(c, vec3(.2126, .7152, .0722));
    float k = 1. + uHi * l * l * l;
    c *= 1. + uExp * l * l;
    s += c * k;
    w += k;
  }
  o = vec4(s / max(w, 1e-4), 1.);
}
`;

const CLEANUP12_FRAG = /* glsl */ `
uniform sampler2D tM;
uniform float uR, uAsp;
void main(){
  vec3 s = texture(tM, vUv).rgb;
  float w = 1.;
  for (int i = 0; i < 12; i++) {
    float f = (float(i) + .5) / 12.;
    float a = float(i) * 2.399963;
    s += texture(tM, clamp(vUv + vec2(cos(a), sin(a)) * sqrt(f) * uR * vec2(1. / uAsp, 1.), 0.001, 0.999)).rgb;
    w += 1.;
  }
  o = vec4(s / w, 1.);
}
`;

const SPARKLE_VERT =
  /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 position;
out vec2 vQ;
flat out vec3 vC;
flat out float vSoft;
flat out vec2 vCat;
uniform sampler2D tM;
uniform float p, uAsp, uTime;
` +
  GLSL_NOISE +
  /* glsl */ `
float ss(float a, float b, float x){ return smoothstep(a, b, x); }
void main(){
  float i = float(gl_InstanceID);
  vec2 id = vec2(mod(i, ${SPARKLE_COLS}.0), floor(i / ${SPARKLE_COLS}.0));
  vec2 h = hash22(id + 1.), h2 = hash22(id + 51.);
  vec2 c = (id + .5 + (h - .5) * 1.1) / vec2(${SPARKLE_COLS}.0, ${SPARKLE_ROWS}.0);
  vec3 col = textureLod(tM, c, 4.2).rgb;
  float l = dot(col, vec3(.2126, .7152, .0722));
  vec3 far = textureLod(tM, c, 6.6).rgb;
  float lf = dot(far, vec3(.2126, .7152, .0722));
  float keep = ss(.03, .42, (l - .62 * lf) * 1.15 + .16 * (h2.x - .5)) * step(.34, fract(h.x * 7. + h2.y * 3.));
  float big = step(.80, h2.y) * ss(.25, .8, l);
  float on = ss(.10 + .10 * h.x, .34 + .10 * h.x, p);
  float off = 1. - ss(.70 + .10 * h2.y, .92 + .06 * h2.x, p);
  float shrink = ss(.34 + .08 * h.y, .84 + .10 * h2.x, p);
  float R = mix(.020 + .034 * h2.y + .050 * big, .0015 + .0011 * h.x, shrink) * mix(.25, 1., ss(.08, .36, p));
  vec2 dr = vec2((h.x - .5) * .16 + .10 * sin(p * 5. + h2.x * 6.28) * .5, (h.y - .35) * .22) * ss(.05, 1., p)
          + vec2(.015 * sin(uTime * .4 + h.x * 6.), .015 * cos(uTime * .33 + h.y * 6.));
  vec2 q = (c * 2. - 1.) * vec2(uAsp, 1.);
  q *= 1. + .22 * ss(.1, 1., p) * (.4 + h2.y);
  q += dr * 2.;
  float area = pow(.030 / max(R, .0012), .70);
  float a = keep * on * off * mix(.62, .30, shrink) * min(area, 5.5);
  vec3 tint = mix(max(mix(vec3(l), col, 2.3), 0.) / max(l, .05) * .5, mix(vec3(1., .72, .42), vec3(.75, .86, 1.), h2.x), shrink * .75);
  vC = tint * a * (.45 + .8 * h2.y);
  vQ = position;
  vSoft = clamp(2.2 / (R * 1080. * .25), .03, 1.);
  vec2 cd = q / vec2(uAsp, 1.);
  float cat = min(.42, length(cd) * .34) * (1. - shrink);
  vec2 n = normalize(cd + 1e-5);
  vec2 P = position * R;
  P -= n * dot(P, n) * cat;
  if (a < .0005) {
    gl_Position = vec4(2.);
    return;
  }
  gl_Position = vec4((q + P * 1.06) / vec2(uAsp, 1.), 0., 1.);
  vCat = n * cat;
}
`;

const SPARKLE_FRAG = /* glsl */ `
precision highp float;
in vec2 vQ;
flat in vec3 vC;
flat in float vSoft;
flat in vec2 vCat;
out vec4 o;
void main(){
  float r = length(vQ) * 1.06;
  float d = 1. - smoothstep(1. - vSoft, 1., r);
  float ring = .82 + .30 * smoothstep(.62, .95, r) * (1. - vSoft);
  float onion = 1. + .03 * sin(r * 26.);
  float core = mix(1., exp(-r * r * 3.) * 2.2, smoothstep(.35, .9, vSoft));
  o = vec4(vC * d * ring * onion * core, 0.);
}
`;

const DAYBREAK_COMPOSITE_FRAG =
  GLSL_COLOR +
  GLSL_NOISE +
  /* glsl */ `
uniform sampler2D tA, tB, mA, mB, hA, hB, tS;
uniform float p, uAsp, uRA, uRB, uWA, uWB, uGlow, uExpA;
float ss(float a, float b, float x){ return smoothstep(a, b, x); }
vec3 glow(vec2 uv){
  vec3 s = vec3(0.);
  float w = 0.;
  for (int i = -4; i <= 4; i++) {
    float f = float(i) / 4.;
    float k = exp(-f * f * 2.2);
    vec3 c = textureLod(mA, clamp(uv + vec2(f * .30 / uAsp * 1.78, 0.), 0.001, 0.999), 5.5).rgb;
    float l = dot(c, vec3(.3, .55, .15));
    s += c * l * l * k;
    c = textureLod(mA, clamp(uv + vec2(f * .10, f * .07), 0.001, 0.999), 4.5).rgb;
    l = dot(c, vec3(.3, .55, .15));
    s += c * l * l * l * k * 1.1;
    w += k;
  }
  return s / w;
}
void main(){
  vec3 c = vec3(0.);
  float n = hash12(gl_FragCoord.xy) - .5;
  if (uWA > 0.) {
    vec3 s = toLin(clamp(texture(tA, vUv).rgb, 0., 1.));
    vec3 b = texture(hA, vUv).rgb;
    vec3 a = mix(s, b, ss(.0012, .0045, uRA));
    c += a * uWA * uExpA;
  }
  if (uWB > 0.) {
    vec3 s = toLin(clamp(texture(tB, vUv).rgb, 0., 1.));
    vec3 b = texture(hB, vUv).rgb;
    vec3 a = mix(s, b, ss(.0012, .0045, uRB));
    c += a * uWB;
  }
  if (uGlow > 0.) {
    vec3 g = glow(vUv + vec2(0., -.01 * p));
    g += .55 * textureLod(mA, vUv, 6.5).rgb * vec3(1.05, .95, .85);
    float br = .75 + .25 * fbm(vec2(vUv.x * 2. + p, vUv.y * 5.));
    c += g * uGlow * br * vec3(1.06, .94, .78);
  }
  vec3 sp = texture(tS, vUv).rgb;
  c += sp;
  float k = ss(0., .12, p) * (1. - ss(.86, .985, p));
  vec3 soft = c / (1. + max(max(c.r, max(c.g, c.b)) - .82, 0.));
  c = mix(c, min(soft, 1.), k);
  c *= 1. + n * .02 * k;
  o = vec4(toSrgb(min(c, 1.)), 1.);
}
`;

const SLAM_FRAG =
  GLSL_COLOR +
  GLSL_NOISE +
  /* glsl */ `
uniform sampler2D tA, tB;
uniform float uK, uTau, uAsp, uRing, uDust, uEnd;
uniform vec2 uC, uShake;
uniform float uRot, uZoom;
uniform mat3 uH;
uniform float uFace;
float sm5(float t){
  t = clamp(t, 0., 1.);
  return t * t * t * (t * (t * 6. - 15.) + 10.);
}
vec3 paperTone(vec2 p){
  float f = fbm(p * vec2(70., 64.)) - .5;
  float g = vnoise(p * 430.) - .5;
  float m = fbm(p * 3.) - .5;
  return vec3(.848, .838, .812) * (1. + f * .045 + g * .03 + m * .03);
}
float fibre(vec2 q, float n, float seed, float tau, float px){
  float a = atan(q.y, q.x);
  float u = (a / 6.28318 + .5) * n;
  float acc = 0.;
  for (int j = -1; j <= 1; j++) {
    float id = mod(floor(u) + float(j), n);
    vec2 h = hash22(vec2(id, seed)), h2 = hash22(vec2(id + 40., seed * 3.));
    float rr = .05 + (.25 + 1.25 * h.x) * (1. - exp(-tau * (2.2 + 2. * h2.y)));
    float an = ((id + .2 + .6 * h.y) / n - .5) * 6.28318 + (h2.x - .5) * .25 * tau;
    vec2 c = rr * vec2(cos(an), sin(an));
    vec2 d = q - c;
    float ro = an + (h2.y - .5) * 3. + tau * (h.y - .5) * 16.;
    d = mat2(cos(ro), sin(ro), -sin(ro), cos(ro)) * d;
    float len = .006 + .020 * h2.x * h2.x;
    d.y += d.x * d.x * (h.x - .5) * 50.;
    float w = .0011 + .0008 * h2.y;
    float s = smoothstep(w + px, w - px * .4, abs(d.y)) * smoothstep(len, len * .6, abs(d.x));
    acc = max(acc, s * (.4 + .6 * h.y));
  }
  return acc;
}
void main(){
  vec2 asp = vec2(uAsp, 1.);
  if (uTau < 0.) {
    vec2 d = vUv - uC;
    float z = 1. + .16 * uK * uK + .62 * uK * uK * uK * uK;
    float blur = .16 * uK * uK * uK;
    vec3 c = vec3(0.);
    float j = hash12(gl_FragCoord.xy);
    if (uK < .02) {
      c = toLin(clamp(texture(tA, uC + d / z).rgb, 0., 1.));
    } else {
      for (int i = 0; i < 10; i++) {
        float f = (float(i) + j) / 10. - .5;
        c += toLin(clamp(texture(tA, clamp(uC + d / (z * (1. + blur * f)), 0., 1.)).rgb, 0., 1.));
      }
      c *= .1;
    }
    float rim = smoothstep(.25, .75, length(d * vec2(1., .8)));
    float occ = 1. - .60 * sm5(uK) * rim;
    vec3 q = uH * vec3(vUv * 2. - 1., 1.);
    vec2 uv = q.xy / q.z;
    vec2 e2 = min(uv, 1. - uv) * vec2(uAsp, 1.);
    float e = min(e2.x, e2.y);
    float soft = .004 + .05 * uK;
    float face = q.z > 0. ? smoothstep(-soft, soft, e) : 0.;
    float sh = q.z > 0. ? exp(-max(-e, 0.) * (14. - 6. * uK)) : 0.;
    c *= occ * (1. - .62 * sh * uFace * uK);
    vec3 av = vec3(0.);
    for (int i = 0; i < 5; i++) {
      av += toLin(clamp(texture(tA, vec2(.5 + .11 * float(i - 2), .5 + .05 * float((i * 2) % 5 - 2))).rgb, 0., 1.));
    }
    av /= 5.;
    vec3 hue = clamp(av / max(luma(av), .12), .75, 1.3);
    vec3 pt = paperTone((vUv - uC) * asp * (1.5 - .5 * uK)) * (1. - .10 * (1. - uK));
    pt *= mix(hue, vec3(1.), .35 + .65 * smoothstep(.5, 1., uK));
    pt *= mix(clamp(luma(av) / .84, .72, 1.02), 1., smoothstep(.55, 1., uK));
    pt *= 1. - .16 * rim * uK;
    pt *= .94 + .06 * smoothstep(0., .3, e);
    c = mix(c, pt, face * uFace);
    o = vec4(toSrgb(c), 1.);
    return;
  }
  vec2 d0 = (vUv - .5) * asp;
  float cr = cos(uRot), sr = sin(uRot);
  d0 = mat2(cr, sr, -sr, cr) * d0 / uZoom;
  vec2 uv = d0 / asp + .5 + uShake;
  vec2 q = (uv - uC) * asp;
  float r = length(q);
  vec2 dir = q / max(r, 1e-4);
  float x = r - uRing;
  float amp = exp(-uTau * 2.6);
  float env = exp(-x * x * 38.) * amp;
  float wob = sin(x * 34.) * env;
  float g = (cos(x * 34.) * 34. - 2. * 38. * x * sin(x * 34.)) * env / 34.;
  vec2 off = dir * g * .0085;
  vec2 bu = uv - off / asp;
  vec3 b = toLin(clamp(texture(tB, clamp(bu, 0., 1.)).rgb, 0., 1.));
  vec3 pt = paperTone(q);
  float front = uDust;
  float n = fbm(q * 9.) * .5 + vnoise(q * 120.) * .22 + vnoise(q * 330.) * .28;
  float age = (front - r) * 2.1 + .55;
  float press = smoothstep(n - .10, n + .34, age - .12);
  press = mix(press, 1., uEnd);
  float lb = luma(b);
  float ink = 1. - lb;
  float take = mix(press, smoothstep(.0, .7, press), ink);
  vec3 c = mix(pt, b, take);
  float fresh = press * (1. - smoothstep(.55, 2.1, age)) * (1. - uEnd);
  vec2 px = 1.4 / max(uRes, vec2(1.));
  float lx = luma(texture(tB, clamp(bu + vec2(px.x, 0.), 0., 1.)).rgb)
           - luma(texture(tB, clamp(bu - vec2(px.x, 0.), 0., 1.)).rgb);
  float ly = luma(texture(tB, clamp(bu + vec2(0., px.y), 0., 1.)).rgb)
           - luma(texture(tB, clamp(bu - vec2(0., px.y), 0., 1.)).rgb);
  c *= 1. + fresh * .30 * (lx * .6 - ly);
  c *= 1. - .10 * fresh * (1. - n);
  c *= 1. + dot(dir, normalize(vec2(-.5, .85))) * g * .16 + wob * .03;
  c *= 1. - .10 * exp(-uTau * 5.) * smoothstep(.2, 1.2, r);
  float dr = .16 + 1.5 * (1. - exp(-uTau * 2.4));
  float a = atan(q.y, q.x);
  vec2 pol = vec2(cos(a), sin(a)) * 2.2;
  float dx = (r - dr) / (.10 + .34 * uTau);
  float re = exp(-dx * dx * (dx > 0. ? 3.2 : 1.1)) * exp(-uTau * 2.7) * (1. - uEnd);
  if (re > .006) {
    float dn = fbm(vec3(pol * 1.6, r * 5. - uTau * 3.5)) * .65 + fbm(vec3(pol * 5., r * 13. - uTau * 5.)) * .35;
    float ring = re * smoothstep(.30, .72, dn);
    c = mix(c, vec3(.36, .335, .30) * (.7 + .7 * dn), clamp(ring * .85, 0., .8));
  }
  float fade = exp(-uTau * 1.5) * (1. - smoothstep(.75, 1.1, uTau));
  if (fade > .01) {
    float pxr = 1.2 / max(uRes.y, 1.);
    float s1 = fibre(q, 61., 3., uTau, pxr);
    float s2 = fibre(q, 37., 11., uTau * .8, pxr);
    vec2 so = vec2(.006, -.012) * (1. + uTau);
    float shd = max(fibre(q + so, 61., 3., uTau, pxr * 4.), fibre(q + so, 37., 11., uTau * .8, pxr * 4.));
    c *= 1. - .38 * shd * fade;
    c = mix(c, vec3(.50, .48, .45), max(s1, s2) * fade * .95);
  }
  if (uEnd >= 1.) { o = vec4(texture(tB, vUv).rgb, 1.); return; }
  o = vec4(toSrgb(c), 1.);
}
`;

const PORTAL_COMPOSITE_FRAG =
  GLSL_COLOR +
  /* glsl */ `
uniform sampler2D tTop, tBase, tMip;
uniform mat3 uH;
uniform float uA;
uniform vec3 uShade;
void main(){
  vec4 base = texture(tBase, vUv);
  vec3 q = uH * vec3(vUv * 2. - 1., 1.);
  vec2 uv = q.xy / q.z;
  vec2 gx = dFdx(uv), gy = dFdy(uv);
  vec2 g = vec2(length(vec2(gx.x, gy.x)), length(vec2(gx.y, gy.y))) + 1e-9;
  vec2 e0 = uv / g + .5;
  vec2 e1 = (1. - uv) / g + .5;
  vec4 e = clamp(vec4(e0, e1) + 1e-3, 0., 1.);
  float cov = q.z > 1e-7 ? e.x * e.y * e.z * e.w : 0.;
  float k = cov * uA;
  if (k <= 0.) {
    o = base;
    return;
  }
  vec2 rs = vec2(textureSize(tTop, 0));
  float m = max(length(gx * rs), length(gy * rs));
  vec2 cu = clamp(uv, 0., 1.);
  vec3 sharp = texture(tTop, cu).rgb;
  float f = smoothstep(1.015, 1.4, m);
  vec3 lt = toLin(clamp(sharp, 0., 1.));
  if (f > 0.) lt = mix(lt, textureGrad(tMip, cu, gx * .8, gy * .8).rgb, f);
  lt *= uShade;
  vec3 lb = toLin(clamp(base.rgb, 0., 1.));
  bool id = k > .9995 && f <= 0. && all(lessThan(abs(uShade - 1.), vec3(1e-4)));
  o = vec4(id ? sharp : toSrgb(mix(lb, lt, k)), 1.);
}
`;

// ---------------------------------------------------------------------------
// Projective homography helpers
// ---------------------------------------------------------------------------

function solveHomography(corners: readonly [number, number][], outMat3: THREE.Matrix3): THREE.Matrix3 | null {
  const [tl, tr, br, bl] = corners;
  const ax = bl[0], ay = bl[1];
  const lx = br[0], cy = br[1];
  const ux = tr[0], fy = tr[1];
  const hx = tl[0], dy = tl[1];

  const px = lx - ux;
  const xx = hx - ux;
  const vx = ax - lx + ux - hx;
  const my = cy - fy;
  const gy = dy - fy;
  const by = ay - cy + fy - dy;
  const denom = px * gy - xx * my;
  if (!(Math.abs(denom) > 1e-12)) return null;

  const sx = (vx * gy - xx * by) / denom;
  const sy = (px * by - vx * my) / denom;

  outMat3.set(
    lx - ax + sx * lx,
    hx - ax + sy * hx,
    ax,
    cy - ay + sx * cy,
    dy - ay + sy * dy,
    ay,
    sx,
    sy,
    1,
  );
  if (Math.abs(outMat3.determinant()) < 1e-14) return null;

  outMat3.invert();
  const cxAvg = (ax + lx + ux + hx) / 4;
  const cyAvg = (ay + cy + fy + dy) / 4;
  const e = outMat3.elements;
  if (e[2] * cxAvg + e[5] * cyAvg + e[8] < 0) {
    outMat3.multiplyScalar(-1);
  }
  return outMat3;
}

function defaultPortalCorners(aspect: number, t: number): [number, number][] {
  const yaw = -0.62 * smoothstep(clamp01(t * 1.1));
  const pitch = 0.16 * smoothstep(t);
  const zPush = -9 * t * t * (1.6 - 0.6 * t);
  const focal = 2.6;
  const dx = 0.9 * t * t;
  const dy = 0.35 * t * t;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);

  return ([[-1, 1], [1, 1], [1, -1], [-1, -1]] as [number, number][]).map(([cx, cy0]) => {
    let x = cx * aspect;
    let y = cy0;
    let z = 0;
    const ny = y * cp;
    const nz = y * sp;
    y = ny;
    z = nz;
    const nx = x * cy + z * sy;
    const nz2 = -x * sy + z * cy;
    x = nx;
    z = nz2;
    const m = focal / (focal - (z + zPush));
    return [((x + dx * 3) * m) / aspect, (y + dy * 2) * m];
  });
}

// ---------------------------------------------------------------------------
// Internal Fullscreen Pass wrapper
// ---------------------------------------------------------------------------

interface PassUniforms {
  uRes: { value: THREE.Vector2 };
  uTime: { value: number };
  [key: string]: { value: unknown };
}

interface FullscreenPass {
  u: PassUniforms;
  material: THREE.RawShaderMaterial;
  scene: THREE.Scene;
  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, w: number, h: number): void;
  dispose(): void;
}

function createTarget(opts: {
  type?: THREE.TextureDataType;
  mips?: boolean;
  filter?: THREE.MagnificationTextureFilter;
}): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(2, 2, {
    type: opts.type ?? THREE.HalfFloatType,
    depthBuffer: false,
    stencilBuffer: false,
    minFilter: opts.mips ? THREE.LinearMipmapLinearFilter : (opts.filter ?? THREE.LinearFilter),
    magFilter: opts.filter ?? THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    generateMipmaps: Boolean(opts.mips),
  });
  if (opts.mips) rt.texture.anisotropy = 8;
  return rt;
}

// ---------------------------------------------------------------------------
// TransitionDirector
// ---------------------------------------------------------------------------

export class TransitionDirector {
  private readonly fsGeo: THREE.BufferGeometry;
  private readonly dummyCam = new THREE.Camera();
  private readonly passes: FullscreenPass[] = [];

  // Parked at 2x2 whenever !active
  private readonly rtA: THREE.WebGLRenderTarget;
  private readonly rtB: THREE.WebGLRenderTarget;
  private readonly mipA: THREE.WebGLRenderTarget;
  private readonly mipB: THREE.WebGLRenderTarget;
  private readonly washHeight: THREE.WebGLRenderTarget;
  private readonly bokehHalf: THREE.WebGLRenderTarget;
  private readonly bokehA: THREE.WebGLRenderTarget;
  private readonly bokehB: THREE.WebGLRenderTarget;
  private readonly sparkleTarget: THREE.WebGLRenderTarget;

  private readonly copyPass: FullscreenPass;
  private readonly fadePass: FullscreenPass;
  private readonly mipPass: FullscreenPass;
  private readonly washHeightPass: FullscreenPass;
  private readonly washCompositePass: FullscreenPass;
  private readonly bokeh40Pass: FullscreenPass;
  private readonly cleanup12Pass: FullscreenPass;
  private readonly daybreakCompositePass: FullscreenPass;
  private readonly slamPass: FullscreenPass;
  private readonly portalPass: FullscreenPass;

  private readonly sparkleScene = new THREE.Scene();
  private readonly sparkleGeo: THREE.InstancedBufferGeometry;
  private readonly sparkleMat: THREE.RawShaderMaterial;
  private readonly sparkleUniforms: {
    tM: { value: THREE.Texture | null };
    p: { value: number };
    uAsp: { value: number };
    uTime: { value: number };
  };

  private readonly homography = new THREE.Matrix3();
  private readonly savedSize = new THREE.Vector2();
  private readonly savedClearColor = new THREE.Color();
  private readonly savedViewport = new THREE.Vector4();
  private readonly savedScissor = new THREE.Vector4();

  private activeValue = false;
  private kindValue: TransitionKind | null = null;
  private elapsed = 0;
  private duration = 1;
  private speedMult = 1;
  private timeAccum = 0;
  private parked = true;
  private activeW = 2;
  private activeH = 2;

  private pendingSnapshot: THREE.Texture | THREE.WebGLRenderTarget | null = null;
  private snapshotCaptured = false;

  private manualMode = false;
  private manualP = 0;
  private manualTexA: THREE.Texture | null = null;
  private manualTexB: THREE.Texture | null = null;

  private reducedMotion: boolean;
  private disposed = false;

  constructor(private renderer?: THREE.WebGLRenderer) {
    this.reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.fsGeo = new THREE.BufferGeometry();
    this.fsGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    );

    this.rtA = createTarget({ type: THREE.UnsignedByteType });
    this.rtB = createTarget({ type: THREE.UnsignedByteType });
    this.mipA = createTarget({ type: THREE.HalfFloatType, mips: true });
    this.mipB = createTarget({ type: THREE.HalfFloatType, mips: true });
    this.washHeight = createTarget({ type: THREE.HalfFloatType });
    this.bokehHalf = createTarget({ type: THREE.HalfFloatType });
    this.bokehA = createTarget({ type: THREE.HalfFloatType });
    this.bokehB = createTarget({ type: THREE.HalfFloatType });
    this.sparkleTarget = createTarget({ type: THREE.HalfFloatType });

    this.copyPass = this.makePass(COPY_FRAG, { tA: null });
    this.fadePass = this.makePass(FADE_FRAG, { tA: null, tB: null, p: 0 });
    this.mipPass = this.makePass(MIP_FRAG, { tA: null });

    this.washHeightPass = this.makePass(WASH_HEIGHT_FRAG, { p: 0, uAsp: 1 });
    this.washCompositePass = this.makePass(WASH_COMPOSITE_FRAG, {
      tA: null,
      tB: null,
      mA: this.mipA.texture,
      mB: this.mipB.texture,
      tH: this.washHeight.texture,
      p: 0,
      uAsp: 1,
    });

    this.bokeh40Pass = this.makePass(BOKEH40_FRAG, {
      tM: null,
      uR: 0,
      uAsp: 1,
      uHi: 0,
      uExp: 0,
      uDrift: new THREE.Vector2(),
    });
    this.cleanup12Pass = this.makePass(CLEANUP12_FRAG, {
      tM: null,
      uR: 0,
      uAsp: 1,
    });
    this.daybreakCompositePass = this.makePass(DAYBREAK_COMPOSITE_FRAG, {
      tA: null,
      tB: null,
      mA: this.mipA.texture,
      mB: this.mipB.texture,
      hA: this.bokehA.texture,
      hB: this.bokehB.texture,
      tS: this.sparkleTarget.texture,
      p: 0,
      uAsp: 1,
      uRA: 0,
      uRB: 0,
      uWA: 1,
      uWB: 0,
      uGlow: 0,
      uExpA: 1,
    });

    this.slamPass = this.makePass(SLAM_FRAG, {
      tA: null,
      tB: null,
      uK: 0,
      uTau: -1,
      uAsp: 1,
      uRing: 0,
      uDust: 0,
      uEnd: 0,
      uC: new THREE.Vector2(0.5, 0.46),
      uShake: new THREE.Vector2(),
      uRot: 0,
      uZoom: 1,
      uH: this.homography,
      uFace: 0,
    });

    this.portalPass = this.makePass(PORTAL_COMPOSITE_FRAG, {
      tTop: null,
      tBase: null,
      tMip: this.mipA.texture,
      uH: this.homography,
      uA: 1,
      uShade: new THREE.Vector3(1, 1, 1),
    });

    // Instanced golden bokeh sparkles for daybreak
    this.sparkleUniforms = {
      tM: { value: this.mipA.texture },
      p: { value: 0 },
      uAsp: { value: 1 },
      uTime: { value: 0 },
    };
    this.sparkleGeo = new THREE.InstancedBufferGeometry();
    this.sparkleGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2),
    );
    this.sparkleGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.sparkleGeo.instanceCount = SPARKLE_COLS * SPARKLE_ROWS;
    this.sparkleGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    this.sparkleMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.sparkleUniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneFactor,
      vertexShader: SPARKLE_VERT,
      fragmentShader: SPARKLE_FRAG,
    });
    const sparkleMesh = new THREE.Mesh(this.sparkleGeo, this.sparkleMat);
    sparkleMesh.frustumCulled = false;
    this.sparkleScene.matrixWorldAutoUpdate = false;
    this.sparkleScene.add(sparkleMesh);
  }

  get active(): boolean {
    return this.activeValue;
  }

  get kind(): TransitionKind | null {
    return this.kindValue;
  }

  get progress(): number {
    if (!this.activeValue) return 0;
    if (this.manualMode) return this.manualP;
    return this.duration > 0 ? clamp01(this.elapsed / this.duration) : 1;
  }

  attachRenderer(renderer: THREE.WebGLRenderer): void {
    this.renderer = renderer;
  }

  start(kind: TransitionKind, snapshotTargetOrTex: THREE.WebGLRenderTarget | THREE.Texture): void {
    if (this.disposed) return;
    this.manualMode = false;
    this.manualTexA = null;
    this.manualTexB = null;
    this.kindValue = kind;
    this.elapsed = 0;
    this.speedMult = 1;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.duration = this.reducedMotion ? REDUCED_MOTION_DUR : TRANSITION_DURATIONS[kind];
    this.activeValue = true;
    this.pendingSnapshot = snapshotTargetOrTex;
    this.snapshotCaptured = false;

    if (this.renderer) {
      this.captureSnapshotNow(this.renderer);
    }
  }

  accelerate(): void {
    if (this.activeValue) {
      this.speedMult = 3.5;
    }
  }

  update(dt: number): void {
    if (!this.activeValue || this.manualMode) return;
    const step = Math.max(0, dt);
    this.timeAccum += step;
    this.elapsed += step * this.speedMult;
    if (this.elapsed >= this.duration) {
      this.activeValue = false;
      this.kindValue = null;
      this.pendingSnapshot = null;
      this.snapshotCaptured = false;
      this.parkAllTargets();
    }
  }

  setManualProgress(
    kind: TransitionKind,
    p: number,
    texA: THREE.Texture,
    texB: THREE.Texture,
  ): void {
    if (this.disposed) return;
    this.kindValue = kind;
    this.manualMode = true;
    this.manualP = clamp01(p);
    this.manualTexA = texA;
    this.manualTexB = texB;
    this.activeValue = true;
    this.snapshotCaptured = true;
    this.pendingSnapshot = null;
  }

  render(
    renderer: THREE.WebGLRenderer,
    liveTex: THREE.Texture,
    dstTargetOrNull: THREE.WebGLRenderTarget | null,
  ): void {
    if (this.disposed) return;
    this.renderer = renderer;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedClearColor);
    renderer.getViewport(this.savedViewport);
    renderer.getScissor(this.savedScissor);
    const prevScissorTest = renderer.getScissorTest();

    try {
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setScissorTest(false);

      const { w, h } = this.resolveTargetSize(renderer, dstTargetOrNull);

      if (!this.activeValue || !this.kindValue) {
        this.copyPass.u.tA.value = liveTex;
        this.copyPass.render(renderer, dstTargetOrNull, w, h);
        return;
      }

      this.ensureTargetSizes(w, h);

      let texA: THREE.Texture;
      let texB: THREE.Texture;
      if (this.manualMode && this.manualTexA && this.manualTexB) {
        texA = this.manualTexA;
        texB = this.manualTexB;
      } else {
        if (!this.snapshotCaptured) {
          this.captureSnapshotNow(renderer, w, h);
        }
        texA = this.rtA.texture;
        texB = liveTex;
      }

      const p = this.manualMode ? this.manualP : clamp01(this.elapsed / this.duration);
      const aspect = w / Math.max(1, h);

      if (p <= 0.001) {
        this.copyPass.u.tA.value = texA;
        this.copyPass.render(renderer, dstTargetOrNull, w, h);
        return;
      }
      if (p >= 0.999) {
        this.copyPass.u.tA.value = texB;
        this.copyPass.render(renderer, dstTargetOrNull, w, h);
        return;
      }

      if (this.reducedMotion) {
        this.fadePass.u.tA.value = texA;
        this.fadePass.u.tB.value = texB;
        this.fadePass.u.p.value = p;
        this.fadePass.render(renderer, dstTargetOrNull, w, h);
        return;
      }

      switch (this.kindValue) {
        case 'wash':
          this.renderWash(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'daybreak':
          this.renderDaybreak(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'slam':
          this.renderSlam(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'portal-in':
          this.renderPortalIn(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
      }
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.toneMapping = prevTone;
      renderer.setClearColor(this.savedClearColor, prevAlpha);
      renderer.setViewport(this.savedViewport);
      renderer.setScissor(this.savedScissor);
      renderer.setScissorTest(prevScissorTest);
    }
  }

  warmup(renderer: THREE.WebGLRenderer): void {
    if (this.disposed) return;
    this.renderer = renderer;
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.savedClearColor);
    renderer.getViewport(this.savedViewport);
    renderer.getScissor(this.savedScissor);
    const prevScissorTest = renderer.getScissorTest();

    try {
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setScissorTest(false);
      for (const pass of this.passes) {
        renderer.setRenderTarget(this.rtB);
        renderer.setViewport(0, 0, 2, 2);
        renderer.compile(pass.scene, this.dummyCam);
      }
      renderer.setRenderTarget(this.sparkleTarget);
      renderer.setViewport(0, 0, 2, 2);
      renderer.compile(this.sparkleScene, this.dummyCam);
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.toneMapping = prevTone;
      renderer.setClearColor(this.savedClearColor, prevAlpha);
      renderer.setViewport(this.savedViewport);
      renderer.setScissor(this.savedScissor);
      renderer.setScissorTest(prevScissorTest);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeValue = false;
    this.pendingSnapshot = null;
    this.manualTexA = null;
    this.manualTexB = null;
    for (const p of this.passes) p.dispose();
    this.passes.length = 0;
    this.sparkleGeo.dispose();
    this.sparkleMat.dispose();
    this.fsGeo.dispose();
    this.rtA.dispose();
    this.rtB.dispose();
    this.mipA.dispose();
    this.mipB.dispose();
    this.washHeight.dispose();
    this.bokehHalf.dispose();
    this.bokehA.dispose();
    this.bokehB.dispose();
    this.sparkleTarget.dispose();
  }

  private makePass(fragmentBody: string, uniforms: Record<string, unknown>): FullscreenPass {
    const u: PassUniforms = {
      uRes: { value: new THREE.Vector2(2, 2) },
      uTime: { value: 0 },
    };
    for (const key of Object.keys(uniforms)) {
      const val = uniforms[key];
      u[key] =
        val && typeof val === 'object' && 'value' in val
          ? (val as { value: unknown })
          : { value: val };
    }
    const material = new THREE.RawShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: FRAG_HEAD + fragmentBody,
      uniforms: u,
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.fsGeo, material);
    mesh.frustumCulled = false;
    const scene = new THREE.Scene();
    scene.matrixWorldAutoUpdate = false;
    scene.add(mesh);

    const pass: FullscreenPass = {
      u,
      material,
      scene,
      render: (renderer, target, w, h) => {
        u.uRes.value.set(w, h);
        u.uTime.value = this.timeAccum;
        renderer.setRenderTarget(target);
        renderer.setViewport(0, 0, w, h);
        renderer.render(scene, this.dummyCam);
      },
      dispose: () => {
        material.dispose();
      },
    };
    this.passes.push(pass);
    return pass;
  }

  private resolveTargetSize(
    renderer: THREE.WebGLRenderer,
    dst: THREE.WebGLRenderTarget | null,
  ): { w: number; h: number } {
    if (dst) return { w: Math.max(1, dst.width), h: Math.max(1, dst.height) };
    renderer.getDrawingBufferSize(this.savedSize);
    return { w: Math.max(1, this.savedSize.x), h: Math.max(1, this.savedSize.y) };
  }

  private ensureTargetSizes(w: number, h: number): void {
    if (!this.parked && this.activeW === w && this.activeH === h) return;
    this.parked = false;
    this.activeW = w;
    this.activeH = h;
    const hw = Math.max(2, Math.round(w * 0.5));
    const hh = Math.max(2, Math.round(h * 0.5));
    const whW = Math.max(2, Math.round(w * 0.66));
    const whH = Math.max(2, Math.round(h * 0.66));

    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);
    this.mipA.setSize(w, h);
    this.mipB.setSize(w, h);
    this.washHeight.setSize(whW, whH);
    this.bokehHalf.setSize(hw, hh);
    this.bokehA.setSize(hw, hh);
    this.bokehB.setSize(hw, hh);
    this.sparkleTarget.setSize(hw, hh);
  }

  private parkAllTargets(): void {
    if (this.parked) return;
    this.parked = true;
    this.activeW = 2;
    this.activeH = 2;
    this.rtA.setSize(2, 2);
    this.rtB.setSize(2, 2);
    this.mipA.setSize(2, 2);
    this.mipB.setSize(2, 2);
    this.washHeight.setSize(2, 2);
    this.bokehHalf.setSize(2, 2);
    this.bokehA.setSize(2, 2);
    this.bokehB.setSize(2, 2);
    this.sparkleTarget.setSize(2, 2);
  }

  private captureSnapshotNow(renderer: THREE.WebGLRenderer, forceW?: number, forceH?: number): void {
    if (!this.pendingSnapshot || this.snapshotCaptured) return;
    const srcTex =
      this.pendingSnapshot instanceof THREE.WebGLRenderTarget
        ? this.pendingSnapshot.texture
        : this.pendingSnapshot;
    const img = srcTex.image as { width?: number; height?: number } | undefined;
    const fallback = this.resolveTargetSize(renderer, null);
    const w = forceW ?? Math.max(2, img?.width || fallback.w);
    const h = forceH ?? Math.max(2, img?.height || fallback.h);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    const prevTone = renderer.toneMapping;
    renderer.getViewport(this.savedViewport);
    const prevScissorTest = renderer.getScissorTest();

    try {
      renderer.autoClear = false;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setScissorTest(false);
      this.ensureTargetSizes(w, h);
      this.copyPass.u.tA.value = srcTex;
      this.copyPass.render(renderer, this.rtA, w, h);
      this.snapshotCaptured = true;
    } finally {
      renderer.setRenderTarget(prevTarget);
      renderer.autoClear = prevAutoClear;
      renderer.toneMapping = prevTone;
      renderer.setViewport(this.savedViewport);
      renderer.setScissorTest(prevScissorTest);
    }
  }

  private renderWash(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    if (p < 0.5) {
      this.mipPass.u.tA.value = texA;
      this.mipPass.render(renderer, this.mipA, w, h);
    }
    if (p > 0.3) {
      this.mipPass.u.tA.value = texB;
      this.mipPass.render(renderer, this.mipB, w, h);
    }
    this.washHeightPass.u.p.value = p;
    this.washHeightPass.u.uAsp.value = aspect;
    this.washHeightPass.render(renderer, this.washHeight, this.washHeight.width, this.washHeight.height);

    const cu = this.washCompositePass.u;
    cu.tA.value = texA;
    cu.tB.value = texB;
    cu.mA.value = this.mipA.texture;
    cu.mB.value = this.mipB.texture;
    cu.p.value = p;
    cu.uAsp.value = aspect;
    this.washCompositePass.render(renderer, dst, w, h);
  }

  private renderDaybreak(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const blurA = smootherstep(invLerp(0.03, 0.5, p));
    const blurB = 1 - smootherstep(invLerp(0.5, 0.985, p));
    const radA = 0.085 * blurA;
    const radB = 0.07 * blurB;
    const weightA = 1 - smoothstep(invLerp(0.24, 0.64, p));
    const weightB = smoothstep(invLerp(0.4, 0.82, p));

    if (p < 0.74) {
      this.mipPass.u.tA.value = texA;
      this.mipPass.render(renderer, this.mipA, w, h);
    }
    if (weightB > 0) {
      this.mipPass.u.tA.value = texB;
      this.mipPass.render(renderer, this.mipB, w, h);
    }

    const hw = this.bokehHalf.width;
    const hh = this.bokehHalf.height;
    const runBokeh = (
      mipTex: THREE.Texture,
      radius: number,
      hiBoost: number,
      expBoost: number,
      driftX: number,
      outTarget: THREE.WebGLRenderTarget,
    ) => {
      const u = this.bokeh40Pass.u;
      u.tM.value = mipTex;
      u.uR.value = radius;
      u.uAsp.value = aspect;
      u.uHi.value = hiBoost;
      u.uExp.value = expBoost;
      (u.uDrift.value as THREE.Vector2).set(driftX, 0);
      this.bokeh40Pass.render(renderer, this.bokehHalf, hw, hh);

      this.cleanup12Pass.u.tM.value = this.bokehHalf.texture;
      this.cleanup12Pass.u.uR.value = radius * 0.24;
      this.cleanup12Pass.u.uAsp.value = aspect;
      this.cleanup12Pass.render(renderer, outTarget, hw, hh);
    };

    if (weightA > 0 && radA > 0.001) {
      runBokeh(this.mipA.texture, radA, 16 * blurA, 1.2 * blurA, -0.02 * blurA, this.bokehA);
    }
    if (weightB > 0 && radB > 0.001) {
      runBokeh(this.mipB.texture, radB, 22 * blurB, 5 * blurB, 0.012 * blurB, this.bokehB);
    }

    this.sparkleUniforms.tM.value = this.mipA.texture;
    this.sparkleUniforms.p.value = p;
    this.sparkleUniforms.uAsp.value = aspect;
    this.sparkleUniforms.uTime.value = this.timeAccum;
    renderer.setRenderTarget(this.sparkleTarget);
    renderer.setViewport(0, 0, hw, hh);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.render(this.sparkleScene, this.dummyCam);

    const cu = this.daybreakCompositePass.u;
    cu.tA.value = texA;
    cu.tB.value = texB;
    cu.mA.value = this.mipA.texture;
    cu.mB.value = this.mipB.texture;
    cu.p.value = p;
    cu.uAsp.value = aspect;
    cu.uRA.value = radA;
    cu.uRB.value = radB;
    cu.uWA.value = weightA;
    cu.uWB.value = weightB;
    cu.uGlow.value =
      0.95 * smoothstep(invLerp(0.04, 0.34, p)) * (1 - smoothstep(invLerp(0.34, 0.7, p)));
    cu.uExpA.value = lerp(1, 0.55, smoothstep(invLerp(0.2, 0.6, p)));
    this.daybreakCompositePass.render(renderer, dst, w, h);
  }

  private renderSlam(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const u = this.slamPass.u;
    const preK = invLerp(0, SLAM_IMPACT_P, p);
    const tau = (p - SLAM_IMPACT_P) * 1.9;
    u.tA.value = texA;
    u.tB.value = texB;
    u.uK.value = preK;
    u.uTau.value = tau;
    u.uAsp.value = aspect;
    if (tau < 0) {
      const f = 0.93 + 0.75 * preK * preK * preK;
      const hh = (1 - preK) * 0.16;
      const cx = 0;
      const cy = -0.04;
      solveHomography(
        [
          [cx - f * (1 + hh), cy + f * 1.02],
          [cx + f * (1 + hh), cy + f * 1.02],
          [cx + f * (1 - hh), cy - f],
          [cx - f * (1 - hh), cy - f],
        ],
        this.homography,
      );
      u.uFace.value = smoothstep(invLerp(0.42, 1, preK));
    } else {
      const decay = Math.exp(-tau * 6.5);
      const phase = tau * 34;
      (u.uShake.value as THREE.Vector2).set(
        Math.sin(phase + 0.4) * 0.0085 * decay,
        Math.cos(phase * 1.27) * 0.016 * decay,
      );
      u.uRot.value = Math.sin(phase * 0.9 + 1) * 0.007 * decay;
      u.uZoom.value = 1 + 0.035 * Math.exp(-tau * 9) * Math.cos(tau * 26) + 0.004 * decay;
      u.uRing.value = 0.06 + 1.75 * (1 - Math.exp(-tau * 2.3));
      u.uDust.value = 2.9 * (1 - Math.exp(-tau * 2.6)) - 0.42;
      u.uEnd.value = smoothstep(clamp01((p - 0.86) / 0.125));
    }
    this.slamPass.render(renderer, dst, w, h);
  }

  private renderPortalIn(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const k = smoothstep(invLerp(0, 0.95, p));
    const alpha = 1 - smoothstep(invLerp(0.72, 0.97, p));
    const corners = defaultPortalCorners(aspect, k);
    if (!(alpha > 0) || !solveHomography(corners, this.homography)) {
      this.copyPass.u.tA.value = texB;
      this.copyPass.render(renderer, dst, w, h);
      return;
    }
    this.mipPass.u.tA.value = texA;
    this.mipPass.render(renderer, this.mipA, w, h);

    const pu = this.portalPass.u;
    pu.tTop.value = texA;
    pu.tBase.value = texB;
    pu.tMip.value = this.mipA.texture;
    pu.uA.value = Math.min(1, alpha);
    (pu.uShade.value as THREE.Vector3).set(1, 1, 1);
    this.portalPass.render(renderer, dst, w, h);
  }
}
