/**
 * transitions.ts — Motivated GLSL3 cinema transitions with 2x2 VRAM parking.
 *
 * Ports all 10 physical/optical transitions from the cinematic-webgl-craft library:
 *   - fold       (1.95s): 8-crease origami paper-boat folding + 1024^2 Vogel-disk PCF shadow
 *   - tear       (1.75s): dual-half 120x96 3D curl mesh + tearFine fibres + 46 confetti scraps
 *   - slam       (1.35s): pre-contact squeeze + impact ring + radial paper-press fibres + dust
 *   - flaps      (1.55s): 12-row diagonal airport split-flap board cascade with spring overshoot
 *   - line       (1.35s): 3-stage vertical linear downsample slit-scan + 3-harmonic glowing string
 *   - portal-in  (1.05s): projective homography zoom into the live 3D ocean
 *   - portal-out (1.05s): 3D homography zoom pullback onto outgoing frame + subpixel AA compositor
 *   - wash       (1.45s): wave lip, Beer-Lambert murk, Worley lace foam, drain droplets
 *   - daybreak   (1.85s): half-res 40-tap Golden-Angle cat's-eye bokeh + 12-tap cleanup + sparkles
 *   - fade       (0.45s): clean crossfade & reduced-motion fallback
 *
 * All internal render targets park at 2x2 whenever `!active` (zero idle VRAM).
 * Respects `prefers-reduced-motion: reduce` (0.25s clean crossfade).
 */
import * as THREE from 'three';

export type TransitionKind =
  | 'wash'
  | 'daybreak'
  | 'slam'
  | 'portal-in'
  | 'portal-out'
  | 'fold'
  | 'tear'
  | 'flaps'
  | 'line'
  | 'fade';

export interface TransitionStartOptions {
  /** Optional 4 corners `[tl, tr, br, bl]` in clip-space `[-1, 1]^2` or DOM pixel coords. */
  corners?: [number, number][];
}

export const TRANSITION_DURATIONS: Record<TransitionKind, number> = {
  fold: 1.95,
  tear: 2.25,
  slam: 1.35,
  flaps: 1.55,
  line: 1.35,
  'portal-in': 1.05,
  'portal-out': 1.45,
  wash: 1.45,
  daybreak: 1.85,
  fade: 0.45,
};

// Normalized internal choreography durations matching the physical/optical shaders
const SLAM_PHYS_DUR = 1.9;
const SLAM_IMPACT_P = 0.285;
const TEAR_PHYS_DUR = 2.8;
const FOLD_PHYS_DUR = 3.4;
const FLAPS_PHYS_DUR = 2.6;

const REDUCED_MOTION_DUR = 0.25;
const SPARKLE_COLS = 34;
const SPARKLE_ROWS = 20;
const TEAR_SEG_X = 120;
const TEAR_SEG_Y = 96;
const TEAR_SCRAPS = 46;
const FLAP_ROWS = 12;
const PAPER_THICKNESS = 0.0016;
const SQRT1_2 = Math.SQRT1_2;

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
// Shared Copy, Fade, Mip, Mask Blur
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

const MASK_BLUR_FRAG = /* glsl */ `
uniform sampler2D tA;
uniform vec2 uD;
uniform float uCh;
void main(){
  float s = 0., w = 0.;
  for (int i = -7; i <= 7; i++) {
    float k = exp(-float(i * i) / 22.);
    vec4 t = texture(tA, clamp(vUv + uD * float(i), 0.0005, 0.9995));
    s += k * (uCh > .5 ? t.a : t.r);
    w += k;
  }
  o = vec4(s / w, 0., 0., 1.);
}
`;

// ---------------------------------------------------------------------------
// 1. Wash Shaders
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 2. Daybreak Shaders
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// 3. Slam & Portal Shaders
// ---------------------------------------------------------------------------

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
      c = toLin(clamp(texture(tA, clamp(uC + d / z, 0., 1.)).rgb, 0., 1.));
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
// 4. Tear Shaders & Geometry Constants
// ---------------------------------------------------------------------------

const GLSL_TEAR_COMMON = /* glsl */ `
uniform float uAsp, uP, uYf, uW2;
const float CAM = 3.0;
float slow(float y){
  return .075 * sin(y * 2.1 + .8) + .034 * sin(y * 5.3 + 2.) + .012 * sin(y * 13. + .5);
}
float openAt(float y){ return max(0., y - uYf); }
vec3 curl(vec2 P, float sg, out float phi, out float over){
  float h = openAt(P.y);
  float d = (P.x - slow(P.y)) * sg;
  float R = .21 + .10 * smoothstep(0., 1.6, uW2) + .03 * P.y;
  float w = .36 * pow(h, 1.5) + uW2 * smoothstep(0., .3, h) * (1. + sg * .045 + .10 * P.y);
  float s = w - d;
  float pull = sg * (.010 * smoothstep(0., .10, h) + .050 * h + .02 * h * h);
  float x = P.x, z = 0.;
  phi = 0.;
  over = exp(-max(d - w, 0.) / (R * .9)) * smoothstep(.15, 1.5, w / R);
  if (s > 0.) {
    phi = s / R;
    float xc = slow(P.y) + sg * w;
    if (phi < 3.14159) {
      x = xc - sg * R * sin(phi);
      z = R * (1. - cos(phi));
    } else {
      x = xc + sg * (s - 3.14159 * R);
      z = 2. * R + .06 * (s - 3.14159 * R);
      phi = 3.14159;
    }
  }
  z += .02 * sin(P.y * 4. + uP * 17. + sg) * smoothstep(0., 1., max(s, 0.)) * 1.5;
  return vec3(x + pull, P.y - .02 * max(s, 0.) * smoothstep(.2, 1., h), z);
}
vec4 proj(vec3 w){
  float k = (CAM - w.z) / CAM;
  return vec4(w.x / uAsp, w.y, 0., k);
}
`;

const GLSL_TEAR_FIBRES = /* glsl */ `
float tearFine(float y){
  return .022 * (fbm(vec2(y * 9., 3.)) - .5) * 2.
       + .007 * (vnoise(vec2(y * 60., 7.)) - .5)
       + .003 * (vnoise(vec2(y * 190., 2.)) - .5);
}
float fibres(float e, float y, float px, float seed){
  float a = 0.;
  for (int L = 0; L < 3; L++) {
    float n = L == 0 ? 70. : L == 1 ? 150. : 260.;
    float c = floor(y * n);
    for (int j = -2; j <= 2; j++) {
      float id = c + float(j);
      vec2 h = hash22(vec2(id, seed + float(L) * 7.));
      vec2 h2 = hash22(vec2(id + 31., seed + float(L) * 3.));
      float len = (L == 0 ? .030 : L == 1 ? .016 : .009) * h.y * h.y * (.4 + .6 * h2.y);
      float y0 = (id + h.x) / n;
      float k = clamp(-e / max(len, 1e-4), 0., 1.);
      float yy = y0 + (h2.x - .5) * len * 1.3 * k + (h2.y - .5) * len * 1.6 * k * k;
      float wd = (L == 0 ? .0012 : .0008) * (1. - .75 * k);
      float dd = abs(y - yy) - wd;
      float end = len + e;
      a = max(a, smoothstep(px * .7, -px * .5, dd) * smoothstep(0., .0025, end) * (L == 0 ? .95 : .8));
    }
  }
  return a;
}
`;

const TEAR_SHEET_VERT =
  /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vP;
out float vPhi, vOver;
flat out float vSg;
` +
  GLSL_TEAR_COMMON +
  /* glsl */ `
void main(){
  float sg = position.z;
  float y = mix(-1., 1., position.y);
  float outer = sg * uAsp, inner = slow(y) - sg * .085;
  float x = mix(outer, inner, position.x);
  vP = vec2(x, y);
  vSg = sg;
  vec3 w = curl(vP, sg, vPhi, vOver);
  gl_Position = proj(w);
}
`;

const TEAR_SHEET_FRAG =
  /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vP;
in float vPhi, vOver;
flat in float vSg;
out vec4 o;
uniform sampler2D tA, tB;
uniform vec2 uRes;
uniform float uPx;
` +
  GLSL_COLOR +
  GLSL_NOISE +
  GLSL_TEAR_COMMON +
  GLSL_TEAR_FIBRES +
  /* glsl */ `
void main(){
  float y = vP.y, h = openAt(y);
  float op = h > 0. ? smoothstep(.002, .05, h + .006 * (vnoise(vec2(y * 40., 1.)) - .5)) : 0.;
  float e0 = (vP.x - slow(y)) * vSg;
  bool nr = e0 < .15;
  vec2 uv = vec2(vP.x / uAsp, y) * .5 + .5;
  bool front = gl_FrontFacing;
  float e = nr ? (vP.x - slow(y) - tearFine(y)) * vSg : e0;
  float px = max(fwidth(e0), 1e-5);
  float al = 1.;
  if (e < .16) {
    float f = e < .004 ? fibres(e, y, max(px, fwidth(y)), vSg * 5.) : 0.;
    float body = smoothstep(-px * .7, px * .7, e + mix(.02, 0., smoothstep(0., .012, h)));
    al = max(body, f * op);
  }
  if (al <= .003) discard;
  vec3 n = vec3(vSg * sin(vPhi), 0., cos(vPhi));
  const vec3 L = normalize(vec3(-.38, .42, .82));
  float core = 0.;
  if (nr && op > 0.) {
    float share = smoothstep(.38, .62, fbm(vec2(y * 5.5, 11.)));
    float wide = .006 + .050 * (vSg < 0. ? share : 1. - share) * (.55 + .9 * fbm(vec2(y * 14., vSg * 5.)));
    float jag = .010 * (fbm(vec2(y * 38., vSg * 9.)) - .5) + .004 * (vnoise(vec2(y * 170., vSg)) - .5);
    core = (wide + jag) * op;
    if (!front) core *= .42;
  }
  vec3 ink;
  if (front) {
    ink = toLin(clamp(texture(tA, uv).rgb, 0., 1.));
  } else {
    float fb = fbm(vP * vec2(70., 55.));
    ink = vec3(.021, .021, .024) * (.75 + .5 * fb) + .006 * smoothstep(.62, .8, vnoise(vP * vec2(160., 40.)));
  }
  float edge = core > 0. ? smoothstep(-px, px, e - core) : 1.;
  vec3 c = ink;
  float tone = 1.;
  if (e < core + .02 && op > 0.) {
    float q = clamp(e / max(core, .001), 0., 1.);
    float l1 = .34 + .22 * (fbm(vec2(y * 24., 3. + vSg)) - .5) * 2.;
    float l2 = .68 + .2 * (fbm(vec2(y * 33., 8. + vSg)) - .5) * 2.;
    vec2 fq = vec2(e * 70. + y * 9. * (vnoise(vec2(y * 13., 1.)) - .5), y * 300.);
    float str = vnoise(fq) * .5 + vnoise(fq * vec2(2.1, 1.9) + 7.) * .5;
    float fine = vnoise(vec2(e * 900., y * 700.));
    vec3 w = vec3(.93, .915, .885) * (.80 + .16 * str + .08 * fine);
    float st1 = smoothstep(.10, 0., abs(q - l1));
    float st2 = smoothstep(.10, 0., abs(q - l2));
    w *= 1. - .16 * st1 * step(q, l1) - .20 * st2 * step(q, l2) + .06 * st1 * step(l1, q);
    w *= mix(.90, 1., smoothstep(0., .5, q));
    vec3 bl = toLin(clamp(texture(tB, gl_FragCoord.xy / max(uRes, vec2(1.))).rgb, 0., 1.));
    float thin = (1. - smoothstep(0., .75, q)) * .55;
    w = mix(w, w * (.35 + .75 * bl) + bl * .10, thin);
    w *= 1. - .30 * exp(-max(core - e, 0.) / .0045);
    c = mix(w, ink, edge);
    c += edge * exp(-max(e - core, 0.) / .0016) * vec3(.16) * op * (front ? 1. : .5);
    tone = mix(1., 0., edge);
  }
  vec3 N = front ? n : -n;
  float dl = max(dot(N, L), 0.);
  float eL = front ? mix(1., (.34 + .66 * dl / L.z), smoothstep(0., .25, vPhi)) : (.16 + 1.25 * dl * dl);
  c *= eL;
  vec3 H = normalize(L + vec3(0., 0., 1.));
  float gl = pow(max(dot(N, H), 0.), front ? 26. : 14.) * smoothstep(0., .35, vPhi);
  if (!front) {
    float rim = pow(1. - abs(N.z), 3.);
    c += vec3(.5, .6, .75) * .035 * rim;
  }
  c += vec3(.9, .95, 1.) * gl * (front ? .06 : .05) * (1. - tone * .8);
  c *= 1. - .72 * vOver * (1. - smoothstep(0., .9, vPhi));
  o = vec4(c * al, al);
}
`;

const TEAR_SCRAP_VERT =
  /* glsl */ `
precision highp float;
precision highp int;
in vec2 position;
out vec2 vQ;
flat out vec4 vS;
out float vK;
` +
  GLSL_NOISE +
  GLSL_TEAR_COMMON +
  /* glsl */ `
uniform float uT;
void main(){
  float i = float(gl_InstanceID);
  vec2 h = hash21(i * 1.7 + 2.), h2 = hash21(i * 3.1 + 9.), h3 = hash21(i * 5.7 + 4.);
  float y0 = mix(-.98, 1.02, (i + h.x) / ${TEAR_SCRAPS}.0);
  float k = clamp((1.08 - y0) / 2.4, 0., 1.);
  float t0 = (.02 + .54 * k) * ${TEAR_PHYS_DUR.toFixed(1)} + h.y * .12;
  float t = uT - t0;
  if (t <= 0.) { gl_Position = vec4(2.); return; }
  float sz = mix(.007, .034, h2.x * h2.x);
  float drag = 1. - exp(-t * 1.6);
  vec3 c = vec3(
    slow(y0) + (h2.y - .5) * 1.1 * drag + .05 * sin(t * (5. + 6. * h3.x) + i) * min(t, 1.),
    y0 + (.25 * h3.x + .05) * drag - (.55 + .5 * h3.y) * t * t - .35 * t * sz * 8.,
    .05 + .5 * h3.x * drag
  );
  float a1 = t * (4. + 9. * h3.y) * (h.x > .5 ? 1. : -1.) + i;
  float a2 = t * (5. + 8. * h.y) + i * 2.;
  vec2 q = position * sz * vec2(1., .75);
  float ca = cos(a1), sa = sin(a1);
  vec3 P = vec3(q.x * ca - q.y * sa, q.x * sa + q.y * ca, 0.);
  float cb = cos(a2), sb = sin(a2);
  P = vec3(P.x, P.y * cb, P.y * sb);
  gl_Position = proj(c + P);
  vQ = position;
  vS = vec4(h, h2);
  vK = sb;
}
`;

const TEAR_SCRAP_FRAG =
  /* glsl */ `
precision highp float;
precision highp int;
in vec2 vQ;
flat in vec4 vS;
in float vK;
out vec4 o;
` +
  GLSL_NOISE +
  /* glsl */ `
void main(){
  float a = atan(vQ.y, vQ.x), r = length(vQ);
  float sd = 3. + floor(vS.z * 2.99), aa = a + vS.w * 6.28;
  float R = .50 / cos(mod(aa, 6.2832 / sd) - 3.14159 / sd)
          + .26 * (vnoise(vec2(cos(a), sin(a)) * 1.7 + vS.xy * 40.) - .5)
          + .14 * (vnoise(vec2(cos(a), sin(a)) * 9. + vS.zw * 30.) - .5);
  float px = fwidth(r);
  float al = smoothstep(R + px, R - px, r);
  if (al < .01) discard;
  float ink = smoothstep(0., px * 1.5, R - .07 - .26 * vnoise(vQ * 2. + vS.xy * 9.) * step(.0, vQ.x) - r);
  vec3 w = vec3(.9, .885, .86) * (.82 + .2 * vnoise(vQ * 9.));
  vec3 c = mix(w, gl_FrontFacing ? vec3(.022, .022, .026) : w * .96, ink);
  c *= .62 + .38 * abs(vK) + .25 * max(vK, 0.);
  o = vec4(c * al, al);
}
`;

const TEAR_COMPOSITE_FRAG =
  GLSL_COLOR +
  /* glsl */ `
uniform sampler2D tB, tL, tN, tF;
uniform float uAsp, uS;
void main(){
  vec4 b = texture(tB, vUv), l = texture(tL, vUv);
  float n = texture(tN, clamp(vUv + vec2(.006 / uAsp, .010), 0.0005, 0.9995)).r;
  float f = texture(tF, clamp(vUv + vec2(.020 / uAsp, .045), 0.0005, 0.9995)).r;
  float s = 1. - (1. - .62 * n * uS) * (1. - .55 * f * uS);
  if (l.a <= 0. && s < .0008) {
    o = b;
    return;
  }
  vec3 c = toLin(clamp(b.rgb, 0., 1.)) * mix(vec3(1.), vec3(.20, .23, .30), s);
  c = c * (1. - l.a) + l.rgb;
  o = vec4(toSrgb(c), 1.);
}
`;

// ---------------------------------------------------------------------------
// 5. Fold Pure-JS Clipper & Shaders
// ---------------------------------------------------------------------------

interface FoldCrease {
  n: [number, number];
  off: number;
  zh: number;
  s: number;
}

export const FOLD_CREASES: Record<string, FoldCrease> = {
  cr: { n: [SQRT1_2, SQRT1_2], off: 0, zh: 3, s: 1 },
  cl: { n: [-SQRT1_2, SQRT1_2], off: 0, zh: 3, s: 1 },
  tfr: { n: [SQRT1_2, -SQRT1_2], off: 2 * SQRT1_2, zh: 3, s: 1 },
  tfl: { n: [-SQRT1_2, -SQRT1_2], off: 2 * SQRT1_2, zh: 3, s: 1 },
  tbr: { n: [SQRT1_2, -SQRT1_2], off: 2 * SQRT1_2, zh: -1, s: -1 },
  tbl: { n: [-SQRT1_2, -SQRT1_2], off: 2 * SQRT1_2, zh: -1, s: -1 },
  bf: { n: [0, -1], off: 1, zh: 7, s: 1 },
  bb: { n: [0, -1], off: 1, zh: -2, s: -1 },
};

const FOLD_CREASE_KEYS = Object.keys(FOLD_CREASES);

export const FOLD_KEYFRAMES: [number, number][] = [
  [0, 0],
  [0, -0.5],
  [0, -0.5],
  [0, -1],
  [0, -1],
  [0.5, -0.5],
  [-0.5, -0.5],
  [1, -1],
  [-1, -1],
  [0.5, -0.5],
  [-0.5, -0.5],
];

export interface FoldPolygon {
  s: [number, number][];
  c: [number, number][];
  z: number;
  par: number;
  ops: number[];
  front: boolean;
  flap: number;
  tri: [number, number, number];
  zo: number;
  or: number;
}

interface FoldVertRef {
  P: FoldPolygon;
  x: number;
  y: number;
  u: number;
  v: number;
}

export function reflectPoint2D(
  pt: readonly [number, number],
  normal: readonly [number, number],
  offset: number,
): [number, number] {
  const d = pt[0] * normal[0] + pt[1] * normal[1] - offset;
  return [pt[0] - 2 * d * normal[0], pt[1] - 2 * d * normal[1]];
}

export function clipPolygonByPlane(
  poly: FoldPolygon,
  normal: readonly [number, number],
  offset: number,
  key: 's' | 'c' = 'c',
): [FoldPolygon | null, FoldPolygon | null] {
  const pts = poly[key];
  const signedDist = pts.map((pt) => pt[0] * normal[0] + pt[1] * normal[1] - offset);
  const n = signedDist.length;
  const cloneEmpty = (): FoldPolygon => ({
    ...poly,
    s: [],
    c: [],
    ops: poly.ops.slice(),
    tri: [...poly.tri] as [number, number, number],
  });
  const neg = cloneEmpty();
  const pos = cloneEmpty();
  const eps = 1e-7;

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const d0 = signedDist[i];
    const d1 = signedDist[j];
    if (d0 <= eps) {
      neg.s.push(poly.s[i]);
      neg.c.push(poly.c[i]);
    }
    if (d0 >= -eps) {
      pos.s.push(poly.s[i]);
      pos.c.push(poly.c[i]);
    }
    if ((d0 < -eps && d1 > eps) || (d0 > eps && d1 < -eps)) {
      const t = d0 / (d0 - d1);
      const sMid: [number, number] = [lerp(poly.s[i][0], poly.s[j][0], t), lerp(poly.s[i][1], poly.s[j][1], t)];
      const cMid: [number, number] = [lerp(poly.c[i][0], poly.c[j][0], t), lerp(poly.c[i][1], poly.c[j][1], t)];
      neg.s.push(sMid);
      neg.c.push(cMid);
      pos.s.push(sMid);
      pos.c.push(cMid);
    }
  }

  const area2 = (polyPts: [number, number][]): number => {
    let sum = 0;
    for (let i = 0; i < polyPts.length; i++) {
      const a = polyPts[i];
      const b = polyPts[(i + 1) % polyPts.length];
      sum += a[0] * b[1] - a[1] * b[0];
    }
    return Math.abs(sum);
  };

  return [
    neg.c.length > 2 && area2(neg.c) > 1e-6 ? neg : null,
    pos.c.length > 2 && area2(pos.c) > 1e-6 ? pos : null,
  ];
}

function applyCreaseOp(poly: FoldPolygon, creaseName: string): FoldPolygon {
  const cr = FOLD_CREASES[creaseName];
  poly.c = poly.c.map((pt) => reflectPoint2D(pt, cr.n, cr.off));
  poly.z = 2 * cr.zh - poly.z;
  poly.par *= -1;
  poly.ops.push(FOLD_CREASE_KEYS.indexOf(creaseName));
  return poly;
}

export function buildFoldPolygons(halfLength: number): FoldPolygon[] {
  const makeHalf = (y0: number, y1: number, front: boolean): FoldPolygon => {
    const quad: [number, number][] = [
      [-1, y0],
      [1, y0],
      [1, y1],
      [-1, y1],
    ];
    return {
      s: quad,
      c: quad.map((p) => [p[0], p[1]]),
      z: 0,
      par: 1,
      ops: [],
      front,
      flap: 0,
      tri: [0, 1, 2],
      zo: 0,
      or: 1,
    };
  };

  let polys: FoldPolygon[] = [makeHalf(0, halfLength, true), makeHalf(-halfLength, 0, false)];

  for (let i = 1; i < 12; i++) {
    const cut = (halfLength * i) / 12;
    const next: FoldPolygon[] = [];
    for (const poly of polys) {
      for (const piece of clipPolygonByPlane(poly, [0, 1], poly.front ? cut : -cut)) {
        if (piece) next.push(piece);
      }
    }
    polys = next;
  }

  for (const poly of polys) {
    if (poly.front) {
      poly.c = poly.c.map(([x, y]) => [x, -y]);
      poly.z = 2;
      poly.par = -1;
    }
  }

  for (const name of ['cr', 'cl']) {
    const next: FoldPolygon[] = [];
    for (const poly of polys) {
      const [neg, pos] = clipPolygonByPlane(poly, FOLD_CREASES[name].n, 0);
      if (neg) next.push(neg);
      if (pos) next.push(applyCreaseOp(pos, name));
    }
    polys = next;
  }

  {
    const next: FoldPolygon[] = [];
    for (const poly of polys) {
      const [neg, pos] = clipPolygonByPlane(poly, [0, -1], 1);
      if (neg) next.push(neg);
      if (!pos) continue;
      let pieces: FoldPolygon[] = [pos];
      for (const side of ['r', 'l']) {
        const tipName = (poly.front ? 'tf' : 'tb') + side;
        const sub: FoldPolygon[] = [];
        for (const piece of pieces) {
          const [a, b] = clipPolygonByPlane(piece, FOLD_CREASES[tipName].n, FOLD_CREASES[tipName].off);
          if (a) sub.push(a);
          if (b) sub.push(applyCreaseOp(b, tipName));
        }
        pieces = sub;
      }
      for (const piece of pieces) {
        next.push(applyCreaseOp(piece, poly.front ? 'bf' : 'bb'));
      }
    }
    polys = next;
  }

  const planeBoundaries: [[number, number], number][] = [
    [[1, 0], 0],
    [[SQRT1_2, -SQRT1_2], SQRT1_2],
    [[-SQRT1_2, -SQRT1_2], SQRT1_2],
    [[0, -1], 0.5],
  ];
  for (const [n, off] of planeBoundaries) {
    const next: FoldPolygon[] = [];
    for (const poly of polys) {
      for (const piece of clipPolygonByPlane(poly, n, off)) {
        if (piece) next.push(piece);
      }
    }
    polys = next;
  }

  for (const poly of polys) {
    let cx = 0;
    let cy = 0;
    for (const pt of poly.c) {
      cx += pt[0];
      cy += pt[1];
    }
    cx /= poly.c.length;
    cy = -cy / poly.c.length;
    const upperLayer = poly.z >= 1.5;
    const rightSide = cx > 0;
    const flapSign = rightSide ? 1 : -1;
    const midIdx = rightSide ? 5 : 6;
    const wingIdx = rightSide ? 7 : 8;
    const keelMid = upperLayer ? 1 : 2;
    const keelBack = upperLayer ? 3 : 4;
    const absX = Math.abs(cx);

    poly.flap = 0;
    if (absX + cy > 1) {
      poly.tri = [keelBack, wingIdx, midIdx];
      poly.flap = flapSign;
    } else if (cy < 0.5) {
      poly.tri = [0, keelMid, rightSide ? 9 : 10];
    } else {
      poly.tri = [keelMid, keelBack, midIdx];
    }
    poly.zo = poly.z - 1;
  }

  return polys;
}

const FOLD_SHEET_VERT = /* glsl */ `
precision highp float;
in vec3 position, normal;
in vec2 aS;
uniform mat4 modelMatrix, viewMatrix, projectionMatrix, uLight;
out vec3 vN, vW;
out vec2 vS;
out vec4 vL;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz;
  vN = mat3(modelMatrix) * normal;
  vS = aS;
  vL = uLight * w;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FOLD_SHEET_FRAG =
  /* glsl */ `
precision highp float;
precision highp int;
` +
  GLSL_COLOR +
  GLSL_NOISE +
  /* glsl */ `
in vec3 vN, vW;
in vec2 vS;
in vec4 vL;
out vec4 o;
uniform sampler2D tA, tMip;
uniform highp sampler2D tSh;
uniform float uL, uLit, uPx, uBrim;
uniform vec4 uCr;
uniform vec3 uKey, uEye;
float lit(vec3 n, float sh){
  return .50 + .20 * n.y + .10 * n.z + .62 * max(dot(n, uKey), 0.) * sh;
}
float shadow(vec3 n){
  vec3 q = vL.xyz / vL.w * .5 + .5;
  float b = .0024 + .0030 * (1. - abs(dot(n, uKey)));
  float a = hash12(gl_FragCoord.xy) * 6.2831, s = 0.;
  mat2 m = mat2(cos(a), -sin(a), sin(a), cos(a));
  for (int i = 0; i < 10; i++) {
    float f = (float(i) + .5) / 10.;
    float t = float(i) * 2.39996;
    vec2 d = m * vec2(cos(t), sin(t)) * sqrt(f) * .011;
    s += step(q.z - b - f * .0012, texture(tSh, clamp(q.xy + d, 0.0005, 0.9995)).r);
  }
  return s / 10.;
}
float line(float d, float w){
  float f = fwidth(d);
  return exp(-d * d / (w * w + f * f * .6));
}
void main(){
  bool fr = gl_FrontFacing;
  vec3 n = normalize(vN) * (fr ? 1. : -1.);
  vec2 uv = clamp(vec2(vS.y / uL + .5, .5 - vS.x * .5), 0., 1.);
  float sh = shadow(n);
  float e0 = lit(vec3(0., 0., 1.), 1.);
  float back = max(dot(-n, uKey), 0.);
  float e = (lit(n, sh) + .07 * back) / e0;
  e = e > 1. ? 1. + (e - 1.) * .45 / (1. + (e - 1.) * 2.) : e;
  vec2 rs = vec2(textureSize(tA, 0));
  vec2 gx = dFdx(uv), gy = dFdy(uv);
  float m = max(length(gx * rs), length(gy * rs));
  vec3 ink = toLin(clamp(texture(tA, uv).rgb, 0., 1.));
  float f = smoothstep(1.015, 1.4, m);
  if (f > 0.) ink = mix(ink, textureGrad(tMip, uv, gx * .8, gy * .8).rgb, f);
  float fib = fr ? 0. : .6 * vnoise(vS * vec2(70., 110.)) + .4 * vnoise(vS * vec2(190., 240.)) - .5;
  float fine = vnoise(vS * 420.) - .5;
  vec3 paper = vec3(.92, .91, .89) * (1. + (fib * .035 + fine * .02));
  paper = mix(paper, paper * ink, .035);
  ink = mix(ink, paper, uBrim);
  vec3 c = fr ? ink : paper;
  vec2 ed = vec2(1. - abs(vS.x), uL * .5 - abs(vS.y));
  float de = min(ed.x, ed.y);
  if (fr) c = mix(c, vec3(.86), smoothstep(.006 + uPx, .004, de) * uLit);
  vec2 q = abs(vS);
  float cw = .0045;
  float k1 = line(q.y, cw) * uCr.x;
  float k2 = line((q.x - q.y) * .7071, cw) * uCr.y * step(q.y, 1.02);
  float k3 = line(q.y - 1., cw) * uCr.z;
  float k4 = line((q.x + q.y - 2.) * .7071, cw) * uCr.z * step(1., q.y);
  float k5 = line(q.x, cw) * uCr.w;
  float k6 = line((q.x + q.y - 1.) * .7071, cw) * uCr.w;
  float k = clamp(k1 + k2 + k3 + k4 + k5 + k6, 0., 1.);
  c = mix(c, fr ? mix(c, vec3(.85), .55 * (1. - uBrim)) : c * .86, k * (.5 + .5 * vnoise(vS * 90.)));
  vec3 v = normalize(uEye - vW), hv = normalize(v + uKey);
  float sp = pow(max(dot(n, hv), 0.), 28.) * .05 * sh;
  vec3 tint = mix(vec3(.93, .965, 1.04), vec3(1.), clamp(e, 0., 1.));
  vec3 lc = c * e * tint + sp;
  lc = mix(c, lc, uLit);
  o = vec4(lc, 1.);
}
`;

const FOLD_SHADOW_VERT = /* glsl */ `
precision highp float;
in vec3 position;
uniform mat4 modelMatrix, uLight;
void main(){ gl_Position = uLight * modelMatrix * vec4(position, 1.); }
`;

const FOLD_SHADOW_FRAG = /* glsl */ `
precision highp float;
out vec4 o;
void main(){ o = vec4(1.); }
`;

const FOLD_COMPOSITE_FRAG =
  GLSL_COLOR +
  /* glsl */ `
uniform sampler2D tB, tL, tN, tF;
uniform vec2 uOff, uOff2;
uniform float uS, uFade;
void main(){
  vec4 b = texture(tB, vUv), l = texture(tL, vUv);
  float s = 1. - (1. - uS * .85 * texture(tN, clamp(vUv + uOff * .35, 0.0005, 0.9995)).r)
               * (1. - uS * .8 * texture(tF, clamp(vUv + uOff2, 0.0005, 0.9995)).r);
  l *= uFade;
  s *= 1. - l.a;
  if (l.a <= 0. && s < .0008) { o = b; return; }
  vec3 c = toLin(clamp(b.rgb, 0., 1.));
  c *= mix(vec3(1.), vec3(.36, .40, .48), s);
  c = c * (1. - l.a) + l.rgb;
  o = vec4(toSrgb(c), 1.);
}
`;

// ---------------------------------------------------------------------------
// 6. Flaps Shaders
// ---------------------------------------------------------------------------

const GLSL_FLAP_TIMING =
  GLSL_HASH +
  /* glsl */ `
uniform vec2 uGrid;
uniform float uT;
float tileStart(vec2 id){
  vec2 c = (id + .5) / uGrid;
  float d = (c.x * 1.1 + (1. - c.y) * .9) / 2.;
  float h = hash12(id + 3.7);
  return .17 + d * 1.30 + h * .16 + .05 * sin(c.x * 9. + c.y * 5.);
}
int tileN(vec2 id){ return hash12(id + 17.3) > .62 ? 3 : 2; }
float flipDur(int k, int n){ return k == n - 1 ? .34 : (k == 0 ? .22 : .19); }
vec3 tileState(vec2 id){
  float t = uT - tileStart(id);
  int n = tileN(id);
  if (t <= 0.) return vec3(-1., 0., t);
  for (int k = 0; k < n; k++) {
    float d = flipDur(k, n);
    if (t < d) {
      float x = t / d, a;
      if (k == n - 1) {
        x = t / (d * .62);
        if (x < 1.) a = x * x * (1.35 - .35 * x);
        else {
          float y = (t - d * .62) / (d * .38);
          a = 1. - .085 * sin(y * 3.14159) * (1. - y);
        }
      } else {
        a = pow(x, 1.75);
      }
      return vec3(float(k), a * 3.14159265, 0.);
    }
    t -= d;
  }
  return vec3(float(n), 0., t);
}
`;

const GLSL_FLAP_FACES =
  GLSL_COLOR +
  /* glsl */ `
uniform sampler2D tA, tB;
vec3 slide(vec2 f, vec2 id){
  float h = hash12(id + 8.1);
  // Carbon-navy anodized departure board tile with brushed metallic gradient
  vec3 c = mix(vec3(.022, .042, .095), vec3(.048, .085, .175), clamp(f.y * .85 + .15 * h, 0., 1.));
  // Subtle cyan / gold telemetry ticker bars matching Board Race HUD palette
  float barTop = step(abs(f.y - .76), .045) * step(abs(f.x - .42), .28);
  float barMid = step(abs(f.y - .48), .030) * step(abs(f.x - .34), .18 + .14 * hash12(id + 4.3));
  float barBot = step(abs(f.y - .26), .024) * step(abs(f.x - .52), .22);
  vec3 accent = h < .55 ? vec3(.14, .78, .98) : vec3(.98, .74, .18);
  c = mix(c, accent * .52, barTop * .85);
  c = mix(c, vec3(.78, .93, 1.0) * .32, (barMid + barBot * .65) * .6);
  float hinge = smoothstep(.035, .005, abs(f.y - .5));
  c *= 1. - .45 * hinge;
  return c;
}
vec3 face(int k, vec2 f, vec2 id){
  int n = tileN(id);
  vec2 uv = (id + f) / uGrid;
  if (k <= 0) return toLin(clamp(textureLod(tA, uv, 0.).rgb, 0., 1.));
  if (k >= n) return toLin(clamp(textureLod(tB, uv, 0.).rgb, 0., 1.));
  if (k == 1) return slide(f, id);
  vec2 sh = floor(hash22(id + float(k)) * vec2(uGrid));
  vec2 j = mod(id + sh, uGrid);
  return toLin(clamp(textureLod(tA, (j + f) / uGrid, 0.).rgb, 0., 1.));
}
`;

const FLAPS_BG_VERT = /* glsl */ `
precision highp float;
in vec2 position;
out vec2 vUv;
void main(){
  vUv = position;
  gl_Position = vec4(position * 2. - 1., .999, 1.);
}
`;

const FLAPS_BG_FRAG =
  /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
out vec4 o;
uniform vec2 uRes;
` +
  GLSL_FLAP_TIMING +
  GLSL_FLAP_FACES +
  /* glsl */ `
void main(){
  vec2 g = vUv * uGrid;
  vec2 id = min(floor(g), uGrid - 1.);
  vec2 f = g - id;
  vec3 st = tileState(id);
  int n = tileN(id);
  float gap = st.x < -.5 ? smoothstep(-.10, 0., st.z)
            : st.x > float(n) - .5 ? 1. - smoothstep(.0, .15, st.z)
            : 1.;
  vec2 tp = uRes / uGrid;
  if (st.x < -.5 && gap <= 0.) { o = texture(tA, vUv); return; }
  if (st.x > float(n) - .5 && gap <= 0.) { o = texture(tB, vUv); return; }
  vec2 e = min(f, 1. - f) * tp;
  float line = smoothstep(.1, 1.1, min(e.x, e.y) - .25);
  float mid = smoothstep(.2, .9, abs(f.y - .5) * tp.y);
  vec3 c;
  float sh = 1.;
  if (st.x < -.5) c = face(0, f, id);
  else if (st.x > float(n) - .5) c = face(n, f, id);
  else {
    int k = int(st.x + .5);
    float th = st.y, s = sin(th), q = cos(th);
    bool top = f.y > .5;
    float d = abs(f.y - .5) * 2.;
    if (top) {
      c = face(k + 1, f, id);
      float open = smoothstep(.0, 1.35, th);
      sh = mix(.22, 1., open) * (1. - .35 * (1. - smoothstep(1.4, 3.1, th)) * exp(-d * 3.));
    } else {
      c = face(k, f, id);
      float len = s * .95 + max(-q, 0.) * 1.05;
      float soft = .10 + .22 * s;
      float shade = 1. - smoothstep(len - soft, len + soft * .6, d);
      sh = 1. - .62 * shade * smoothstep(.05, .8, th);
    }
  }
  c *= sh;
  c *= mix(1., mix(.10, 1., line), gap);
  c *= mix(1., mix(.55, 1., mid), gap);
  o = vec4(toSrgb(c), 1.);
}
`;

const FLAPS_FLAP_VERT =
  /* glsl */ `
precision highp float;
precision highp int;
in vec2 position;
out vec2 vF;
flat out vec2 vId;
flat out vec3 vSt;
uniform float uAsp;
` +
  GLSL_FLAP_TIMING +
  /* glsl */ `
void main(){
  int c = int(uGrid.x);
  vec2 id = vec2(float(gl_InstanceID % c), float(gl_InstanceID / c));
  vec3 st = tileState(id);
  vId = id;
  vSt = st;
  if (st.x < -.5 || st.x > float(tileN(id)) - .5) {
    gl_Position = vec4(2., 2., 2., 1.);
    return;
  }
  vF = vec2(position.x, .5 + position.y * .5);
  vec2 ctr = ((id + vec2(position.x, .5)) / uGrid * 2. - 1.) * vec2(uAsp, 1.);
  float hh = 1. / uGrid.y;
  float y = position.y * hh;
  float th = st.y;
  vec3 w = vec3(ctr.x, ctr.y + y * cos(th), y * sin(th));
  const float D = 2.1;
  float k = (D - w.z) / D;
  gl_Position = vec4(w.x / uAsp, w.y, (.5 - w.z) * k * .5, k);
}
`;

const FLAPS_FLAP_FRAG =
  /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vF;
flat in vec2 vId;
flat in vec3 vSt;
out vec4 o;
uniform vec2 uRes;
` +
  GLSL_FLAP_TIMING +
  GLSL_FLAP_FACES +
  /* glsl */ `
void main(){
  float th = vSt.y;
  int k = int(vSt.x + .5);
  float s = sin(th), c = cos(th);
  vec3 col;
  float e;
  float d = (vF.y - .5) * 2.;
  vec2 tp = uRes / uGrid;
  float gx = min(vF.x, 1. - vF.x) * tp.x;
  if (gx < .9) discard;
  bool front = gl_FrontFacing;
  if (front) {
    col = face(k, vF, vId);
    float l = .8 * c - .6 * s;
    e = .30 + .70 * max(l, 0.) / .8;
    e *= 1. - .18 * s * (1. - d);
  } else {
    col = face(k + 1, vec2(vF.x, 1. - vF.y), vId);
    float l = .6 * s - .8 * c;
    e = .30 + .70 * max(l, 0.) / .8;
    float sp = smoothstep(.12, .0, abs(th - 2.25));
    e = mix(1., e, s);
    col += vec3(.05) * sp * s;
  }
  float tip = smoothstep(2.2, .6, (1. - d) * tp.y * .5);
  col = mix(col, col * .55 + vec3(.16), tip * s * .8);
  o = vec4(toSrgb(min(col * e, vec3(1.))), 1.);
}
`;

// ---------------------------------------------------------------------------
// 7. Line Shaders (3-stage vertical downsample + slit-scan + glowing string)
// ---------------------------------------------------------------------------

const LINE_DOWNSAMPLE_FRAG =
  GLSL_COLOR +
  /* glsl */ `
uniform sampler2D tA;
uniform float uN, uLin;
void main(){
  vec3 s = vec3(0.);
  float h = 1. / max(uN, 1.);
  for (int i = 0; i < 10; i++) {
    vec2 u = clamp(vec2(vUv.x, vUv.y + ((float(i) + .5) / 10. - .5) * h), 0.0005, 0.9995);
    vec3 c = textureLod(tA, u, 0.).rgb;
    s += uLin > .5 ? toLin(clamp(c, 0., 1.)) : c;
  }
  o = vec4(s * .1, 1.);
}
`;

const LINE_COMPOSITE_FRAG =
  GLSL_COLOR +
  GLSL_NOISE +
  /* glsl */ `
uniform sampler2D tA, tB, a0, a1, a2, b0, b1, b2;
uniform float p, uAsp;
float io(float t){
  t = clamp(t, 0., 1.);
  return t < .5 ? 16. * t * t * t * t * t : 1. - pow(-2. * t + 2., 5.) * .5;
}
float ss(float a, float b, float x){ return smoothstep(a, b, x); }
float sA(float x, float q){
  float d = abs(x - .5) * 2.;
  float k = io((q - .015 - .13 * d - .012 * sin(x * 40.)) / .31);
  return mix(1., .0022, k);
}
float sB(float x, float q){
  float d = 1. - abs(x - .5) * 2.;
  float k = (q - .52 - .13 * d * d - .02 * (vnoise(vec2(x * 7., 3.)) - .5)) / .32;
  k = clamp(k, 0., 1.);
  k = k * k * k * (k * (k * 6. - 15.) + 10.);
  return mix(.0022, 1., k);
}
float yl(float x, float q){
  float a = ss(.10, .40, q) * (1. - ss(.52, .86, q));
  float t = q * 15.;
  float w = sin(3.14159 * x);
  return .5 + a * w * (
    .060 * sin(3.14159 * x) * cos(t * 1.0)
    + .034 * sin(6.28318 * x + .3) * cos(t * 1.9 + .6)
    + .016 * sin(3.14159 * 5. * x) * cos(t * 3.1)
  );
}
vec3 colA(float x, float y, float s, sampler2D t, sampler2D c0, sampler2D c1, sampler2D c2, float px){
  vec2 u = vec2(x, y);
  float m = px / s;
  vec3 c = toLin(clamp(texture(t, u).rgb, 0., 1.));
  float l = m;
  c = mix(c, textureLod(c0, u, 0.).rgb, ss(1.3, 7., l));
  c = mix(c, textureLod(c1, u, 0.).rgb, ss(7., 50., l));
  c = mix(c, textureLod(c2, u, 0.).rgb, ss(50., 240., l));
  return c;
}
void main(){
  float x = vUv.x;
  float H = max(uRes.y, 1.);
  vec3 acc = vec3(0.);
  float s1 = sA(x, p), s2 = sB(x, p);
  float y1 = yl(x, p);
  if (p > .9 && s2 >= 1.) { o = vec4(texture(tB, vUv).rgb, 1.); return; }
  if (p < .1 && s1 >= 1.) { o = vec4(texture(tA, vUv).rgb, 1.); return; }
  float lp = 1. / H;
  vec3 la = textureLod(a2, vec2(x, .5), 0.).rgb;
  vec3 lb = textureLod(b2, vec2(x, .5), 0.).rgb;
  float toB = ss(.44, .60, p + .05 * sin(x * 9.));
  float j = hash12(gl_FragCoord.xy + floor(p * 500.));
  const int N = 12;
  if (p < .62) {
    vec3 c = vec3(0.);
    for (int i = 0; i < N; i++) {
      float f = (float(i) + .5 + (j - .5) * .8) / float(N);
      float q = p - .016 * f;
      float s = sA(x, q);
      float yc = mix(.5, yl(x, q), ss(1., .4, s));
      float y = (vUv.y - yc) / s + .5;
      float e = min(y, 1. - y) * s * H;
      float cov = clamp(e + .5, 0., 1.);
      if (cov <= 0.) continue;
      float gain = 1. + 1.6 * pow(1. - s, 6.) + .25 * (1. - s);
      c += cov * gain * colA(x, clamp(y, 0., 1.), s, tA, a0, a1, a2, 1.) / float(N);
    }
    acc += c * (1. - ss(.48, .60, p));
  }
  if (p > .46) {
    vec3 c = vec3(0.);
    for (int i = 0; i < N; i++) {
      float f = (float(i) + .5 + (j - .5) * .8) / float(N);
      float q = min(1., p) - .014 * f * (1. - ss(.93, .995, p));
      float s = sB(x, q);
      float yc = mix(.5, yl(x, q), ss(1., .4, s));
      float y = (vUv.y - yc) / s + .5;
      float e = min(y, 1. - y) * s * H;
      float cov = clamp(e + .5, 0., 1.);
      if (cov <= 0.) continue;
      float gain = 1. + 1.6 * pow(1. - s, 6.) + .25 * (1. - s);
      c += cov * gain * colA(x, clamp(y, 0., 1.), s, tB, b0, b1, b2, 1.) / float(N);
    }
    acc += c * ss(.47, .60, p);
  }
  float hold = ss(.16, .44, p) * (1. - ss(.62, .95, p));
  vec3 lc = max(mix(la, lb, toB), la * .16 * (1. - ss(.75, .97, p)));
  lc = lc / (max(lc.r, max(lc.g, lc.b)) + .06) * pow(luma(lc) + .015, .42);
  float sl = (yl(x + .002, p) - yl(x - .002, p)) / .004 / uAsp;
  float dy = abs(vUv.y - y1) / sqrt(1. + sl * sl);
  float w = mix(.0050, .0015, ss(.2, .45, p));
  float core = 1. - ss(w * .55, w * .55 + lp * 1.6, dy);
  float h1 = exp(-dy * 80.) * .62;
  float h2 = exp(-dy * 15.) * .19;
  float h3 = exp(-dy * 4.2) * .055;
  float sweep = .85 + .15 * sin(x * 26. - p * 60.) * sin(x * 7. + p * 31.);
  acc += hold * lc * (core * 2.3 + (h1 + h2 + h3) * sweep) * 1.15;
  acc += hold * core * luma(lc) * vec3(.5);
  float gh = (1. - ss(.0, .34, p - .12 * abs(x - .5))) * step(s1, .999);
  if (gh > 0. && p < .5) {
    acc += textureLod(a0, vec2(x, vUv.y), 0.).rgb * .10 * gh * gh;
  }
  acc = mix(acc, 1. - exp(-acc * 1.25), hold * ss(.6, 1.2, max(acc.r, max(acc.g, acc.b))));
  o = vec4(toSrgb(acc), 1.);
}
`;

// ---------------------------------------------------------------------------
// Projective homography & corner helpers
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

function normalizeCornersToClip(
  corners: readonly [number, number][] | undefined,
  renderer?: THREE.WebGLRenderer,
): [number, number][] | null {
  if (!corners || corners.length !== 4) return null;
  const looksLikeDomPixels = corners.some(([x, y]) => Math.abs(x) > 2.5 || Math.abs(y) > 2.5);
  if (!looksLikeDomPixels) {
    return corners.map(([x, y]) => [x, y]);
  }
  const el = renderer?.domElement;
  const rect = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  const vw = rect && rect.width > 1 ? rect.width : (typeof window !== 'undefined' && window.innerWidth) || 1920;
  const vh = rect && rect.height > 1 ? rect.height : (typeof window !== 'undefined' && window.innerHeight) || 1080;
  const left = rect ? rect.left : 0;
  const top = rect ? rect.top : 0;
  return corners.map(([x, y]) => [((x - left) / vw) * 2 - 1, 1 - ((y - top) / vh) * 2]);
}

function isSoftwareWebGL(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  const rendererStr = String(gl.getParameter(gl.RENDERER) ?? '');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const unmasked = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '') : '';
  return /SwiftShader|llvmpipe|Software|Basic Render/i.test(`${rendererStr} ${unmasked}`);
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
  depth?: boolean;
  depthTexture?: THREE.DepthTexture;
  samples?: number;
}): THREE.WebGLRenderTarget {
  const targetOpts: THREE.RenderTargetOptions = {
    type: opts.type ?? THREE.HalfFloatType,
    depthBuffer: Boolean(opts.depth),
    stencilBuffer: false,
    samples: opts.samples ?? 0,
    minFilter: opts.mips ? THREE.LinearMipmapLinearFilter : (opts.filter ?? THREE.LinearFilter),
    magFilter: opts.filter ?? THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    generateMipmaps: Boolean(opts.mips),
  };
  if (opts.depthTexture) {
    targetOpts.depthTexture = opts.depthTexture;
  }
  const rt = new THREE.WebGLRenderTarget(2, 2, targetOpts);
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

  // All internal targets park at 2x2 whenever !active
  private readonly rtA: THREE.WebGLRenderTarget;
  private readonly rtB: THREE.WebGLRenderTarget;
  private readonly mipA: THREE.WebGLRenderTarget;
  private readonly mipB: THREE.WebGLRenderTarget;
  private readonly msaaTarget: THREE.WebGLRenderTarget;
  private readonly maskNearPing: THREE.WebGLRenderTarget;
  private readonly maskNear: THREE.WebGLRenderTarget;
  private readonly maskFarPing: THREE.WebGLRenderTarget;
  private readonly maskFar: THREE.WebGLRenderTarget;

  // Wash & Daybreak targets
  private readonly washHeight: THREE.WebGLRenderTarget;
  private readonly bokehHalf: THREE.WebGLRenderTarget;
  private readonly bokehA: THREE.WebGLRenderTarget;
  private readonly bokehB: THREE.WebGLRenderTarget;
  private readonly sparkleTarget: THREE.WebGLRenderTarget;

  // Fold 1024^2 shadow target (parked 2x2 when !active)
  private readonly foldShadowTarget: THREE.WebGLRenderTarget;

  // Line 3-stage vertical downsample pyramids (parked 2x2 when !active)
  private readonly linePyrA: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly linePyrB: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];

  // Fullscreen passes
  private readonly copyPass: FullscreenPass;
  private readonly fadePass: FullscreenPass;
  private readonly mipPass: FullscreenPass;
  private readonly maskBlurPass: FullscreenPass;
  private readonly washHeightPass: FullscreenPass;
  private readonly washCompositePass: FullscreenPass;
  private readonly bokeh40Pass: FullscreenPass;
  private readonly cleanup12Pass: FullscreenPass;
  private readonly daybreakCompositePass: FullscreenPass;
  private readonly slamPass: FullscreenPass;
  private readonly portalPass: FullscreenPass;
  private readonly tearCompositePass: FullscreenPass;
  private readonly foldCompositePass: FullscreenPass;
  private readonly lineDownsamplePass: FullscreenPass;
  private readonly lineCompositePass: FullscreenPass;

  // Daybreak Sparkles
  private readonly sparkleScene = new THREE.Scene();
  private readonly sparkleGeo: THREE.InstancedBufferGeometry;
  private readonly sparkleMat: THREE.RawShaderMaterial;
  private readonly sparkleUniforms: {
    tM: { value: THREE.Texture | null };
    p: { value: number };
    uAsp: { value: number };
    uTime: { value: number };
  };

  // Tear 3D curl + 46 confetti scraps
  private readonly tearScene = new THREE.Scene();
  private readonly tearSheetGeo: THREE.BufferGeometry;
  private readonly tearSheetMat: THREE.RawShaderMaterial;
  private readonly tearScrapGeo: THREE.InstancedBufferGeometry;
  private readonly tearScrapMat: THREE.RawShaderMaterial;
  private readonly tearUniforms: {
    uAsp: { value: number };
    uP: { value: number };
    uYf: { value: number };
    uW2: { value: number };
    tA: { value: THREE.Texture | null };
    tB: { value: THREE.Texture | null };
    uRes: { value: THREE.Vector2 };
    uPx: { value: number };
    uT: { value: number };
  };

  // Fold 3D origami + shadow scene
  private readonly foldCam: THREE.PerspectiveCamera;
  private readonly foldLightCam = new THREE.OrthographicCamera(-2.3, 2.3, 2.3, -2.3, 0.1, 9);
  private readonly foldScene = new THREE.Scene();
  private readonly foldShadowScene = new THREE.Scene();
  private readonly foldSheetGroup = new THREE.Group();
  private readonly foldShadowGroup = new THREE.Group();
  private readonly foldSheetMat: THREE.RawShaderMaterial;
  private readonly foldShadowMat: THREE.RawShaderMaterial;
  private readonly foldUniforms: {
    tA: { value: THREE.Texture | null };
    tMip: { value: THREE.Texture | null };
    tSh: { value: THREE.DepthTexture };
    uL: { value: number };
    uLit: { value: number };
    uPx: { value: number };
    uBrim: { value: number };
    uCr: { value: THREE.Vector4 };
    uKey: { value: THREE.Vector3 };
    uEye: { value: THREE.Vector3 };
    uLight: { value: THREE.Matrix4 };
  };
  private foldGeo: THREE.BufferGeometry | null = null;
  private foldPosAttr: THREE.BufferAttribute | null = null;
  private foldNormAttr: THREE.BufferAttribute | null = null;
  private foldSheetMesh: THREE.Mesh | null = null;
  private foldShadowMesh: THREE.Mesh | null = null;
  private foldCurHalfLen = 0;
  private foldVertRefs: FoldVertRef[] = [];
  private readonly foldCreaseMats = FOLD_CREASE_KEYS.map(() => new THREE.Matrix4());
  private readonly foldPlanePts: [number, number, number][] = FOLD_KEYFRAMES.map(() => [0, 0, 0]);
  private readonly foldTmpMat = new THREE.Matrix4();
  private readonly foldTmpAxis = new THREE.Vector3();
  private readonly foldWorldMat = new THREE.Matrix4();
  private readonly foldWorldQuat = new THREE.Quaternion();
  private readonly foldWorldEuler = new THREE.Euler();
  private readonly foldWorldPos = new THREE.Vector3();
  private readonly foldWorldScale = new THREE.Vector3();

  // Flaps mechanical departure-board
  private readonly flapsScene = new THREE.Scene();
  private readonly flapsBgGeo: THREE.BufferGeometry;
  private readonly flapsBgMat: THREE.RawShaderMaterial;
  private readonly flapsFlapGeo: THREE.InstancedBufferGeometry;
  private readonly flapsFlapMat: THREE.RawShaderMaterial;
  private readonly flapsUniforms: {
    uGrid: { value: THREE.Vector2 };
    uT: { value: number };
    uAsp: { value: number };
    tA: { value: THREE.Texture | null };
    tB: { value: THREE.Texture | null };
    uRes: { value: THREE.Vector2 };
  };

  private readonly homography = new THREE.Matrix3();
  private readonly fullCorners: [number, number][] = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
  private customCorners: [number, number][] | null = null;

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
  private activeKindForTargets: TransitionKind | null = null;
  private desiredMsaaSamples = 0;
  private samplesResolved = false;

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
    this.msaaTarget = createTarget({ type: THREE.HalfFloatType, depth: true, samples: 0 });
    this.maskNearPing = createTarget({ type: THREE.HalfFloatType });
    this.maskNear = createTarget({ type: THREE.HalfFloatType });
    this.maskFarPing = createTarget({ type: THREE.HalfFloatType });
    this.maskFar = createTarget({ type: THREE.HalfFloatType });

    this.washHeight = createTarget({ type: THREE.HalfFloatType });
    this.bokehHalf = createTarget({ type: THREE.HalfFloatType });
    this.bokehA = createTarget({ type: THREE.HalfFloatType });
    this.bokehB = createTarget({ type: THREE.HalfFloatType });
    this.sparkleTarget = createTarget({ type: THREE.HalfFloatType });

    const shadowDepthTex = new THREE.DepthTexture(2, 2, THREE.UnsignedIntType);
    shadowDepthTex.minFilter = THREE.NearestFilter;
    shadowDepthTex.magFilter = THREE.NearestFilter;
    this.foldShadowTarget = createTarget({
      type: THREE.UnsignedByteType,
      depth: true,
      depthTexture: shadowDepthTex,
      filter: THREE.NearestFilter,
    });

    this.linePyrA = [
      createTarget({ type: THREE.HalfFloatType }),
      createTarget({ type: THREE.HalfFloatType }),
      createTarget({ type: THREE.HalfFloatType }),
    ];
    this.linePyrB = [
      createTarget({ type: THREE.HalfFloatType }),
      createTarget({ type: THREE.HalfFloatType }),
      createTarget({ type: THREE.HalfFloatType }),
    ];

    this.copyPass = this.makePass(COPY_FRAG, { tA: null });
    this.fadePass = this.makePass(FADE_FRAG, { tA: null, tB: null, p: 0 });
    this.mipPass = this.makePass(MIP_FRAG, { tA: null });
    this.maskBlurPass = this.makePass(MASK_BLUR_FRAG, {
      tA: null,
      uD: new THREE.Vector2(),
      uCh: 1,
    });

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

    this.tearCompositePass = this.makePass(TEAR_COMPOSITE_FRAG, {
      tB: null,
      tL: this.msaaTarget.texture,
      tN: this.maskNear.texture,
      tF: this.maskFar.texture,
      uAsp: 1,
      uS: 1,
    });

    this.foldCompositePass = this.makePass(FOLD_COMPOSITE_FRAG, {
      tB: null,
      tL: this.msaaTarget.texture,
      tN: this.maskNear.texture,
      tF: this.maskFar.texture,
      uOff: new THREE.Vector2(),
      uOff2: new THREE.Vector2(),
      uS: 0,
      uFade: 1,
    });

    this.lineDownsamplePass = this.makePass(LINE_DOWNSAMPLE_FRAG, {
      tA: null,
      uN: 1,
      uLin: 1,
    });
    this.lineCompositePass = this.makePass(LINE_COMPOSITE_FRAG, {
      tA: null,
      tB: null,
      a0: this.linePyrA[0].texture,
      a1: this.linePyrA[1].texture,
      a2: this.linePyrA[2].texture,
      b0: this.linePyrB[0].texture,
      b1: this.linePyrB[1].texture,
      b2: this.linePyrB[2].texture,
      p: 0,
      uAsp: 1,
    });

    // --- Daybreak sparkles ---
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

    // --- Tear 3D curl + scraps ---
    this.tearUniforms = {
      uAsp: { value: 1 },
      uP: { value: 0 },
      uYf: { value: 2 },
      uW2: { value: 0 },
      tA: { value: null },
      tB: { value: null },
      uRes: { value: new THREE.Vector2(2, 2) },
      uPx: { value: 0.002 },
      uT: { value: 0 },
    };
    const tearMatOpts = {
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      glslVersion: THREE.GLSL3,
      uniforms: this.tearUniforms,
    };
    this.tearSheetMat = new THREE.RawShaderMaterial({
      ...tearMatOpts,
      vertexShader: TEAR_SHEET_VERT,
      fragmentShader: TEAR_SHEET_FRAG,
    });
    this.tearSheetGeo = new THREE.BufferGeometry();
    const tearVerts: number[] = [];
    const tearIndices: number[] = [];
    for (const sg of [-1, 1]) {
      const base = tearVerts.length / 3;
      for (let ix = 0; ix <= TEAR_SEG_X; ix++) {
        for (let iy = 0; iy <= TEAR_SEG_Y; iy++) {
          tearVerts.push(ix / TEAR_SEG_X, iy / TEAR_SEG_Y, sg);
        }
      }
      for (let ix = 0; ix < TEAR_SEG_X; ix++) {
        for (let iy = 0; iy < TEAR_SEG_Y; iy++) {
          const s = base + ix * (TEAR_SEG_Y + 1) + iy;
          const m = s + TEAR_SEG_Y + 1;
          if (sg < 0) tearIndices.push(s, m, m + 1, s, m + 1, s + 1);
          else tearIndices.push(s, m + 1, m, s, s + 1, m + 1);
        }
      }
    }
    this.tearSheetGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tearVerts), 3));
    this.tearSheetGeo.setIndex(tearIndices);
    this.tearSheetGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const tearSheetMesh = new THREE.Mesh(this.tearSheetGeo, this.tearSheetMat);
    tearSheetMesh.frustumCulled = false;
    tearSheetMesh.renderOrder = 0;
    this.tearScene.matrixWorldAutoUpdate = false;
    this.tearScene.add(tearSheetMesh);

    this.tearScrapMat = new THREE.RawShaderMaterial({
      ...tearMatOpts,
      vertexShader: TEAR_SCRAP_VERT,
      fragmentShader: TEAR_SCRAP_FRAG,
    });
    this.tearScrapGeo = new THREE.InstancedBufferGeometry();
    this.tearScrapGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2),
    );
    this.tearScrapGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.tearScrapGeo.instanceCount = TEAR_SCRAPS;
    this.tearScrapGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const tearScrapMesh = new THREE.Mesh(this.tearScrapGeo, this.tearScrapMat);
    tearScrapMesh.frustumCulled = false;
    tearScrapMesh.renderOrder = 1;
    this.tearScene.add(tearScrapMesh);

    // --- Fold origami 3D + shadow ---
    const foldCamDist = 3.1;
    this.foldCam = new THREE.PerspectiveCamera(
      (2 * Math.atan(1 / foldCamDist) * 180) / Math.PI,
      1,
      0.6,
      14,
    );
    this.foldCam.position.z = foldCamDist;
    this.foldCam.updateMatrixWorld();

    this.foldSheetGroup.matrixAutoUpdate = false;
    this.foldShadowGroup.matrixAutoUpdate = false;
    this.foldScene.add(this.foldSheetGroup);
    this.foldShadowScene.add(this.foldShadowGroup);

    this.foldUniforms = {
      tA: { value: null },
      tMip: { value: this.mipA.texture },
      tSh: { value: shadowDepthTex },
      uL: { value: 2 },
      uLit: { value: 0 },
      uPx: { value: 0.001 },
      uBrim: { value: 0 },
      uCr: { value: new THREE.Vector4() },
      uKey: { value: new THREE.Vector3(-0.45, 0.62, 0.64).normalize() },
      uEye: { value: this.foldCam.position },
      uLight: { value: new THREE.Matrix4() },
    };
    this.foldSheetMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.foldUniforms,
      side: THREE.DoubleSide,
      vertexShader: FOLD_SHEET_VERT,
      fragmentShader: FOLD_SHEET_FRAG,
    });
    this.foldShadowMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: this.foldUniforms,
      side: THREE.DoubleSide,
      vertexShader: FOLD_SHADOW_VERT,
      fragmentShader: FOLD_SHADOW_FRAG,
    });
    this.rebuildFoldMesh(1.6);

    // --- Flaps mechanical departure-board ---
    this.flapsUniforms = {
      uGrid: { value: new THREE.Vector2(12, FLAP_ROWS) },
      uT: { value: 0 },
      uAsp: { value: 1 },
      tA: { value: null },
      tB: { value: null },
      uRes: { value: new THREE.Vector2(2, 2) },
    };
    this.flapsBgMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      depthTest: false,
      depthWrite: false,
      uniforms: this.flapsUniforms,
      vertexShader: FLAPS_BG_VERT,
      fragmentShader: FLAPS_BG_FRAG,
    });
    this.flapsBgGeo = new THREE.BufferGeometry();
    this.flapsBgGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.flapsBgGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const flapsBgMesh = new THREE.Mesh(this.flapsBgGeo, this.flapsBgMat);
    flapsBgMesh.frustumCulled = false;
    flapsBgMesh.renderOrder = 0;
    this.flapsScene.matrixWorldAutoUpdate = false;
    this.flapsScene.add(flapsBgMesh);

    this.flapsFlapGeo = new THREE.InstancedBufferGeometry();
    this.flapsFlapGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2),
    );
    this.flapsFlapGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.flapsFlapGeo.instanceCount = 12 * FLAP_ROWS;
    this.flapsFlapGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.flapsFlapMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      side: THREE.DoubleSide,
      uniforms: this.flapsUniforms,
      vertexShader: FLAPS_FLAP_VERT,
      fragmentShader: FLAPS_FLAP_FRAG,
    });
    const flapsFlapMesh = new THREE.Mesh(this.flapsFlapGeo, this.flapsFlapMat);
    flapsFlapMesh.frustumCulled = false;
    flapsFlapMesh.renderOrder = 1;
    this.flapsScene.add(flapsFlapMesh);

    if (renderer) {
      this.resolveMsaaSamples(renderer);
    }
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
    this.resolveMsaaSamples(renderer);
  }

  start(
    kind: TransitionKind,
    snapshotTargetOrTex: THREE.WebGLRenderTarget | THREE.Texture,
    opts?: TransitionStartOptions,
  ): void {
    if (this.disposed) return;
    this.manualMode = false;
    this.manualTexA = null;
    this.manualTexB = null;
    this.kindValue = kind;
    this.elapsed = 0;
    this.speedMult = 1;
    this.customCorners = normalizeCornersToClip(opts?.corners, this.renderer);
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
      this.customCorners = null;
      this.parkAllTargets();
    }
  }

  setManualProgress(
    kind: TransitionKind,
    p: number,
    texA: THREE.Texture,
    texB: THREE.Texture,
    opts?: TransitionStartOptions,
  ): void {
    if (this.disposed) return;
    this.kindValue = kind;
    this.manualMode = true;
    this.manualP = clamp01(p);
    this.manualTexA = texA;
    this.manualTexB = texB;
    this.customCorners = normalizeCornersToClip(opts?.corners, this.renderer);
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
    this.resolveMsaaSamples(renderer);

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

      this.ensureTargetSizes(w, h, this.kindValue);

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

      if (this.reducedMotion || this.kindValue === 'fade') {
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
        case 'portal-out':
          this.renderPortalOut(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'fold':
          this.renderFold(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'tear':
          this.renderTear(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'flaps':
          this.renderFlaps(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
          break;
        case 'line':
          this.renderLine(renderer, texA, texB, p, aspect, w, h, dstTargetOrNull);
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
    this.resolveMsaaSamples(renderer);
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

      renderer.setRenderTarget(this.msaaTarget);
      renderer.setViewport(0, 0, 2, 2);
      renderer.compile(this.tearScene, this.dummyCam);
      renderer.compile(this.flapsScene, this.dummyCam);
      renderer.compile(this.foldScene, this.foldCam);

      renderer.setRenderTarget(this.foldShadowTarget);
      renderer.setViewport(0, 0, 2, 2);
      renderer.compile(this.foldShadowScene, this.foldCam);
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
    this.tearSheetGeo.dispose();
    this.tearSheetMat.dispose();
    this.tearScrapGeo.dispose();
    this.tearScrapMat.dispose();
    this.foldGeo?.dispose();
    this.foldSheetMat.dispose();
    this.foldShadowMat.dispose();
    this.flapsBgGeo.dispose();
    this.flapsBgMat.dispose();
    this.flapsFlapGeo.dispose();
    this.flapsFlapMat.dispose();
    this.fsGeo.dispose();

    this.rtA.dispose();
    this.rtB.dispose();
    this.mipA.dispose();
    this.mipB.dispose();
    this.msaaTarget.dispose();
    this.maskNearPing.dispose();
    this.maskNear.dispose();
    this.maskFarPing.dispose();
    this.maskFar.dispose();
    this.washHeight.dispose();
    this.bokehHalf.dispose();
    this.bokehA.dispose();
    this.bokehB.dispose();
    this.sparkleTarget.dispose();
    this.foldShadowTarget.depthTexture?.dispose();
    this.foldShadowTarget.dispose();
    for (const t of this.linePyrA) t.dispose();
    for (const t of this.linePyrB) t.dispose();
  }

  private resolveMsaaSamples(renderer: THREE.WebGLRenderer): void {
    if (this.samplesResolved) return;
    this.samplesResolved = true;
    const gl = renderer.getContext();
    const soft = isSoftwareWebGL(gl);
    this.desiredMsaaSamples = soft ? 0 : Math.min(4, renderer.capabilities.maxSamples ?? 0);
    if (this.msaaTarget.samples !== this.desiredMsaaSamples) {
      this.msaaTarget.samples = this.desiredMsaaSamples;
      this.msaaTarget.dispose();
    }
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

  private ensureTargetSizes(w: number, h: number, kind: TransitionKind | null): void {
    if (!this.parked && this.activeW === w && this.activeH === h && this.activeKindForTargets === kind) return;
    this.parked = false;
    this.activeW = w;
    this.activeH = h;
    this.activeKindForTargets = kind;

    this.rtA.setSize(w, h);
    this.rtB.setSize(w, h);

    const needsMips = kind === 'wash' || kind === 'daybreak' || kind === 'portal-in' || kind === 'portal-out' || kind === 'fold';
    if (needsMips) {
      this.mipA.setSize(w, h);
      if (kind === 'wash' || kind === 'daybreak' || kind === 'portal-out') {
        this.mipB.setSize(w, h);
      } else {
        this.mipB.setSize(2, 2);
      }
    } else {
      this.mipA.setSize(2, 2);
      this.mipB.setSize(2, 2);
    }

    if (kind === 'wash') {
      const whW = Math.max(2, Math.round(w * 0.66));
      const whH = Math.max(2, Math.round(h * 0.66));
      this.washHeight.setSize(whW, whH);
    } else {
      this.washHeight.setSize(2, 2);
    }

    if (kind === 'daybreak') {
      const hw = Math.max(2, Math.round(w * 0.5));
      const hh = Math.max(2, Math.round(h * 0.5));
      this.bokehHalf.setSize(hw, hh);
      this.bokehA.setSize(hw, hh);
      this.bokehB.setSize(hw, hh);
      this.sparkleTarget.setSize(hw, hh);
    } else {
      this.bokehHalf.setSize(2, 2);
      this.bokehA.setSize(2, 2);
      this.bokehB.setSize(2, 2);
      this.sparkleTarget.setSize(2, 2);
    }

    if (kind === 'tear' || kind === 'fold' || kind === 'flaps') {
      this.msaaTarget.setSize(w, h);
    } else {
      this.msaaTarget.setSize(2, 2);
    }

    if (kind === 'tear' || kind === 'fold') {
      const nw = Math.max(2, Math.round(w * 0.25));
      const nh = Math.max(2, Math.round(h * 0.25));
      const fw = Math.max(2, Math.round(w * 0.125));
      const fh = Math.max(2, Math.round(h * 0.125));
      this.maskNearPing.setSize(nw, nh);
      this.maskNear.setSize(nw, nh);
      this.maskFarPing.setSize(fw, fh);
      this.maskFar.setSize(fw, fh);
    } else {
      this.maskNearPing.setSize(2, 2);
      this.maskNear.setSize(2, 2);
      this.maskFarPing.setSize(2, 2);
      this.maskFar.setSize(2, 2);
    }

    if (kind === 'fold') {
      this.foldShadowTarget.setSize(1024, 1024);
      if (this.foldShadowTarget.depthTexture) {
        this.foldShadowTarget.depthTexture.image.width = 1024;
        this.foldShadowTarget.depthTexture.image.height = 1024;
      }
    } else {
      this.foldShadowTarget.setSize(2, 2);
      if (this.foldShadowTarget.depthTexture) {
        this.foldShadowTarget.depthTexture.image.width = 2;
        this.foldShadowTarget.depthTexture.image.height = 2;
      }
    }

    if (kind === 'line') {
      this.linePyrA[0].setSize(1280, 160);
      this.linePyrA[1].setSize(1280, 20);
      this.linePyrA[2].setSize(1280, 2);
      this.linePyrB[0].setSize(1280, 160);
      this.linePyrB[1].setSize(1280, 20);
      this.linePyrB[2].setSize(1280, 2);
    } else {
      for (const t of this.linePyrA) t.setSize(2, 2);
      for (const t of this.linePyrB) t.setSize(2, 2);
    }
  }

  private parkAllTargets(): void {
    if (this.parked) return;
    this.parked = true;
    this.activeW = 2;
    this.activeH = 2;
    this.activeKindForTargets = null;
    this.rtA.setSize(2, 2);
    this.rtB.setSize(2, 2);
    this.mipA.setSize(2, 2);
    this.mipB.setSize(2, 2);
    this.msaaTarget.setSize(2, 2);
    this.maskNearPing.setSize(2, 2);
    this.maskNear.setSize(2, 2);
    this.maskFarPing.setSize(2, 2);
    this.maskFar.setSize(2, 2);
    this.washHeight.setSize(2, 2);
    this.bokehHalf.setSize(2, 2);
    this.bokehA.setSize(2, 2);
    this.bokehB.setSize(2, 2);
    this.sparkleTarget.setSize(2, 2);
    this.foldShadowTarget.setSize(2, 2);
    if (this.foldShadowTarget.depthTexture) {
      this.foldShadowTarget.depthTexture.image.width = 2;
      this.foldShadowTarget.depthTexture.image.height = 2;
    }
    for (const t of this.linePyrA) t.setSize(2, 2);
    for (const t of this.linePyrB) t.setSize(2, 2);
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
      this.ensureTargetSizes(w, h, this.kindValue);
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

  private updateMaskBlur(
    renderer: THREE.WebGLRenderer,
    sourceTex: THREE.Texture,
    aspect: number,
    radius: number,
  ): void {
    const runPass = (
      tex: THREE.Texture,
      outTarget: THREE.WebGLRenderTarget,
      dx: number,
      dy: number,
      useAlpha: number,
    ) => {
      this.maskBlurPass.u.tA.value = tex;
      (this.maskBlurPass.u.uD.value as THREE.Vector2).set(dx, dy);
      this.maskBlurPass.u.uCh.value = useAlpha;
      this.maskBlurPass.render(renderer, outTarget, outTarget.width, outTarget.height);
    };

    runPass(sourceTex, this.maskNearPing, (radius / aspect) * 0.35, 0, 1);
    runPass(this.maskNearPing.texture, this.maskNear, 0, radius * 0.35, 0);
    runPass(this.maskNear.texture, this.maskFarPing, (radius / aspect) * 1.1, 0, 0);
    runPass(this.maskFarPing.texture, this.maskFar, 0, radius * 1.1, 0);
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
    const tau = (p - SLAM_IMPACT_P) * SLAM_PHYS_DUR;
    u.tA.value = texA;
    u.tB.value = texB;
    u.uK.value = preK;
    u.uTau.value = tau;
    u.uAsp.value = aspect;

    let cx = 0;
    let cy = -0.04;
    if (this.customCorners) {
      cx =
        (this.customCorners[0][0] +
          this.customCorners[1][0] +
          this.customCorners[2][0] +
          this.customCorners[3][0]) *
        0.25;
      cy =
        (this.customCorners[0][1] +
          this.customCorners[1][1] +
          this.customCorners[2][1] +
          this.customCorners[3][1]) *
        0.25;
      (u.uC.value as THREE.Vector2).set(clamp01(cx * 0.5 + 0.5), clamp01(cy * 0.5 + 0.5));
    } else {
      (u.uC.value as THREE.Vector2).set(0.5, 0.46);
    }

    if (tau < 0) {
      const f = 0.93 + 0.75 * preK * preK * preK;
      const hh = (1 - preK) * 0.16;
      const defaultQuad: [number, number][] = [
        [cx - f * (1 + hh), cy + f * 1.02],
        [cx + f * (1 + hh), cy + f * 1.02],
        [cx + f * (1 - hh), cy - f],
        [cx - f * (1 - hh), cy - f],
      ];
      const corners = this.customCorners
        ? defaultQuad.map((dq, idx) => [
            lerp(this.customCorners![idx][0], dq[0], smoothstep(preK)),
            lerp(this.customCorners![idx][1], dq[1], smoothstep(preK)),
          ] as [number, number])
        : defaultQuad;
      solveHomography(corners, this.homography);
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
    const corners = this.customCorners
      ? this.fullCorners.map((fc, i) => [
          lerp(fc[0], this.customCorners![i][0], k),
          lerp(fc[1], this.customCorners![i][1], k),
        ] as [number, number])
      : defaultPortalCorners(aspect, k);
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

  private renderPortalOut(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const k = smoothstep(invLerp(0.02, 0.99, p));
    const alpha = smoothstep(invLerp(0.02, 0.3, p));
    const corners = this.customCorners
      ? this.fullCorners.map((fc, i) => [
          lerp(this.customCorners![i][0], fc[0], k),
          lerp(this.customCorners![i][1], fc[1], k),
        ] as [number, number])
      : defaultPortalCorners(aspect, 1 - k);
    if (!(alpha > 0) || !solveHomography(corners, this.homography)) {
      this.copyPass.u.tA.value = texA;
      this.copyPass.render(renderer, dst, w, h);
      return;
    }
    this.mipPass.u.tA.value = texB;
    this.mipPass.render(renderer, this.mipB, w, h);

    const pu = this.portalPass.u;
    pu.tTop.value = texB;
    pu.tBase.value = texA;
    pu.tMip.value = this.mipB.texture;
    pu.uA.value = Math.min(1, alpha);
    (pu.uShade.value as THREE.Vector3).set(1, 1, 1);
    this.portalPass.render(renderer, dst, w, h);
  }

  private renderTear(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    let s = invLerp(0.02, 0.56, p);
    s = lerp(s, smoothstep(s), 0.55);
    s += (0.012 * Math.sin(s * 26) + 0.005 * Math.sin(s * 61)) * Math.sin(Math.PI * s);

    const u = this.tearUniforms;
    u.uAsp.value = aspect;
    u.uP.value = p;
    u.uT.value = p * TEAR_PHYS_DUR;
    u.uYf.value = 1.08 - 2.4 * s;
    const open = invLerp(0.37, 0.995, p);
    u.uW2.value = (aspect + 0.98) * Math.pow(open, 2.1) * (1.35 - 0.35 * open);
    u.tA.value = texA;
    u.tB.value = texB;
    u.uRes.value.set(w, h);

    renderer.setRenderTarget(this.msaaTarget);
    renderer.setViewport(0, 0, w, h);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(this.tearScene, this.dummyCam);

    this.updateMaskBlur(renderer, this.msaaTarget.texture, aspect, 0.007);

    const cu = this.tearCompositePass.u;
    cu.tB.value = texB;
    cu.tL.value = this.msaaTarget.texture;
    cu.tN.value = this.maskNear.texture;
    cu.tF.value = this.maskFar.texture;
    cu.uAsp.value = aspect;
    cu.uS.value = 1 - smoothstep(invLerp(0.88, 0.985, p));
    this.tearCompositePass.render(renderer, dst, w, h);
  }

  private rebuildFoldMesh(halfLen: number): void {
    this.foldCurHalfLen = halfLen;
    const polys = buildFoldPolygons(halfLen);
    this.foldVertRefs = [];
    const idxList: number[] = [];
    const sAttr: number[] = [];

    for (const poly of polys) {
      const base = this.foldVertRefs.length;
      const [p0, p1, p2] = poly.tri.map((id) => FOLD_KEYFRAMES[id]);
      const det = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
      poly.or = Math.sign(det);
      for (let vi = 0; vi < poly.s.length; vi++) {
        const sv = poly.s[vi];
        const cv = poly.c[vi];
        const dx = cv[0] - p0[0];
        const dy = cv[1] - p0[1];
        this.foldVertRefs.push({
          P: poly,
          x: sv[0],
          y: sv[1],
          u: (dx * (p2[1] - p0[1]) - dy * (p2[0] - p0[0])) / det,
          v: ((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / det,
        });
        sAttr.push(sv[0], sv[1]);
      }
      for (let t = 1; t < poly.s.length - 1; t++) {
        idxList.push(base, base + t, base + t + 1);
      }
    }

    this.foldGeo?.dispose();
    const geo = new THREE.BufferGeometry();
    this.foldPosAttr = new THREE.BufferAttribute(new Float32Array(this.foldVertRefs.length * 3), 3).setUsage(
      THREE.DynamicDrawUsage,
    );
    this.foldNormAttr = new THREE.BufferAttribute(new Float32Array(this.foldVertRefs.length * 3), 3).setUsage(
      THREE.DynamicDrawUsage,
    );
    geo.setAttribute('position', this.foldPosAttr);
    geo.setAttribute('normal', this.foldNormAttr);
    geo.setAttribute('aS', new THREE.BufferAttribute(new Float32Array(sAttr), 2));
    geo.setIndex(idxList);
    this.foldGeo = geo;

    if (this.foldSheetMesh && this.foldShadowMesh) {
      this.foldSheetMesh.geometry = geo;
      this.foldShadowMesh.geometry = geo;
    } else {
      this.foldSheetMesh = new THREE.Mesh(geo, this.foldSheetMat);
      this.foldShadowMesh = new THREE.Mesh(geo, this.foldShadowMat);
      this.foldSheetMesh.frustumCulled = false;
      this.foldShadowMesh.frustumCulled = false;
      this.foldSheetGroup.add(this.foldSheetMesh);
      this.foldShadowGroup.add(this.foldShadowMesh);
    }
  }

  private setFoldCreaseMatrix(idx: number, angle: number): void {
    const cr = FOLD_CREASES[FOLD_CREASE_KEYS[idx]];
    const mat = this.foldCreaseMats[idx];
    this.foldTmpAxis.set(cr.n[1], -cr.n[0], 0);
    mat.makeRotationAxis(this.foldTmpAxis, angle * cr.s);
    const ox = cr.n[0] * cr.off;
    const oy = cr.n[1] * cr.off;
    const oz = cr.zh * PAPER_THICKNESS;
    const e = mat.elements;
    e[12] = ox - (e[0] * ox + e[4] * oy + e[8] * oz);
    e[13] = oy - (e[1] * ox + e[5] * oy + e[9] * oz);
    e[14] = oz - (e[2] * ox + e[6] * oy + e[10] * oz);
  }

  private poseFold(p: number, aspect: number, h: number): void {
    if (!this.foldPosAttr || !this.foldNormAttr) return;
    const t = p * FOLD_PHYS_DUR;
    const fold1 = smootherstep(invLerp(0.1, 0.8, t)) * Math.PI;
    const curv =
      Math.sin(fold1) * 0.62 * (1 - 0.4 * invLerp(0.5, 0.8, t)) +
      0.1 * Math.sin(Math.PI * invLerp(0.02, 0.3, t));
    const gap = 0.1 * (1 - invLerp(1.46, 1.62, t));

    const overshootSmooth = (q: number): number => {
      const c = clamp01(q);
      return c < 0.72
        ? smoothstep(c / 0.72)
        : 1 - 0.05 * Math.sin(((c - 0.72) / 0.28) * Math.PI) * (1 - (c - 0.72) / 0.28);
    };

    const angles: Record<string, number> = {
      cr: overshootSmooth(invLerp(0.8, 1.16, t)),
      cl: overshootSmooth(invLerp(0.9, 1.26, t)),
      tfr: smoothstep(invLerp(1.16, 1.36, t)),
      tfl: smoothstep(invLerp(1.2, 1.4, t)),
      tbr: smoothstep(invLerp(1.16, 1.36, t)),
      tbl: smoothstep(invLerp(1.2, 1.4, t)),
      bf: overshootSmooth(invLerp(1.32, 1.64, t)),
      bb: overshootSmooth(invLerp(1.32, 1.62, t)),
    };
    for (let idx = 0; idx < FOLD_CREASE_KEYS.length; idx++) {
      this.setFoldCreaseMatrix(idx, angles[FOLD_CREASE_KEYS[idx]] * (Math.PI - gap));
    }

    const keelOpen = smoothstep(invLerp(1.64, 2.02, t));
    const wingOpen = overshootSmooth(invLerp(1.97, 2.27, t));
    const midFold = smoothstep(invLerp(2.25, 2.57, t));
    const noseSpring = invLerp(2.5, 3, t);
    const noseMorph =
      noseSpring >= 1
        ? 1
        : 1 - Math.exp(-6.2 * noseSpring) * Math.cos(noseSpring * 8.5) * (1 - noseSpring);

    const posArr = this.foldPosAttr.array as Float32Array;
    const normArr = this.foldNormAttr.array as Float32Array;

    if (t >= 1.64) {
      let mx: number, my: number, bx: number, by: number, wx: number, wy: number;
      if (midFold <= 0) {
        const ee = (Math.PI / 4) * Math.sin((keelOpen * Math.PI) / 2);
        const me = Math.acos(Math.min(1, SQRT1_2 / Math.cos(ee)));
        bx = -Math.cos(ee);
        by = Math.sin(ee);
        mx = SQRT1_2 * Math.sin(me);
        my = -SQRT1_2 * Math.cos(me);
        wx = 2 * mx;
        wy = 2 * my;
        if (wingOpen > 0) {
          const be = wingOpen * Math.PI;
          wx = SQRT1_2 * Math.sin(be);
          wy = -SQRT1_2 - SQRT1_2 * Math.cos(be);
        }
      } else {
        const ee = (Math.PI / 4) * Math.sin((midFold * Math.PI) / 2);
        const me = Math.acos(Math.min(1, SQRT1_2 / Math.cos(ee)));
        mx = SQRT1_2 * Math.sin(ee);
        my = -SQRT1_2 * Math.cos(ee);
        bx = -Math.cos(me);
        by = Math.sin(me);
        wx = 0;
        wy = 0;
      }

      let fx = 0, fy = 0, qy = 0, lx = bx * 0.5, ly = by * 0.5;
      if (noseMorph > 0) {
        const ee = noseMorph;
        const me = ((135 - 81.5 * Math.min(1.06, ee)) / 180) * Math.PI;
        const be = lerp(SQRT1_2, 0.778, ee);
        fx = lerp(mx, 0.447, ee);
        fy = lerp(my, -0.307, ee);
        mx = lerp(mx, 0.43, ee);
        my = lerp(my, -0.7, ee);
        wx = mx + be * Math.cos(me);
        wy = my + be * Math.sin(me);
        const ae = 1 - ee;
        bx = ae * ae * bx + 2 * ae * ee * -0.75 + ee * ee * -0.247;
        by = ae * ae * by + 2 * ae * ee * 0.62 + ee * ee * 0.36;
        qy = 0.397 * ee;
        lx = lerp(lx, -0.715, ee);
        ly = lerp(ly, 0.13, ee);
      } else {
        fx = mx;
        fy = my;
      }

      const pts = this.foldPlanePts;
      pts[0][0] = 0; pts[0][1] = qy; pts[0][2] = 0;
      pts[1][0] = 0; pts[1][1] = lx; pts[1][2] = ly;
      pts[2][0] = 0; pts[2][1] = lx; pts[2][2] = -ly;
      pts[3][0] = 0; pts[3][1] = bx; pts[3][2] = by;
      pts[4][0] = 0; pts[4][1] = bx; pts[4][2] = -by;
      pts[5][0] = mx; pts[5][1] = my; pts[5][2] = 0;
      pts[6][0] = -mx; pts[6][1] = my; pts[6][2] = 0;
      pts[7][0] = wx; pts[7][1] = wy; pts[7][2] = 0;
      pts[8][0] = -wx; pts[8][1] = wy; pts[8][2] = 0;
      pts[9][0] = fx; pts[9][1] = fy; pts[9][2] = 0;
      pts[10][0] = -fx; pts[10][1] = fy; pts[10][2] = 0;

      const thickScale = lerp(1, 0.42, smoothstep(invLerp(1.64, 1.9, t)));
      const flapSpread = 22 * smoothstep(clamp01(wingOpen)) * (1 - 0.55 * clamp01(noseMorph));
      let prevPoly: FoldPolygon | null = null;
      let nx = 0, ny = 0, nz = 0, offset = 0;
      let p0: [number, number, number] = pts[0];
      let p1: [number, number, number] = pts[1];
      let p2: [number, number, number] = pts[2];

      for (let i = 0; i < this.foldVertRefs.length; i++) {
        const vr = this.foldVertRefs[i];
        const poly = vr.P;
        if (poly !== prevPoly) {
          prevPoly = poly;
          p0 = pts[poly.tri[0]];
          p1 = pts[poly.tri[1]];
          p2 = pts[poly.tri[2]];
          const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
          const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
          nx = uy * vz - uz * vy;
          ny = uz * vx - ux * vz;
          nz = ux * vy - uy * vx;
          const invLen = poly.or / (Math.hypot(nx, ny, nz) + 1e-9);
          nx *= invLen;
          ny *= invLen;
          nz *= invLen;
          offset = poly.zo * PAPER_THICKNESS * thickScale;
          if (poly.flap) offset -= Math.sign(poly.zo) * flapSpread * PAPER_THICKNESS * thickScale;
        }
        posArr[i * 3] = p0[0] + (p1[0] - p0[0]) * vr.u + (p2[0] - p0[0]) * vr.v + nx * offset;
        posArr[i * 3 + 1] = p0[1] + (p1[1] - p0[1]) * vr.u + (p2[1] - p0[1]) * vr.v + ny * offset;
        posArr[i * 3 + 2] = p0[2] + (p1[2] - p0[2]) * vr.u + (p2[2] - p0[2]) * vr.v + nz * offset;
        normArr[i * 3] = nx * poly.par;
        normArr[i * 3 + 1] = ny * poly.par;
        normArr[i * 3 + 2] = nz * poly.par;
      }
    } else {
      const cosF = Math.cos(fold1);
      const sinF = Math.sin(fold1);
      const backBend = 0.16 * Math.sin(Math.PI * invLerp(0, 0.6, t));
      for (let i = 0; i < this.foldVertRefs.length; i++) {
        const vr = this.foldVertRefs[i];
        const poly = vr.P;
        let x = vr.x;
        let y: number, z: number, ny: number, nz: number;
        let nx = 0;
        const ay = Math.abs(vr.y);
        if (poly.front) {
          const theta = fold1 - curv * ay;
          if (Math.abs(curv) < 1e-4) {
            y = cosF * ay;
            z = sinF * ay;
          } else {
            y = (sinF - Math.sin(theta)) / curv;
            z = (Math.cos(theta) - cosF) / curv;
          }
          z += PAPER_THICKNESS * (1 - cosF);
          ny = -Math.sin(theta);
          nz = Math.cos(theta);
        } else {
          if (backBend < 1e-4) {
            y = -ay;
            z = 0;
          } else {
            y = -Math.sin(backBend * ay) / backBend;
            z = (1 - Math.cos(backBend * ay)) / backBend;
          }
          ny = Math.sin(backBend * ay);
          nz = Math.cos(backBend * ay);
        }

        for (let opIdx = 0; opIdx < poly.ops.length; opIdx++) {
          const m = this.foldCreaseMats[poly.ops[opIdx]].elements;
          const tx = m[0] * x + m[4] * y + m[8] * z + m[12];
          const ty = m[1] * x + m[5] * y + m[9] * z + m[13];
          const tz = m[2] * x + m[6] * y + m[10] * z + m[14];
          const tnx = m[0] * nx + m[4] * ny + m[8] * nz;
          const tny = m[1] * nx + m[5] * ny + m[9] * nz;
          const tnz = m[2] * nx + m[6] * ny + m[10] * nz;
          x = tx; y = ty; z = tz;
          nx = tnx; ny = tny; nz = tnz;
        }
        posArr[i * 3] = x;
        posArr[i * 3 + 1] = y;
        posArr[i * 3 + 2] = z;
        normArr[i * 3] = nx;
        normArr[i * 3 + 1] = ny;
        normArr[i * 3 + 2] = nz;
      }
    }
    this.foldPosAttr.needsUpdate = true;
    this.foldNormAttr.needsUpdate = true;

    const lift = smootherstep(invLerp(0, 0.55, t));
    const align = smootherstep(invLerp(0.3, 0.98, t));
    const land = invLerp(2.72, 3.2, t);

    let yPivot = lerp(0, -this.foldCurHalfLen * 0.5, smoothstep(invLerp(0.12, 0.8, t)));
    yPivot = lerp(yPivot, -0.62, smoothstep(invLerp(1.2, 1.64, t)));
    yPivot = lerp(yPivot, -0.7, smoothstep(invLerp(1.64, 2, t)));
    yPivot = lerp(yPivot, -0.38, smoothstep(invLerp(2, 2.3, t)));
    yPivot = lerp(yPivot, -0.5, smoothstep(invLerp(2.28, 2.55, t)));
    yPivot = lerp(yPivot, -0.195, smoothstep(invLerp(2.55, 2.9, t)));

    const yaw =
      (-Math.PI / 2) * smoothstep(invLerp(1.58, 2.02, t)) -
      (Math.PI / 2) * smoothstep(invLerp(2.2, 2.6, t)) -
      0.34 * smoothstep(invLerp(2.5, 3, t)) +
      0.12 * Math.sin(t * 2.1) * lift * (1 - land);
    const pitch =
      0.3 * smoothstep(invLerp(0, 0.5, t)) * (1 - invLerp(0.9, 1.5, t)) +
      0.16 * smoothstep(invLerp(1.5, 2.2, t)) +
      0.12 * Math.sin(t * 1.7 + 1) * lift * (1 - land);
    const roll =
      (-Math.PI / 2) * (1 - align) +
      0.07 * Math.sin(t * 2.6) * lift * (1 - land) +
      (1 - Math.pow(2 * clamp01(land) - 1, 2)) * 0.16;

    let sc = lerp(1, 0.74, lift);
    sc = lerp(sc, 0.94, smoothstep(invLerp(0.9, 1.6, t)));
    sc = lerp(sc, 0.8, smoothstep(invLerp(1.6, 2.3, t)));
    sc = lerp(sc, 0.78, smoothstep(invLerp(2.4, 2.8, t)));

    let px = 0.06 * Math.sin(t * 1.3) * lift;
    let py = 0.05 * Math.sin(t * 1.9 + 0.6) * lift;
    let pz = -0.1 * lift;

    if (land > 0) {
      let clipX = 0;
      let clipY = -0.185;
      let targetScale = (360 / 1080) * 2 / 1.79;
      if (this.customCorners) {
        clipX =
          (this.customCorners[0][0] +
            this.customCorners[1][0] +
            this.customCorners[2][0] +
            this.customCorners[3][0]) *
          0.25;
        clipY =
          (this.customCorners[0][1] +
            this.customCorners[1][1] +
            this.customCorners[2][1] +
            this.customCorners[3][1]) *
          0.25;
        const boxH = Math.max(0.15, Math.abs(this.customCorners[0][1] - this.customCorners[3][1]));
        targetScale = boxH / 1.79;
      }
      const yCurve = land * land * (1.15 - 0.15 * land);
      const smLand = smoothstep(land);
      px = lerp(px, clipX * aspect, smLand);
      py = lerp(py, clipY, yCurve) + 0.22 * Math.sin(Math.PI * Math.pow(land, 0.7)) * (1 - land);
      pz = lerp(pz, 0, smLand);
      sc = lerp(sc, targetScale, smoothstep(Math.pow(land, 1.15)));
    }

    this.foldWorldEuler.set(pitch, yaw, 0, 'XYZ');
    this.foldWorldQuat.setFromEuler(this.foldWorldEuler);
    this.foldWorldPos.set(px, py, pz);
    this.foldWorldScale.set(sc, sc, sc);
    this.foldWorldMat.compose(this.foldWorldPos, this.foldWorldQuat, this.foldWorldScale);

    this.foldTmpMat.makeRotationZ(roll);
    this.foldWorldMat.multiply(this.foldTmpMat);
    this.foldTmpMat.makeScale(1, lerp(aspect / this.foldCurHalfLen, 1, lift), 1);
    this.foldWorldMat.multiply(this.foldTmpMat);
    this.foldTmpMat.makeTranslation(0, -yPivot, 0);
    this.foldWorldMat.multiply(this.foldTmpMat);

    this.foldSheetGroup.matrix.copy(this.foldWorldMat);
    this.foldShadowGroup.matrix.copy(this.foldWorldMat);
    this.foldSheetGroup.matrixWorldNeedsUpdate = true;
    this.foldShadowGroup.matrixWorldNeedsUpdate = true;

    this.foldWorldPos.set(px, py, pz);
    this.foldLightCam.position.copy(this.foldWorldPos).addScaledVector(this.foldUniforms.uKey.value, 4);
    this.foldLightCam.up.set(0, 1, 0);
    this.foldLightCam.lookAt(this.foldWorldPos);
    const orthoHalf = Math.max(0.35, sc * 2.2);
    this.foldLightCam.left = -orthoHalf;
    this.foldLightCam.right = orthoHalf;
    this.foldLightCam.top = orthoHalf;
    this.foldLightCam.bottom = -orthoHalf;
    this.foldLightCam.updateProjectionMatrix();
    this.foldLightCam.updateMatrixWorld();
    this.foldUniforms.uLight.value.multiplyMatrices(
      this.foldLightCam.projectionMatrix,
      this.foldLightCam.matrixWorldInverse,
    );

    this.foldUniforms.uLit.value = smoothstep(invLerp(0, 0.3, t));
    this.foldUniforms.uCr.value.set(
      invLerp(0.5, 0.8, t),
      invLerp(1, 1.2, t),
      invLerp(1.45, 1.6, t),
      invLerp(1.8, 2.3, t),
    );
    this.foldUniforms.uPx.value = 2 / Math.max(1, h) / sc;
    this.foldUniforms.uBrim.value = smoothstep(invLerp(2.55, 3.16, t));

    const shScale = lift * (1 - 0.6 * land);
    (this.foldCompositePass.u.uOff.value as THREE.Vector2).set((0.012 * shScale) / aspect, 0.02 * shScale);
    (this.foldCompositePass.u.uOff2.value as THREE.Vector2).set((0.03 * shScale) / aspect, 0.055 * shScale);
    this.foldCompositePass.u.uS.value =
      invLerp(0.02, 0.35, t) *
      (1 - 0.7 * smoothstep(invLerp(1.6, 3, t))) *
      (1 - smoothstep(invLerp(3.15, 3.36, t)));
    this.foldCompositePass.u.uFade.value = 1 - smoothstep(invLerp(3.2, 3.34, t));
  }

  private renderFold(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const halfLen = Math.min(1.9, Math.max(1.18, aspect));
    if (Math.abs(halfLen - this.foldCurHalfLen) > 1e-4) {
      this.rebuildFoldMesh(halfLen);
    }
    this.foldCam.aspect = aspect;
    this.foldCam.updateProjectionMatrix();

    this.mipPass.u.tA.value = texA;
    this.mipPass.render(renderer, this.mipA, w, h);

    this.foldUniforms.tMip.value = this.mipA.texture;
    this.foldUniforms.tA.value = texA;
    this.foldUniforms.uL.value = this.foldCurHalfLen * 2;
    this.poseFold(p, aspect, h);

    renderer.setRenderTarget(this.foldShadowTarget);
    renderer.setViewport(0, 0, 1024, 1024);
    renderer.setClearColor(0xffffff, 1);
    renderer.clear(true, true, false);
    renderer.render(this.foldShadowScene, this.foldCam);

    renderer.setRenderTarget(this.msaaTarget);
    renderer.setViewport(0, 0, w, h);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.render(this.foldScene, this.foldCam);

    this.updateMaskBlur(renderer, this.msaaTarget.texture, aspect, 0.006);

    const cu = this.foldCompositePass.u;
    cu.tB.value = texB;
    cu.tL.value = this.msaaTarget.texture;
    cu.tN.value = this.maskNear.texture;
    cu.tF.value = this.maskFar.texture;
    this.foldCompositePass.render(renderer, dst, w, h);
  }

  private renderFlaps(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const cols = Math.max(4, Math.round((aspect * FLAP_ROWS) / (16 / 9)));
    this.flapsUniforms.uGrid.value.set(cols, FLAP_ROWS);
    this.flapsFlapGeo.instanceCount = cols * FLAP_ROWS;
    this.flapsUniforms.uT.value = p * FLAPS_PHYS_DUR;
    this.flapsUniforms.uAsp.value = aspect;
    this.flapsUniforms.tA.value = texA;
    this.flapsUniforms.tB.value = texB;
    this.flapsUniforms.uRes.value.set(w, h);

    renderer.setRenderTarget(this.msaaTarget);
    renderer.setViewport(0, 0, w, h);
    renderer.setClearColor(0x000000, 1);
    renderer.clear(true, true, false);
    renderer.render(this.flapsScene, this.dummyCam);

    this.copyPass.u.tA.value = this.msaaTarget.texture;
    this.copyPass.render(renderer, dst, w, h);
  }

  private renderLine(
    renderer: THREE.WebGLRenderer,
    texA: THREE.Texture,
    texB: THREE.Texture,
    p: number,
    aspect: number,
    w: number,
    h: number,
    dst: THREE.WebGLRenderTarget | null,
  ): void {
    const buildPyramid = (
      srcTex: THREE.Texture,
      pyr: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget],
    ) => {
      let curTex = srcTex;
      for (let idx = 0; idx < pyr.length; idx++) {
        const stage = pyr[idx];
        this.lineDownsamplePass.u.tA.value = curTex;
        this.lineDownsamplePass.u.uN.value = stage.height;
        this.lineDownsamplePass.u.uLin.value = idx === 0 ? 1 : 0;
        this.lineDownsamplePass.render(renderer, stage, stage.width, stage.height);
        curTex = stage.texture;
      }
    };

    if (p < 0.64) buildPyramid(texA, this.linePyrA);
    if (p > 0.4) buildPyramid(texB, this.linePyrB);

    const cu = this.lineCompositePass.u;
    cu.tA.value = texA;
    cu.tB.value = texB;
    cu.p.value = p;
    cu.uAsp.value = aspect;
    this.lineCompositePass.render(renderer, dst, w, h);
  }
}
