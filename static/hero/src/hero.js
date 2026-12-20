/**
 * The animation at the top of the Ripple page: a drop hits a lake and the ripple
 * reaches the flagged tickets, each on the ring for how far its code has got.
 * Everything is a function of p, which runs from 0 to 1 over DURATION.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import Lenis from 'lenis';
import { cameraAt, layoutPins } from './path.js';
import splashSound from './splash.mp3';

(() => {
const canvas = document.getElementById('gl');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
catch (e) { document.getElementById('nogl').hidden = false; return; }
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(48, 1, 0.05, 600);
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const stage = document.getElementById('stage');
const width = () => stage.clientWidth || 1, height = () => stage.clientHeight || 1;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const sstep = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
const HIT = 0.32, FULL = 0.84, REACH = 29;
const RINGS = [
  { name: 'ticket', r: 6,    c: 0x579dff },
  { name: 'pull request', r: 10.5, c: 0xf5cd47 },
  { name: 'merged', r: 15,   c: 0xfea362 },
  { name: 'deployed', r: 19.5, c: 0xf87168 },
  { name: 'production', r: 24, c: 0xe2483d }
];

/* sky + mountains as a function of view direction, shared by the dome, the water reflection and the drop */
const SKY = `
uniform sampler2D uSky; uniform float uHasSky;
float n1(float x){return sin(x)*.5+sin(x*2.13+1.7)*.28+sin(x*4.71+.6)*.14+sin(x*9.3+2.2)*.07;}
vec3 sky(vec3 d){
  float h = max(d.y, 0.0);
  float az = atan(d.x, -d.z);
  vec3 c;
  if(uHasSky > .5){
    vec2 uv = vec2(az/6.28318 + .585, .5 + asin(clamp(max(d.y,.006),0.0,1.0))/3.14159);
    vec3 ph = pow(texture2D(uSky, uv).rgb, vec3(1.55));
    vec3 grade = mix(vec3(.88,.55,.66), vec3(.36,.30,.62), smoothstep(.02,.26,h));
    c = ph * grade * mix(1.0, .14, smoothstep(.10,.62,h));
    c += vec3(.55,.20,.20) * exp(-h*9.0) * .34;
  } else {
    c = mix(vec3(.93,.49,.42), vec3(.30,.22,.50), smoothstep(0.0,.20,h));
    c = mix(c, vec3(.035,.055,.15), smoothstep(.14,.60,h));
  }
  vec3 md = normalize(vec3(.40,.25,-1.0));
  float m = max(dot(d, md), 0.0);
  c += vec3(1.0,.93,.82) * (pow(m, 1400.0)*1.35 + pow(m, 60.0)*.14 + pow(m, 6.0)*.06);
  vec3 g = floor(d*260.0);
  float s = fract(sin(dot(g, vec3(12.9898,78.233,37.719)))*43758.5453);
  c += step(.9975, s) * smoothstep(.22,.5,h) * .9;
  float far = .105 + .060*n1(az*3.1+4.0);
  float near = .050 + .040*n1(az*4.3+1.3);
  float side = mix(1.0, smoothstep(.22,.75,abs(az)), uHasSky);
  c = mix(c, vec3(.155,.115,.275), smoothstep(far+.004, far-.004, d.y) * side * mix(1.0,.72,uHasSky));
  c = mix(c, vec3(.055,.050,.135), smoothstep(near+.004, near-.004, d.y) * side);
  return c;
}`;

const SKYU = { uSky: { value: null }, uHasSky: { value: 0 } };
{
  new THREE.TextureLoader().load('sky.png', tex => {
    tex.wrapS = THREE.RepeatWrapping; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
    SKYU.uSky.value = tex; SKYU.uHasSky.value = 1;
  });
}

const dome = new THREE.Mesh(new THREE.SphereGeometry(400, 48, 32), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false,
  vertexShader: `varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: SKY + `varying vec3 vD; void main(){ gl_FragColor = vec4(sky(normalize(vD)),1.0); }`
}));
scene.add(dome);


const drops = Array.from({ length: 8 }, () => new THREE.Vector3(0, 0, -99));
const U = {
  uTime: { value: 0 }, uFront: { value: 0 }, uAmp: { value: 0 },
  uFront2: { value: 0 }, uAmp2: { value: 0 }, uCrater: { value: 0 },
  uFoam: { value: 0 }, uFoamR: { value: 1 }, uDrop: { value: new THREE.Vector4(0, 6, 0, 0) },
  uDrops: { value: drops },
  uRingR: { value: RINGS.map(r => r.r) },
  uRingC: { value: RINGS.map(r => new THREE.Color(r.c)) },
  uRingOn: { value: [0, 0, 0, 0, 0] }
};
const WAVE = `
uniform float uTime,uFront,uAmp,uFront2,uAmp2,uCrater; uniform vec3 uDrops[8];
float train(float back, float r, float k){
  float env = smoothstep(0.0,.9,back)*exp(-back*.13)/(1.0+r*.085);
  float cap = smoothstep(-1.2,.1,back)*exp(-abs(back)*.9)*sin(back*7.5);
  return sin(back*k)*env + cap*.22/(1.0+r*.16);
}
float height(vec2 p){
  float h = .030*sin(p.x*.55+uTime*.7) + .020*sin(p.y*.9-uTime*.55) + .011*sin((p.x+p.y)*1.7+uTime*1.2);
  float r = length(p);
  h += uAmp * train(uFront - r, r, 2.35);
  h += uAmp2 * train(uFront2 - r, r, 3.5);
  float rim = r - 1.55;
  h += uCrater * (-exp(-r*r*1.35) + .48*exp(-rim*rim*3.2));
  for(int i=0;i<8;i++){
    float t = uTime - uDrops[i].z;
    if(t>0.0 && t<7.0){
      float d = length(p-uDrops[i].xy);
      h += .17 * train(t*4.2 - d, d, 3.2) * exp(-t*.48);
    }
  }
  return h;
}`;
const waterGeo = new THREE.PlaneGeometry(130, 130, 320, 320);
waterGeo.rotateX(-Math.PI / 2);
{ const a = waterGeo.attributes.position, warp = v => Math.sign(v) * Math.pow(Math.abs(v) / 65, 1.55) * 65;
  for (let i = 0; i < a.count; i++) { a.setX(i, warp(a.getX(i))); a.setZ(i, warp(a.getZ(i))); } }
const water = new THREE.Mesh(waterGeo, new THREE.ShaderMaterial({
  uniforms: U,
  vertexShader: WAVE + `varying vec3 vW; void main(){ vec3 p = position; p.y += height(p.xz); vW = p; gl_Position = projectionMatrix*viewMatrix*vec4(p,1.0); }`,
  fragmentShader: SKY + WAVE + `
  uniform float uRingR[5]; uniform vec3 uRingC[5]; uniform float uRingOn[5];
  uniform float uFoam,uFoamR; uniform vec4 uDrop; varying vec3 vW;
  vec2 detail(vec2 p){
    vec2 g = vec2(0.0), d = vec2(.8,.6); float a = .062, f = 1.25;
    for(int i=0;i<8;i++){
      float ph = dot(d,p)*f + uTime*sqrt(f)*1.6 + float(i)*1.7;
      g += d*cos(ph + 1.3*sin(dot(d.yx,p)*f*.37))*a;
      f *= 1.43; a *= .80; d = mat2(.36,.93,-.93,.36)*d;
    }
    return g;
  }
  void main(){
    vec2 p = vW.xz; float e = .035;
    float h0 = height(p);
    float dist = length(cameraPosition - vW);
    vec2 slope = vec2(height(p+vec2(e,0.))-h0, height(p+vec2(0.,e))-h0)/e;
    slope += detail(p) / (1.0 + dist*.045);
    vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 v = normalize(cameraPosition - vW);
    vec3 rd = reflect(-v, n); rd.y = abs(rd.y);
    float f = .035 + .965*pow(1.0 - max(dot(n,v),0.0), 5.0);
    vec3 deep = mix(vec3(.006,.022,.058), vec3(.02,.10,.19), clamp(h0*1.8+.25,0.0,1.0));
    vec3 col = mix(deep, sky(rd), clamp(f+.20,0.0,1.0));
    vec3 md = normalize(vec3(.40,.25,-1.0));
    float m = max(dot(rd, md), 0.0);
    col += vec3(1.0,.90,.74) * (pow(m, 520.0)*9.0 + pow(m, 70.0)*.34);
    col += vec3(.22,.50,.95) * clamp(h0,0.0,.7) * .55;
    if(uDrop.w > 0.001){
      vec3 oc = uDrop.xyz - vW; float tca = dot(oc, rd);
      float d2 = max(dot(oc,oc) - tca*tca, 0.0);
      col += vec3(.45,.70,1.0) * step(0.0,tca) * exp(-d2/(uDrop.w*uDrop.w)*.55) * .7;
      float near2 = dot(p,p);
      col += vec3(.20,.42,.90) * exp(-near2*.22) * .20 / (1.0 + uDrop.y*.35);
    }
    float r = length(p);
    float fr = r - uFoamR;
    float lace = .5 + .5*sin(atan(p.y,p.x)*21.0 + r*5.0 + 2.4*sin(atan(p.y,p.x)*7.0));
    col = mix(col, vec3(.80,.89,1.0), clamp(uFoam * exp(-fr*fr*1.8) * (.25+.75*lace), 0.0, .85));
    for(int i=0;i<5;i++){
      float d = abs(r - uRingR[i]);
      col += uRingC[i] * uRingOn[i] * (exp(-d*d*26.0)*1.05 + exp(-d*1.6)*.11);
    }
    float fog = smoothstep(28.0, 66.0, length(vW.xz - cameraPosition.xz*.35));
    col = mix(col, sky(normalize(vec3(-v.x, .012, -v.z))), fog);
    gl_FragColor = vec4(col,1.0);
  }`
}));
scene.add(water);

const glassMat = new THREE.ShaderMaterial({
  transparent: true,
  vertexShader: `varying vec3 vN; varying vec3 vW;
    void main(){
      mat4 m = modelMatrix;
      #ifdef USE_INSTANCING
      m = modelMatrix * instanceMatrix;
      #endif
      vec4 w = m*vec4(position,1.0); vW = w.xyz; vN = normalize(mat3(m)*normal);
      gl_Position = projectionMatrix*viewMatrix*w; }`,
  fragmentShader: SKY + `varying vec3 vN; varying vec3 vW;
    void main(){
      vec3 n = normalize(vN), v = normalize(cameraPosition - vW);
      float f = pow(1.0 - max(dot(n,v),0.0), 2.2);
      vec3 refr = refract(-v, n, .75); refr.y = abs(refr.y)*.8+.04;
      vec3 refl = reflect(-v, n); refl.y = abs(refl.y);
      vec3 c = mix(sky(normalize(refr))*.85 + vec3(.06,.12,.24), sky(refl)+vec3(.35,.55,.95), f);
      vec3 l = normalize(vec3(-.5,.8,.6));
      c += pow(max(dot(reflect(-l,n),v),0.0), 70.0)*1.8;
      gl_FragColor = vec4(c, .72 + .28*f); }`
});

/* the drop */
const dropGeo = new THREE.SphereGeometry(1, 64, 64);
{ const a = dropGeo.attributes.position;
  for (let i = 0; i < a.count; i++) {
    const y = a.getY(i);
    if (y > 0) { const k = Math.pow(1 - y, .55) * (1 - .25 * y); a.setX(i, a.getX(i) * k / Math.max(Math.sqrt(1 - y * y), 1e-3)); a.setZ(i, a.getZ(i) * k / Math.max(Math.sqrt(1 - y * y), 1e-3)); a.setY(i, y * 1.75); }
  }
  dropGeo.computeVertexNormals(); }
const drop = new THREE.Mesh(dropGeo, glassMat);
scene.add(drop);
const halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uA: { value: 1 } },
  vertexShader: `varying vec2 vU; void main(){ vU=uv; vec4 c = modelViewMatrix*vec4(0.,0.,0.,1.); c.xy += position.xy*4.6; gl_Position = projectionMatrix*c; }`,
  fragmentShader: `uniform float uA; varying vec2 vU; void main(){ float d = length(vU-.5)*2.; gl_FragColor = vec4(vec3(.35,.6,1.)*pow(max(1.-d,0.),2.6)*.65*uA, 1.); }`
}));
scene.add(halo);


/* splash: everything below is a pure function of t (seconds since impact), so it scrubs both ways */
const UP = new THREE.Vector3(0, 1, 0);
const uT = { value: -1 };
const sheetFrag = SKY + `uniform float uT; uniform float uFade; varying vec3 vN; varying vec3 vW; varying float vV;
  void main(){
    vec3 v = normalize(cameraPosition - vW);
    vec3 n = normalize(vN); if(dot(n,v) < 0.0) n = -n;
    float f = pow(1.0 - max(dot(n,v),0.0), 1.8);
    vec3 refl = reflect(-v, n); refl.y = abs(refl.y);
    vec3 c = sky(refl)*.9 + vec3(.22,.42,.85) + vec3(.55,.72,1.0)*f;
    vec3 l = normalize(vec3(-.5,.8,.6));
    c += pow(max(dot(reflect(-l,n),v),0.0), 50.0)*2.0;
    float a = (.14 + .66*f + .55*smoothstep(.84,1.0,vV)) * uFade;
    gl_FragColor = vec4(c, clamp(a,0.0,.95));
  }`;
function sheet(geo, fade, body) {
  const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uT, uFade: fade },
    vertexShader: `uniform float uT; varying vec3 vN; varying vec3 vW; varying float vV;
      void main(){
        float v = position.y; float a = atan(position.z, position.x); vec3 p; vec3 n;
        ${body}
        vW = p; vN = n; vV = v;
        gl_Position = projectionMatrix*viewMatrix*vec4(p,1.0);
      }`,
    fragmentShader: sheetFrag
  }));
  mesh.frustumCulled = false; scene.add(mesh); return mesh;
}
function tube() { const g = new THREE.CylinderGeometry(1, 1, 1, 180, 56, true); g.translate(0, .5, 0); return g; }
const crownFade = { value: 0 }, jetFade = { value: 0 };
const crown = sheet(tube(), crownFade, `
  float life = clamp(uT/1.35, 0.0, 1.0);
  float H = 2.3*sin(pow(life,.6)*3.14159);
  float scallop = 1.0 + (.48*sin(a*13.0+.7) + .24*sin(a*29.0))*pow(v,4.0);
  float R = .55 + 1.65*sqrt(max(uT,0.0)) + pow(v,1.7)*(.35 + .95*life);
  p = vec3(cos(a)*R, v*H*scallop, sin(a)*R);
  n = normalize(vec3(cos(a), -.35-.6*v, sin(a)));`);
const jet = sheet(tube(), jetFade, `
  float j = clamp((uT-.75)/1.5, 0.0, 1.0);
  float H = 2.75*sin(j*3.14159);
  float b = v - .93;
  float r = (.62*exp(-v*6.5) + .12 + .17*exp(-b*b*190.0)) * sqrt(max(1.0 - smoothstep(.95,1.0,v), 0.0));
  r *= 1.0 + .07*sin(v*26.0 - uT*9.0);
  p = vec3(cos(a)*r, v*H, sin(a)*r);
  n = normalize(vec3(cos(a), .25, sin(a)));`);

const N = 340;
const splash = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 10), glassMat, N);
splash.frustumCulled = false;
const seeds = Array.from({ length: N }, (_, i) => {
  const rnd = k => { const s = Math.sin((i + 1) * k) * 43758.5453; return s - Math.floor(s); };
  const rim = i < 260;
  return { a: rnd(12.9) * Math.PI * 2, out: rim ? 1.5 + rnd(78.2) * 2.9 : rnd(78.2) * .9,
    up: rim ? 2.2 + rnd(37.7) * 4.2 : 4.5 + rnd(37.7) * 4.5, s: .022 + rnd(93.1) * rnd(17.3) * (rim ? .15 : .09),
    d: rim ? .06 + rnd(51.3) * .5 : rnd(51.3) * .14, r0: rim ? .9 : .15 };
});
scene.add(splash);
const pinch = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), glassMat);
scene.add(pinch);
const LAND = 2.51;
const dummy = new THREE.Object3D(), vel = new THREE.Vector3();
function updateSplash(t) {
  uT.value = t;
  crown.visible = t > 0 && t < 1.35;
  crownFade.value = sstep(0, .08, t) * (1 - sstep(.95, 1.35, t));
  jet.visible = t > .75 && t < 2.25;
  jetFade.value = sstep(.75, .9, t) * (1 - sstep(2.0, 2.25, t));
  const x = t - 1.5, py = 2.75 + 2.2 * x - 4.9 * x * x;
  pinch.visible = x > 0 && t < LAND;
  if (pinch.visible) {
    const st = 1 + Math.abs(2.2 - 9.8 * x) * .06;
    pinch.position.set(0, py, 0);
    pinch.scale.set(.21 / Math.sqrt(st), .21 * st, .21 / Math.sqrt(st));
  }
  splash.visible = t > 0 && t < 3.2;
  for (let i = 0; i < N && splash.visible; i++) {
    const s = seeds[i], tt = t - s.d, y = s.up * tt - 4.9 * tt * tt + (s.r0 > .5 ? .7 : 0);
    if (tt <= 0 || y < 0) { dummy.scale.setScalar(0); }
    else {
      const r = s.r0 + .9 * Math.sqrt(s.d) + s.out * tt;
      dummy.position.set(Math.cos(s.a) * r, y, Math.sin(s.a) * r);
      vel.set(Math.cos(s.a) * s.out, s.up - 9.8 * tt, Math.sin(s.a) * s.out);
      const sp = vel.length();
      dummy.quaternion.setFromUnitVectors(UP, vel.normalize());
      dummy.scale.set(s.s, s.s * (1 + sp * .3), s.s);
    }
    dummy.updateMatrix(); splash.setMatrixAt(i, dummy.matrix);
  }
  splash.instanceMatrix.needsUpdate = true;
}

/* fine spray that hangs in the air */
const mistN = 700, mistDir = new Float32Array(mistN * 3);
for (let i = 0; i < mistN; i++) {
  const a = Math.random() * 6.283, o = .6 + Math.random() * 3.6;
  mistDir.set([Math.cos(a) * o, 1 + Math.random() * 4.6, Math.sin(a) * o], i * 3);
}
const mistGeo = new THREE.BufferGeometry();
mistGeo.setAttribute('position', new THREE.BufferAttribute(mistDir, 3));
const mist = new THREE.Points(mistGeo, new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uT },
  vertexShader: `uniform float uT; varying float vA;
    void main(){ float t = max(uT,0.0);
      vec3 p = position*(1.0-exp(-t*1.5))/1.5; p.y = max(p.y - .9*t*t, .02);
      vec4 mv = modelViewMatrix*vec4(p,1.0);
      vA = smoothstep(0.0,.15,uT)*(1.0-smoothstep(1.2,3.0,uT));
      gl_PointSize = (30.0 + 50.0*fract(position.x*7.3))/max(-mv.z,1.0);
      gl_Position = projectionMatrix*mv; }`,
  fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord-.5)*2.; gl_FragColor = vec4(vec3(.70,.84,1.)*pow(max(1.-d,0.),2.2)*vA*.5, 1.); }`
}));
mist.frustumCulled = false;
scene.add(mist);

/* small satellite drops trailing the big one */
const tails = [0, 1, 2, 3].map(() => { const m = new THREE.Mesh(dropGeo, glassMat); scene.add(m); return m; });

/* fireflies */
const flyN = 420, flyPos = new Float32Array(flyN * 3), flyPh = new Float32Array(flyN);
for (let i = 0; i < flyN; i++) { flyPos.set([(Math.random() - .5) * 80, .3 + Math.random() * 12, (Math.random() - .5) * 80], i * 3); flyPh[i] = Math.random() * 6.28; }
const flyGeo = new THREE.BufferGeometry();
flyGeo.setAttribute('position', new THREE.BufferAttribute(flyPos, 3));
flyGeo.setAttribute('ph', new THREE.BufferAttribute(flyPh, 1));
scene.add(new THREE.Points(flyGeo, new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: U.uTime },
  vertexShader: `uniform float uTime; attribute float ph; varying float vA;
    void main(){ vec3 p = position; p.y += sin(uTime*.5+ph)*.6; p.x += cos(uTime*.3+ph)*.5;
      vec4 mv = modelViewMatrix*vec4(p,1.0); vA = .35+.65*sin(uTime*1.7+ph*3.);
      gl_PointSize = 90.0/max(-mv.z,1.0); gl_Position = projectionMatrix*mv; }`,
  fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord-.5)*2.; gl_FragColor = vec4(vec3(.62,.80,1.)*pow(max(1.-d,0.),2.)*max(vA,0.)*.7, 1.); }`
})));

/* tickets surface as beams of light when the wave reaches their ring */
let TICKETS = [];
const labels = document.getElementById('labels');
const SVG = 'http://www.w3.org/2000/svg';
const wires = document.createElementNS(SVG, 'svg');
wires.id = 'wires';
labels.appendChild(wires);
const beamGeo = new THREE.CylinderGeometry(.16, .34, 1, 24, 1, true);
beamGeo.translate(0, .5, 0);
function setTickets(pins) {
  TICKETS.forEach(t => { scene.remove(t.mesh); t.mesh.material.dispose(); t.el.remove(); t.line.remove(); });
  const slots = layoutPins(pins.length);
  TICKETS = pins.map((pin, i) => {
    const n = Math.min(Math.max(Math.round(Number(pin.ring)) || 0, 0), RINGS.length - 1), ring = RINGS[n];
    const t = { ring: n, r: ring.r, ang: slots[i].angle * Math.PI / 180, slot: slots[i] };
    t.pos = new THREE.Vector3(Math.cos(t.ang) * t.r, 0, Math.sin(t.ang) * t.r);
    t.u = { uC: { value: new THREE.Color(ring.c) }, uA: { value: 0 }, uTime: U.uTime };
    t.mesh = new THREE.Mesh(beamGeo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: t.u,
      vertexShader: `varying vec2 vU; void main(){ vU=uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uC; uniform float uA,uTime; varying vec2 vU;
        void main(){ float a = pow(1.-vU.y,1.7)*(.75+.25*sin(vU.y*18.-uTime*4.)); gl_FragColor = vec4(uC*a*uA*1.5, 1.); }`
    }));
    t.mesh.position.copy(t.pos);
    scene.add(t.mesh);
    t.el = document.createElement('div');
    t.el.className = 'tag ring' + n;
    const small = document.createElement('small'), strong = document.createElement('strong');
    small.textContent = String(pin.key) + ' · ' + ring.name;
    strong.textContent = String(pin.action);
    t.el.append(small, strong);
    labels.appendChild(t.el);
    t.line = document.createElementNS(SVG, 'path');
    t.line.setAttribute('stroke', '#' + t.u.uC.value.getHexString());
    wires.appendChild(t.line);
    return t;
  });
}
RINGS.forEach((r, i) => {
  r.el = document.createElement('div');
  r.el.className = 'ringlabel ring' + i; r.el.textContent = r.name;
  labels.appendChild(r.el);
});

function placeCamera(p) {
  const { position, target } = cameraAt(p);
  cp.fromArray(position); ct.fromArray(target);
  const widen = camera.aspect < 1 ? 1 + (1 - camera.aspect) * .9 : 1;
  cp.sub(ct).multiplyScalar(widen).add(ct);
  camera.position.copy(cp); camera.lookAt(ct);
}
const cp = new THREE.Vector3(), ct = new THREE.Vector3();

let composer = null;
{
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(width(), height()), .38, .42, .82));
}
function resize() {
  renderer.setSize(width(), height(), false);
  if (composer) composer.setSize(width(), height());
  camera.aspect = width() / height(); camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

const copies = [
  ['c0', -1, .001, .24, .30], ['c1', .33, .36, .41, .46], ['c2', .58, .66, 2, 3]
].map(([id, a, b, c, d]) => ({ el: document.getElementById(id), a, b, c, d }));
const bar = document.getElementById('bar'), flash = document.getElementById('flash');
const proj = new THREE.Vector3();
function screenOf(v) {
  proj.copy(v).project(camera);
  return proj.z < 1 ? [(proj.x * .5 + .5) * width(), (-proj.y * .5 + .5) * height()] : null;
}

/* Scrolling moves through the animation, smoothed by Lenis. It plays itself by
   scrolling, until someone takes over with the wheel or a finger. */
const DURATION = 13;
const scroller = document.getElementById('scroller');
const lenis = new Lenis({ wrapper: scroller, content: document.getElementById('track'), lerp: .075,
  // At either end the wheel is left alone, so it scrolls the Ripple page instead.
  virtualScroll: e => !(e.deltaY > 0 && lenis.scroll >= lenis.limit - 1) && !(e.deltaY < 0 && lenis.scroll <= 1) });
function play() {
  lenis.resize();
  lenis.scrollTo(lenis.limit, { duration: DURATION, easing: t => t });
}
let p = 0, held = null;
function replay() { held = null; lastSince = null; lenis.scrollTo(0, { immediate: true, force: true }); play(); }
if (!reduce.matches) setTimeout(() => { if (lenis.scroll < 2) play(); }, 900);
document.getElementById('again').onclick = replay;

const ray = new THREE.Raycaster(), ground = new THREE.Plane(UP, 0), hit = new THREE.Vector3();
let next = 0;
scroller.addEventListener('pointerdown', e => {
  const box = canvas.getBoundingClientRect();
  ray.setFromCamera({ x: (e.clientX - box.left) / box.width * 2 - 1, y: -(e.clientY - box.top) / box.height * 2 + 1 }, camera);
  if (ray.ray.intersectPlane(ground, hit) && hit.length() < 60) { drops[next].set(hit.x, hit.z, U.uTime.value); next = (next + 1) % 8; }
});

scene.traverse(o => {
  const m = o.material;
  if (m && m.fragmentShader && m.fragmentShader.includes('uSky')) Object.assign(m.uniforms, SKYU);
});

/* splash sound, off until asked for */
const soundBtn = document.getElementById('sound');
let actx = null, clip = null, soundOn = false;
soundBtn.onclick = async () => {
  soundOn = !soundOn;
  soundBtn.textContent = soundOn ? 'Sound on' : 'Sound off';
  soundBtn.setAttribute('aria-pressed', String(soundOn));
  if (!soundOn) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    await actx.resume();
    if (!clip) clip = await actx.decodeAudioData(Uint8Array.from(atob(splashSound), c => c.charCodeAt(0)).buffer);
  } catch (e) {
    soundOn = false; soundBtn.textContent = 'Sound unavailable';
  }
};
function playSplash(volume, rate, at, len) {
  if (!soundOn || !clip) return;
  const src = actx.createBufferSource(), gain = actx.createGain(), now = actx.currentTime;
  src.buffer = clip; src.playbackRate.value = rate;
  gain.gain.setValueAtTime(volume, now);
  gain.gain.setValueAtTime(volume, now + len * .75);
  gain.gain.linearRampToValueAtTime(0, now + len);
  src.connect(gain); gain.connect(actx.destination);
  src.start(now, at, len * rate);
}
let lastSince = null;

const t0 = performance.now();
function frame(now) {
  U.uTime.value = (now - t0) / 1000;
  lenis.raf(now);
  p = held ?? (reduce.matches ? 1 : lenis.limit > 0 ? clamp(lenis.scroll / lenis.limit) : 0);

  const T = U.uTime.value;
  const fall = clamp((p - .15) / (HIT - .15));
  const y = 6.6 * (1 - fall * fall * fall) + Math.sin(T * 1.4) * .12 * (1 - fall);
  const wob = Math.sin(T * 4.6) * .085 * (1 - fall) + Math.sin(T * 17) * .035 * fall;
  const stretch = (1 + fall * fall * .9) * (1 - wob);
  drop.visible = halo.visible = p < HIT;
  drop.position.set(0, y + .3, 0);
  drop.scale.set(.52 / Math.sqrt(stretch), .52 * stretch, .52 / Math.sqrt(stretch));
  drop.rotation.y = T * .4;
  halo.position.copy(drop.position);
  U.uDrop.value.set(0, y + .3, 0, drop.visible ? .75 : 0);
  tails.forEach((m, i) => {
    const size = .13 / (1 + i * .55) * sstep(.12 + i * .08, .4 + i * .08, fall);
    m.visible = drop.visible && size > .005;
    m.position.set(Math.sin(i * 2.1 + T) * .12, y + .3 + (1.15 + i * .85) * (.35 + fall), Math.cos(i * 1.7 + T) * .12);
    m.scale.set(size, size * (1.2 + fall), size);
  });

  const x = p - HIT;
  const since = x < 0 ? x * 9 : x < .15 ? x * (2.6 / .15) : 2.6 + (x - .15) * 20;
  if (lastSince !== null) {
    if (lastSince <= 0 && since > 0) playSplash(.9, 1, .12, .75);
    if (lastSince <= LAND && since > LAND) playSplash(.45, 1, 1.32, .5);
  }
  lastSince = since;
  updateSplash(since);
  U.uCrater.value = .95 * Math.sin(clamp(since / .9) * Math.PI);
  U.uFoam.value = since > 0 ? .85 * Math.exp(-since * .6) * sstep(0, .15, since) : 0;
  U.uFoamR.value = .7 + 1.5 * Math.sqrt(Math.max(since, 0));
  U.uFront2.value = Math.min(REACH, Math.max(0, since - LAND) * 1.25);
  U.uAmp2.value = since > LAND ? .26 * Math.exp(-(since - LAND) * .16) : 0;
  flash.style.opacity = since > 0 ? Math.exp(-since * 3.2) * .75 : 0;
  const k = clamp((p - HIT) / (FULL - HIT));
  U.uFront.value = REACH * (1 - Math.pow(1 - k, 1.7));
  U.uAmp.value = p < HIT ? 0 : .42 * (1 - .55 * k);
  RINGS.forEach((r, i) => {
    const on = sstep(r.r - 1, r.r + 2.5, U.uFront.value);
    U.uRingOn.value[i] = on;
  });

  placeCamera(p);
  if (since > 0 && !reduce.matches) {
    const shake = Math.exp(-since * 4.5) * .14;
    camera.position.x += Math.sin(since * 38) * shake;
    camera.position.y += Math.cos(since * 31) * shake;
  }
  camera.updateMatrixWorld();
  RINGS.forEach((r, i) => {
    const s = screenOf(proj.set(0, 0, r.r).clone());
    const o = U.uRingOn.value[i] * sstep(.40, .46, p);
    r.el.style.opacity = s ? o : 0;
    if (s) r.el.style.transform = 'translate(' + s[0] + 'px,' + (s[1] + 6) + 'px) translateX(-50%)';
  });
  TICKETS.forEach(t => {
    const on = sstep(t.r, t.r + 3, U.uFront.value);
    const pop = on < 1 ? on * (1 + Math.sin(on * Math.PI) * .45) : 1;
    t.u.uA.value = on;
    t.mesh.visible = on > .001;
    t.mesh.scale.set(1, Math.max(.001, pop * (3.6 + t.ring * .7)), 1);
    const s = screenOf(t.pos.clone().setY(pop * (3.6 + t.ring * .7)));
    const o = on * sstep(.40, .46, p);
    t.el.style.opacity = s ? o : 0;
    const { right, top } = t.slot, W = width();
    const x = right ? W * .985 : W * .015, y = height() * top;
    t.el.style.transformOrigin = right ? '100% 50%' : '0 50%';
    t.el.style.transform = 'translate(' + x + 'px,' + y + 'px) ' + (right ? 'translateX(-100%) ' : '') + 'scale(' + (.85 + .15 * on) + ')';
    const foot = screenOf(t.pos.clone().setY(.6));
    t.line.setAttribute('opacity', foot ? o * .75 : 0);
    if (foot) {
      const ex = x + (right ? -1 : 1) * t.el.offsetWidth, ey = y + t.el.offsetHeight / 2;
      t.line.setAttribute('d', 'M' + ex + ' ' + ey + ' H' + (ex + (right ? -18 : 18)) + ' L' + foot[0] + ' ' + foot[1]);
    }
  });

  copies.forEach(c => {
    const o = sstep(c.a, c.b, p) * (1 - sstep(c.c, c.d, p));
    c.el.style.opacity = o;
    c.el.style.visibility = o < .01 ? 'hidden' : 'visible';
    c.el.style.transform = 'translateY(' + (1 - o) * 26 + 'px)';
  });
  bar.style.transform = 'scaleX(' + p + ')';

  if (composer) composer.render(); else renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__hero = { seek(v) { held = v; }, tickets: setTickets };

const outcome = document.getElementById('outcome');
function show(data) {
  const pins = Array.isArray(data?.pins) ? data.pins : [];
  setTickets(pins);
  const more = Number(data?.more) || 0;
  outcome.textContent = !pins.length
    ? 'No tickets are flagged right now. Change a decision and watch how far it reaches.'
    : more
      ? 'The further out a ticket is, the harder it is to undo. ' + more + ' more in the list below.'
      : 'The further out a ticket is, the harder it is to undo.';
}
// Loaded late: the bridge throws as soon as it is imported outside Forge.
import('@forge/bridge')
  .then(async ({ events }) => {
    await events.on('ripple-hero-scene', show);
    await events.emit('ripple-hero-ready');
  })
  .catch(() => {});
})();
