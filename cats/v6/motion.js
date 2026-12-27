// Units are metres on a common ground plane, +Y towards the viewer.
// Keep the gait in ground space, including on paths towards and away from us.
export const depth = Math.sin((25 * Math.PI) / 180);
export const clamp = (x, low = 0, high = 1) => Math.min(high, Math.max(low, x));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (k) => ((k = clamp(k)), k * k * (3 - 2 * k));
const ramp = (t, a, b) => smooth((t - a) / (b - a));
const pulse = (t, a, b, c, d) => ramp(t, a, b) * ramp(t, d, c);
const random = (a, b) => lerp(a, b, Math.random());
const rad = Math.PI / 180,
  tau = 2 * Math.PI;
const { hypot, sin, cos, abs, min, max } = Math;
const wrap = (a) => a - 360 * Math.floor((a + 180) / 360);
const offset = (p, v, k) => ({ x: p.x + k * v.x, y: p.y + k * v.y });
const dir = (yaw) => ({ x: sin(yaw * rad), y: cos(yaw * rad) });
const heading = (a, b) => Math.atan2(b.x - a.x, b.y - a.y) / rad;
const distance = (a, b) => hypot(b.x - a.x, b.y - a.y);
const between = (a, b, k) => ({ x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) });
const hz = 100;

function inside(p, box) {
  return { x: clamp(p.x, box.left, box.right), y: clamp(p.y, box.top, box.bottom) };
}

// Re-parameterise a cubic by distance, so inner and outer paws can keep
// contact even when a run bends around the other cat.
function path(a, b, c, d) {
  const points = [{ ...a, yaw: heading(a, b), length: 0 }];
  for (let i = 1; i <= 80; i++) {
    const k = i / 80,
      ab = between(a, b, k),
      bc = between(b, c, k),
      cd = between(c, d, k);
    const e = between(ab, bc, k),
      f = between(bc, cd, k),
      p = between(e, f, k);
    const prev = points[i - 1];
    points.push({
      ...p,
      yaw: prev.yaw + wrap(heading(e, f) - prev.yaw),
      length: prev.length + distance(p, prev),
    });
  }
  const first = points[0],
    last = points.at(-1);
  return {
    first,
    last,
    length: last.length,
    at(u) {
      const s = clamp(u) * last.length;
      let a = 0,
        b = 80;
      while (b - a > 1) {
        const j = (a + b) >> 1;
        if (points[j].length < s) a = j;
        else b = j;
      }
      return interpolate(
        points[a],
        points[b],
        (s - points[a].length) / (points[b].length - points[a].length || 1),
      );
    },
  };
}
function interpolate(a, b, k) {
  return { ...between(a, b, k), yaw: lerp(a.yaw, b.yaw, k) };
}

// A short acceleration at each end with a constant-speed stretch in between.
function ease(t, d, r) {
  t = clamp(t, 0, d);
  const f = (x) => (x < r ? (x * x) / (2 * r) : x - r / 2);
  return t < d / 2 ? f(t) / (d - r) : 1 - f(d - t) / (d - r);
}
function trip(start, curve, launch, duration) {
  const turn = wrap(curve.first.yaw - start.yaw);
  const offset = curve.first.yaw - start.yaw - turn;
  const pivot = Math.min(launch, 0.085 + abs(turn) / 202);
  return (t) => {
    if (t < launch) return { ...start, yaw: start.yaw + turn * ramp(t, launch - pivot, launch) };
    const p = curve.at(ease(t - launch, duration, Math.min(0.27, duration * 0.32)));
    p.yaw -= offset;
    return p;
  };
}

// Integrate the distance travelled by each pair of legs. Fractional steps
// at the ends are shortened so the cats always stop with four paws planted.
function strides(sample, duration) {
  const count = Math.ceil(duration * hz),
    table = [];
  let steps = 0;
  for (let i = 0; i <= count; i++) {
    const t = i / hz,
      a = sample(t - 0.038),
      b = sample(t + 0.038);
    const v = distance(a, b) / 0.076,
      turn = (b.yaw - a.yaw) / 0.076;
    const speed = hypot(v, 0.00255 * turn),
      pt = sample(t);
    if (i) {
      const prev = table[i - 1];
      const stride = (0.164 + 0.117 * ramp(speed, 0.1, 1)) * (1 - 0.29 * ramp(abs(turn), 85, 225));
      steps += hypot(distance(prev, pt), 0.0027 * (pt.yaw - prev.yaw)) / stride;
    }
    table.push({ ...pt, v, turn, speed, steps });
  }
  const margin = min(0.395, 0.28 * steps);
  const cycles = max(1, Math.round(steps + 2 * margin));
  for (const d of table) {
    const a = d.steps;
    d.phase =
      (cycles * (a + margin * (1 - smooth(1 - a / 0.94)) + margin * smooth(1 - (steps - a) / 0.94))) /
      (steps + 2 * margin || 1);
  }
  function atPhase(phase) {
    if (phase <= 0) return table[0];
    if (phase >= cycles) return table[count];
    let l = 0,
      r = count;
    while (r - l > 1) {
      const m = (l + r) >> 1;
      if (table[m].phase < phase) l = m;
      else r = m;
    }
    const a = table[l],
      b = table[r];
    return interpolate(a, b, (phase - a.phase) / (b.phase - a.phase || 1));
  }
  // Each diagonal pair swings independently. Reuse the very same planted
  // position in consecutive frames instead of dragging the paw with the body.
  const contacts = [0.012, 0.512, 0.538, 0.038].map((shift) =>
    Array.from({ length: cycles + 2 }, (_, i) => {
      const phase = i - shift + 0.254;
      return atPhase(phase < 0.32 ? 0 : phase > cycles - 0.32 ? cycles : phase);
    }),
  );
  return (time) => {
    const f = clamp(time * hz, 0, count),
      i = Math.min(Math.floor(f), count - 1);
    const a = table[i],
      b = table[i + 1],
      d = interpolate(a, b, f - i);
    for (const k of ['v', 'turn', 'phase', 'speed']) d[k] = lerp(a[k], b[k], f - i);
    d.run = smooth(d.speed / 0.348);
    d.cycle = d.phase;
    d.twist = clamp(d.turn * 0.094, -18, 18);
    d.roll = -clamp(d.turn * 0.046, -7.3, 7.3) * (0.4 + 0.6 * smooth(d.v));
    d.pads = [0.012, 0.512, 0.538, 0.038].map((shift, j) => {
      const g = d.phase + shift,
        n = Math.floor(g);
      const p = contacts[j][n],
        q = contacts[j][n + 1];
      const stride = hypot(distance(p, q), 0.0026 * (p.yaw - q.yaw));
      const stance = 0.55 - 0.146 * smooth(d.speed / 0.64);
      const u = clamp((g - n - stance) / (1 - stance));
      const rise = sin(u * Math.PI) ** 1.38 * smooth(stride / 0.034);
      const z = (0.017 + 0.017 * ramp(stride, 0.08, 0.28)) * (j < 2 ? 1 : 0.86) * rise;
      return { ...interpolate(p, q, smooth(u)), z, f: (j < 2 ? 18 : 13) * rise * (1.12 - 0.46 * u) };
    });
    return d;
  };
}

// Choose a fresh direction, bend and finish for each sprint. The chaser
// takes a separate line and starts late, then catches up as the leader stops.
function candidate(start, box, aim, front, close) {
  const back = 1 - front,
    A = start[front],
    B = start[back];
  const center = between(A, B, 0.5);
  const travel = heading(center, aim);
  const sign = sin(travel * rad) >= 0 ? 1 : -1;
  const sweep = random(-32, 32);
  const endYaw = travel + clamp(wrap(90 * sign - travel) * 0.43 - sweep * 0.52, -56, 56);
  const e = dir(endYaw),
    gap = close ? 0.776 : random(0.72, 0.91);
  const dx = abs(e.x) * gap * 0.5,
    dy = abs(e.y) * gap * 0.5;
  const target = inside(aim, {
    left: box.left + dx,
    right: box.right - dx,
    top: box.top + dy,
    bottom: box.bottom - dy,
  });
  const C = offset(target, e, gap * 0.5),
    D = offset(target, e, -gap * 0.5);
  const length = distance(target, center);
  const paths = [],
    tracks = [];
  const forward = dir(travel + sweep);
  const pace = random(0.91, 1.26);
  for (const [id, p, q] of [
    [front, A, C],
    [back, B, D],
  ]) {
    const lead = id === front;
    const length = distance(p, q);
    // Close calls, especially taps against an edge, need a near-straight
    // approach. Keep both handles pointing along the direction of travel.
    const bend = ramp(length, 0.42, 1.7);
    const handle = (a, b, axis) => {
      const direct = heading(a, b);
      const delta = wrap(Math.atan2(axis.x, axis.y) / rad - direct);
      const v = dir(direct + bend * clamp(delta, -48, 48));
      const p = inside(offset(a, v, 0.35 * length), box);
      return between(between(a, b, 0.333), p, 0.86 * ramp(distance(p, a), 0.03, 0.24));
    };
    const m = handle(p, q, forward);
    const n = handle(q, p, { x: -e.x, y: -e.y });
    paths[id] = path(p, m, n, q);
  }
  const angle = (i) => abs(wrap(paths[i].first.yaw - start[i].yaw));
  const delay = random(0.18, 0.43);
  const launch = max(0.15, 0.09 + angle(front) / 202, 0.09 + angle(back) / 202 - delay);
  const run = max(0.46, paths[front].length / pace + 0.22, paths[back].length / (pace * 1.15) + 0.2);
  const catchup = close ? 0.32 : random(0.1, 0.34);
  const stop = launch + run + catchup;
  tracks[front] = trip(A, paths[front], launch, run);
  tracks[back] = trip(B, paths[back], launch + delay, run - delay + catchup);
  let gapMin = Infinity,
    spread = 0,
    projected = Infinity,
    maxTurn = 0;
  let last = start;
  for (let k = 0; k <= 48; k++) {
    const t = (stop * k) / 48;
    const pair = tracks.map((f) => f(t));
    const [a, b] = pair;
    const g = distance(a, b);
    gapMin = min(gapMin, g);
    spread = max(spread, g);
    projected = min(projected, hypot(a.x - b.x, (a.y - b.y) * depth));
    for (let j = 0; j < 2; j++) maxTurn = max(maxTurn, (abs(last[j].yaw - pair[j].yaw) * 48) / stop);
    last = pair;
  }
  // Avoid head-on passes, tangent reversals and the cats obscuring each other.
  const cost =
    160 * max(0, 0.68 - gapMin) +
    8 * max(0, 0.42 - projected) +
    1.5 * max(0, spread - 1.52) +
    0.013 * max(0, maxTurn - 315) +
    3 * max(0, 1.52 - length);
  return { tracks, launch, stop, front, catchup, cost, length };
}

export function plan(start, box, previous, call = null) {
  const center = between(...start, 0.5);
  const close = !call && Math.random() < 0.48;
  let best = null;
  for (let i = 0; i < 24; i++) {
    const u = Math.random(),
      v = Math.random();
    const aim = call || {
      x: lerp(box.left, box.right, i % 3 ? u : 0.5 - 0.5 * cos(u * Math.PI)),
      y: lerp(box.top, box.bottom, i % 3 === 1 ? v : 0.5 - 0.5 * cos(v * Math.PI)),
    };
    const near = distance(aim, start[0]) < distance(aim, start[1]) ? 0 : 1;
    const leader = i % 5 === 4 ? 1 - near : near;
    const next = candidate(start, box, aim, leader, close);
    const extent = hypot(box.right - box.left, box.bottom - box.top);
    const variety = previous === leader ? 0.26 : 0;
    // Mix short feints with longer sprints. Keep pauses out of busy regions.
    const range = distance(aim, center) / extent;
    const score =
      next.cost +
      variety +
      max(0, 0.47 - range) * 2 +
      random(0, 0.5) +
      (call ? 0 : box.penalty?.(aim) || 0);
    if (!best || score < best.score) best = { ...next, score };
  }
  const { tracks, launch, front, stop } = best;
  const faceTime = close ? 0.56 : 0.16;
  const brake = stop + faceTime;
  const final = tracks.map((f) => f(stop));
  const turns = final.map((p, i) => {
    const towards = heading(p, final[1 - i]);
    const delta = wrap(towards - p.yaw);
    const side = sin(p.yaw * rad) >= 0 ? -1 : 1;
    if (call) return clamp(wrap(-p.yaw), -147, 147);
    if (i === front) return side * (close ? 115 : random(96, 132));
    return clamp(delta, -56, 56);
  });
  const hold = call ? 1.7 : close ? random(0.58, 1.1) : random(0.23, 0.84);
  const duration = brake + 0.72 + hold;
  const movers = tracks.map((f, i) =>
    strides((t) => {
      const p = f(t);
      p.yaw += turns[i] * ramp(t, brake, brake + 0.72);
      return p;
    }, duration),
  );
  const tilt = random(6, 13);
  const sample = (time, clock) =>
    movers.map((move, i) => {
      const d = move(time);
      const lead = i === front,
        u = time - stop;
      const retreat = close && !lead ? pulse(u, 0.0, 0.155, 0.215, 0.5) : 0;
      const lookBack = lead ? pulse(time, brake - 0.16, brake + 0.32, duration - 0.32, duration) : 0;
      const peek =
        lead && !call ? pulse(time, launch + 0.32, launch + 0.62, launch + 0.76, launch + 1.055) : 0;
      const tip = close && lead ? pulse(u, -0.88, -0.34, 0.15, 0.48) : 0;
      const flick = lead ? pulse(u, -0.18, 0.006, 0.06, 0.24) : 0;
      const crouch = pulse(time, launch - 0.18, launch + 0.015, launch + 0.095, launch + 0.32);
      const wait = pulse(time, brake + 0.46, brake + 0.78, duration - 0.23, duration);
      const cycle = tau * d.cycle,
        wave = clock * 3.78 + i * 2.3;
      const blink = (clock + 1.9 * i) % 3.37;
      const twitch = (clock + 0.84 * i) % 2.23;
      d.blink = max(pulse(blink, 0.12, 0.178, 0.2, 0.294), retreat);
      d.ears = 7 * d.run + 11 * crouch + 9 * retreat;
      d.twitch = pulse(twitch, 0.11, 0.17, 0.19, 0.315) - 0.64 * pulse(twitch, 0.38, 0.456, 0.48, 0.65);
      d.twitch += lead ? pulse(u, 0.035, 0.11, 0.15, 0.285) : 0;
      const side = turns[front] > 0 ? 1 : -1;
      const facing = wrap(heading(final[i], final[1 - i]) - d.yaw);
      const neck = clamp(d.turn * 0.067, -18, 18) + side * peek * 39;
      d.look = lerp(neck, side * min(66, abs(facing)), lookBack);
      if (!lead) d.look += wait * clamp(facing, -24, 24);
      if (call) d.look = lerp(neck, clamp(wrap(-d.yaw), -55, 55), wait);
      d.look += 2.8 * sin(wave * 0.67) * (1 - d.run);
      d.tilt = sin(wave) * 2 + side * (lead ? tilt * wait : -tilt * retreat) - 0.3 * d.roll;
      d.nod =
        1.2 * d.run * sin(cycle * 2) +
        1.4 * sin(wave * 0.72) +
        6 * crouch -
        8 * retreat -
        (call ? 17 : 4) * wait;
      d.pitch = 2 * d.run + 3 * crouch;
      d.bow = 0.012 * crouch + 0.006 * pulse(time, stop - 0.54, stop - 0.24, stop - 0.17, stop + 0.13);
      d.curve = Array.from({ length: 8 }, (_, j) => {
        const k = j / 7,
          hook = ramp(k, 0.49, 1);
        let yaw = -0.17 * d.turn + sin(wave - k * 2.5) * 16 * k + 6 * sin(wave * 0.42);
        yaw += 32 * k * flick;
        const lift = 33 + 12 * sin(wave * 0.63) - 14 * d.run + 7 * sin(cycle - k * 2) * d.run;
        const pitch = lerp(lift + 24 * k + 44 * hook, -8 + 15 * hook + 6 * flick, tip);
        return [clamp(yaw, -55, 55), pitch];
      });
      return d;
    });
  return { front, duration, sample, stop, cost: best.cost, close };
}
