import * as T from './math.js';
import { X, Y, XR, YR } from './bones.js';
const V = (...v) => new T.Vector3(...v),
  Q = () => new T.Quaternion(),
  rad = Math.PI / 180;
const { sin, cos, abs, max, min, sqrt, hypot, PI } = Math;
const cl = (x, l = 0, h = 1) => max(l, min(h, x));
const sm = (x) => ((x = cl(x)), x * x * (3 - 2 * x));
const rot = (pitch = 0, roll = 0, yaw = 0) =>
  Q().setFromEuler(new T.Euler(pitch * rad, roll * rad, yaw * rad, 'ZXY'));
const dir = (a) => V(sin(a * rad), -cos(a * rad), 0),
  up = V(0, 0, 1);
function skeleton(id) {
  const white = id == 'y',
    rest = white ? YR : XR,
    names = (white ? Y : X).bones;
  const h = {},
    parent = {},
    legs = [];
  for (const [n, [v, _, a]] of Object.entries(rest)) {
    h[n] = V(...v);
    parent[n] = a;
  }
  for (let back of [false, true])
    for (let side of [1, -1]) {
      const base = white
        ? back
          ? 'HindThigh HindShin HindHock HindPaw'
          : 'ForeUpper ForeLower ForeWrist ForePaw'
        : back
          ? 'Thigh Shin Hock HindPaw'
          : 'UpperArm Forearm Wrist FrontPaw';
      const [a, b, c, d] = base.split(' ').map((n) => n + (side == 1 ? '.L' : '.R'));
      const v = h[b].clone().sub(h[a]),
        w = h[c].clone().sub(h[b]);
      legs.push({ a, b, c, d, v, w, back, side, L: v.length(), M: w.length() });
    }
  return { white, h, parent, names, legs };
}
const rigs = { x: skeleton('x'), y: skeleton('y') };
const norm = (n, d) => Math.acos(cl(n / d, -1, 1));
const mat = () => new T.Matrix4();
export function pose(id, t, D) {
  const { white, h, parent, names, legs } = rigs[id],
    ax = D.yaw;
  t = ((t % 14) + 14) % 14;
  const {
    run = 0,
    cycle = 0,
    bow = 0,
    lean = 0,
    pitch = 0,
    roll = 0,
    twist = 0,
    look = 0,
    nod = 0,
    tilt = 0,
    blink = 0,
    ears = 0,
    twitch = 0,
  } = D;
  const phi = 2 * PI * cycle,
    breathe = sin(((2 * PI * 6) / 14) * t + (white ? 0 : 1.56));
  const beat = cos(2 * phi + 0.05);
  const drop = 0.006 + 0.014 * run + 0.0048 * run * beat + 0.0016 * breathe + bow;
  const gaitBend = run * sin(phi - 0.3);
  const arch = run * (sin(2 * phi + 0.18) * 2.3);
  const orient = rot(0, 0, ax),
    a = { Root: Q() },
    wp = {},
    W = {},
    obj = id == 'x' ? 'Pelvis' : 'Hips';
  const ca = cl(pitch, -25, 18),
    bodyPitch = ca + 0.72 * run * sin(2 * phi - 1.71);
  a[obj] = rot(bodyPitch * 0.64 + arch, roll * 0.53 + 1.9 * gaitBend, twist * -0.44 + 3 * gaitBend);
  a.Spine = rot(bodyPitch * 1.12 - arch * 0.5, roll * 0.75, twist * 0.24 - 0.8 * gaitBend);
  a.Chest = rot(bodyPitch * 1.16 - arch, roll - 2.4 * gaitBend, twist * 0.78 - 2.9 * gaitBend);
  const pos = V(D.x, D.y, -drop)
    .addScaledVector(dir(ax), lean)
    .addScaledVector(dir(ax + 90), 0.0032 * gaitBend);
  // Small independent shoulder and hip offsets, with gaze stabilised in world space.
  a.Neck = rot(nod * 0.54 + bodyPitch * 0.25, tilt * 0.28 + roll * 0.2, look * 0.53 + twist * 0.12);
  a.Head = rot(nod, tilt, look);
  const jaw = cl(D.jaw || 0);
  if (white) a['Face.Jaw'] = a.Head.clone().multiply(rot(6 * jaw));
  for (let side of [1, -1]) {
    let flicker = max(0, twitch * side) * 19 + max(0, -twitch * side) * 3;
    a['Ear.' + (side > 0 ? 'L' : 'R')] = a.Head.clone().multiply(
      rot(ears * 0.46 + flicker * 0.26, side * (ears + flicker), side * flicker * 0.73),
    );
  }
  // Transport the strand frame down the original tail, preserving the eight
  // link lengths and the roll of the fur rings as the tip curls over.
  let trail = a[obj];
  for (let i = 1; i <= 8; i++) {
    const [yaw, pitch] = D.curve[i - 1],
      n = 'Tail.0' + i;
    const bind = V(...(white ? YR : XR)[n][1])
      .sub(h[n])
      .normalize();
    const want = V(
      -sin(yaw * rad) * cos(pitch * rad),
      cos(yaw * rad) * cos(pitch * rad),
      sin(pitch * rad),
    );
    const q = Q().setFromUnitVectors(bind.applyQuaternion(trail), want);
    trail = a[n] = q.multiply(trail);
  }
  const packed = new Float32Array(names.length * 16 + 1);
  function solve(n) {
    const par = parent[n],
      q = a[n] ?? a[par];
    a[n] = q;
    let point = par ? h[n].clone().applyMatrix4(W[par]) : pos;
    wp[n] = point;
    let r = orient.clone().multiply(q);
    W[n] = mat()
      .makeRotationFromQuaternion(r)
      .setPosition(point.clone().sub(h[n].clone().applyQuaternion(r)));
  }
  for (let n of names) solve(n);
  let reachError = 0;
  for (let j = 0; j < 4; j++) {
    const { a: n, b, c, d, v, w, back, side, L, M } = legs[j],
      foot = D.foot?.[j] || {};
    const { z = 0, f = 0, dx = 0, dy = 0, ayaw = 0 } = foot;
    // Wrist target relative to the shoulder in a coordinate system with no body yaw.
    let top = wp[n].clone().sub(pos).applyQuaternion(orient.clone().invert());
    let target = h[c].clone().add(V(dx - 0.0032 * gaitBend, -dy, z + drop));
    // Hold the pad flat while the shoulder and pelvis turn over it.
    let wrist = rot(cl(f, -11, 22), 0, ayaw),
      paw = rot(cl(f * 0.65, -7, 15), 0, ayaw);
    let pad = h[d].clone().sub(h[c]);
    target.add(pad.clone().sub(pad.applyQuaternion(wrist)));
    let delta = target.sub(top);
    // Limit compression in a landing and during pivot steps. A short vector must
    // never swing the elbow pole across the shoulder as the foot passes the hip.
    const minLen = back ? 0.074 : 0.08;
    const flat = hypot(delta.x, delta.y);
    if (delta.z < 0 || flat < minLen) {
      delta.z = min(
        delta.z,
        -sqrt(max(0, minLen * minLen - flat * flat)),
        -(back ? 0.047 : 0.042) * (1 - sm((flat - 0.065) / 0.03)),
      );
    }
    let length = cl(delta.length(), minLen, L + M - 0.00003);
    reachError = max(reachError, delta.length() - length);
    let u = delta.clone().normalize();
    const sign = back ? -1 : 1;
    let plane = V(side * 0.055, sign, 0);
    plane.set(side * (0.042 + 0.72 * sm((z - 0.091) / 0.1)), -u.z * sign, u.y * sign);
    plane.addScaledVector(u, -plane.dot(u)).normalize();
    const ca = norm(length * length + L * L - M * M, 2 * length * L);
    const A = u
        .clone()
        .multiplyScalar(L * cos(ca))
        .addScaledVector(plane, L * sin(ca)),
      B = u.multiplyScalar(length).sub(A);
    // The two link plane carries the elbow, but never rotates the paw with the forearm.
    a[n] = Q().setFromUnitVectors(v.clone().normalize(), A.normalize());
    a[b] = Q().setFromUnitVectors(w.clone().normalize(), B.normalize());
    a[c] = wrist;
    a[d] = paw;
    for (let bone of [n, b, c, d]) solve(bone);
  }
  names.forEach((n, i) => W[n].toArray(packed, i * 16));
  packed[names.length * 16] = cl(blink);
  const tip = (n) => V(...(white ? YR : XR)[n][1]).applyMatrix4(W[n]);
  return {
    packed,
    wp,
    W,
    reachError,
    toes: legs.map((o) => tip(o.d)),
    tail: tip('Tail.08'),
    nose: V(0, white ? -0.248 : -0.279, white ? 0.264 : 0.25).applyMatrix4(W.Head),
  };
}
export function trackFoot(id, j, D, x, y, yaw, h, f) {
  const rig = rigs[id],
    P = rig.h[rig.legs[j].d];
  let tar = P.clone()
    .applyAxisAngle(up, yaw * rad)
    .add(V(x - D.x, y - D.y, 0))
    .applyAxisAngle(up, -D.yaw * rad)
    .sub(P);
  return {
    dx: cl(tar.x, -0.062, 0.062),
    dy: cl(-tar.y, -0.091, 0.091) - (D.lean || 0),
    z: h,
    f,
    ayaw: cl(yaw - D.yaw, -26, 26),
  };
}
