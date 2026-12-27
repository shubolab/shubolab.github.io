// Two Blender cameras per pose keep the markings and paw positions true on both sides.
const toggle = document.querySelector('#cat-toggle');
const tabs = document.querySelector('.session-strip');
const prompt = document.querySelector('#cli-form');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const stage = document.createElement('div');
stage.className = 'cat-stage';
stage.setAttribute('aria-hidden', 'true');
stage.hidden = true;
const heart = document.createElement('span');
heart.className = 'heart';
heart.textContent = '♥';
stage.append(heart);
document.body.append(stage);

const cats = ['xiaomi', 'yiyi'].map(name => {
  const canvas = document.createElement('canvas');
  canvas.width = 324;
  canvas.height = 180;
  canvas.className = name;
  stage.append(canvas);
  return { name, canvas, ctx: canvas.getContext('2d'), sheet: new Image() };
});
const random = (lo, hi) => lo + Math.random() * (hi - lo);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
const unit = t => clamp(t, 0, 1);
const pick = items => items[Math.floor(Math.random() * items.length)];
const frameAt = (frames, t) => frames[Math.floor(unit(t) * (frames.length - 0.001))];
let size, width, top, floor, ceiling;
let enabled = false, ready = false, loading, animation, lastTime, routine, scene, elapsed;
let leader = pick([0, 1]);

function draw(cat) {
  // In each 10-column sheet the left-facing series starts at cell 43.
  const cell = cat.pose + (cat.dir === -1 ? 43 : 0);
  if (cat.cell !== cell) {
    cat.cell = cell;
    cat.ctx.clearRect(0, 0, 324, 180);
    const x = cell % 10 * 324;
    const y = Math.floor(cell / 10) * 180;
    cat.ctx.drawImage(cat.sheet, x, y, 324, 180, 0, 0, 324, 180);
  }
  const x = cat.x - size / 2;
  const y = cat.y - size * 0.505;
  cat.canvas.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
}

function layout() {
  const oldWidth = width;
  top = tabs.getBoundingClientRect().bottom;
  const bottom = prompt.getBoundingClientRect().top;
  stage.style.top = top + 'px';
  stage.style.height = Math.max(0, bottom - top) + 'px';
  width = stage.clientWidth;
  floor = stage.clientHeight - 3;
  if (floor < 80 || width < 160 || window.visualViewport?.scale > 1.01) {
    cancelAnimationFrame(animation);
    routine = null;
    stage.style.visibility = 'hidden';
    return;
  }
  stage.style.visibility = '';
  size = Math.min(250, Math.max(136, width * .187), width * .34, floor * 1.08);
  ceiling = .48 * size;
  stage.style.setProperty('--cat-size', size + 'px');
  let opening;
  if (!routine) {
    // On narrow screens start above the profile card, clear of the article titles.
    const card = document.querySelector('.neofetch-output').getBoundingClientRect();
    const ledgeY = card.height ? card.top - top : 146 - scrollY;
    const perch = width < 900 && ledgeY >= ceiling && ledgeY <= floor;
    const center = perch ? Math.max(width * .62, width - size * 1.36) : width * .76;
    const x = clamp(center, size * .83, width - size * .83);
    const gap = Math.min(size * .86, x - size * .5, width - x - size * .5);
    opening = { x: perch ? Math.min(width - size * .81, width * .77) : x, y: perch ? ledgeY : floor };
    cats.forEach((cat, i) => {
      Object.assign(cat, { x: x + (i ? gap : -gap), y: opening.y, dir: i ? -1 : 1, pose: 29 });
    });
  } else {
    // Keep both feet on screen after a rotation or when the software keyboard opens.
    for (const cat of cats) {
      cat.x = clamp(cat.x * width / oldWidth, size * .5, width - size * .5);
      cat.y = clamp(cat.y, ceiling, floor);
    }
    giveSpace(...ordered());
  }
  startScene(opening);
  resume();
}

function ledge() {
  // Re-read the visible panel edges each time. Boot, scroll and shell commands move them.
  const levels = [floor];
  for (const el of document.querySelectorAll('.terminal-entry > .output, #cli-output .result')) {
    const rect = el.getBoundingClientRect();
    for (const y of [rect.top - top, rect.bottom - top]) {
      if (y >= ceiling && y <= floor - .26 * size) levels.push(y);
    }
  }
  // Short viewports may have no panel border in sight.
  if (levels.length === 1) levels.push(random(ceiling, floor));
  const other = levels.filter(y => Math.abs(y - cats[0].y) > size * .25);
  return pick(other.length ? other : levels);
}

const turn = [32, 33, 34, 35, 34, 33, 32];
const leap = [12, 13, 14, 15, 15, 16, 17, 18, 12];
const paw = [19, 20, 21, 22, 22, 23, 24, 25, 26];
const glance = [26, 27, 28, 29, 30, 31, 26];
const bow = [26, 12, 13, 13, 12, 26];

// A trip combines a pivot, distance-matched strides and, for a change of level,
// a crouch and ballistic jump. Time is measured in seconds of visible playback.
function trip(cat, x, y, { delay = 0, speed = 1, hop = false } = {}) {
  const fromX = cat.x, fromY = cat.y, dir = cat.dir;
  const dx = x - fromX, dy = y - fromY;
  const direction = Math.sign(dx) || dir;
  const pivot = direction === dir ? 0 : .28;
  const jump = hop || Math.abs(dy) > 1;
  const airX = jump ? direction * Math.min(size * .88, Math.abs(dx)) : 0;
  const runX = dx - airX;
  const run = Math.abs(runX) / (speed * size);
  const flight = jump ? .55 + Math.min(.28, Math.abs(dy) / size * .11) : 0;
  const apex = Math.max(ceiling, Math.min(y, fromY) - (hop ? .49 : .29) * size);
  const arc = (Math.sqrt(fromY - apex) + Math.sqrt(y - apex)) ** 2;
  return {
    duration: delay + pivot + run + flight,
    update(time) {
      const t = time - delay;
      if (t < pivot) cat.x = fromX;
      if (t < 0) return;
      if (t < pivot) {
        cat.dir = t < pivot / 2 ? dir : direction;
        cat.pose = frameAt(turn, t / pivot);
        return;
      }
      cat.dir = direction;
      const progress = t - pivot;
      if (progress < run) {
        const distance = runX * progress / run;
        cat.x = fromX + distance;
        cat.pose = Math.floor(Math.abs(distance) / (size * .305) * 12) % 12;
      } else if (progress < run + flight) {
        const phase = (progress - run) / flight;
        const f = unit((phase - .2) / .59);
        cat.x = fromX + runX + airX * f;
        cat.y = fromY + dy * f - arc * f * (1 - f);
        cat.pose = frameAt(leap, phase);
      } else {
        cat.x = x;
        cat.y = y;
        cat.pose = 26;
      }
    }
  };
}

function together(...tracks) {
  return { duration: Math.max(...tracks.map(t => t.duration)), update: t => tracks.forEach(track => track.update(t)) };
}

const ordered = () => cats[0].x < cats[1].x ? cats : [cats[1], cats[0]];

function giveSpace(left, right) {
  // Preserve the launch order even when one cat stops to turn or crouch.
  const half = size * .29;
  if (right.x - left.x >= 2 * half) return;
  const center = clamp((left.x + right.x) / 2, size * .78, width - size * .78);
  left.x = center - half;
  right.x = center + half;
}

function travel(one, two) {
  const [left, right] = ordered();
  const pair = together(one, two);
  return {
    duration: pair.duration,
    update(t) {
      pair.update(t);
      giveSpace(left, right);
    }
  };
}

function face(cat, dir) {
  return {
    duration: dir === cat.dir ? 0 : .28,
    update(t) {
      cat.dir = t < .14 ? -dir : dir;
      cat.pose = t < .28 ? frameAt(turn, t / .28) : 26;
    }
  };
}

function gesture(cat, frames, duration, delay = 0) {
  return {
    duration: delay + duration,
    update(t) {
      if (t >= delay) cat.pose = frameAt(frames, (t - delay) / duration);
    }
  };
}

function* meet(x, y) {
  const [a, b] = ordered();
  const center = clamp(x, size * .8, width - size * .8);
  const level = clamp(y, ceiling, floor);
  // The two leading paws meet at 0.58 sheet widths.
  const l = center - size * .29, r = center + size * .29;
  yield travel(
    trip(a, l, level, { delay: r > b.x && b.dir === -1 ? .32 : 0 }),
    trip(b, r, level, { delay: l < a.x && a.dir === 1 ? .32 : 0 })
  );
  const turns = [face(a, 1), face(b, -1)].filter(t => t.duration);
  if (turns.length) yield together(...turns);
  const [first, second] = Math.random() < .5 ? [a, b] : [b, a];
  yield together(gesture(first, bow, .48), gesture(second, glance, .65));
  yield together(gesture(first, paw, .46), gesture(second, paw, .43, .29));
  const highFive = together(gesture(a, paw, .58), gesture(b, paw, .58));
  yield {
    duration: .9,
    update(t) {
      highFive.update(t);
      const p = unit((t - .22) / .68);
      heart.style.opacity = Math.min(p * 8, (1 - p) * 3, 1);
      heart.style.transform = 'translate(' + center + 'px,' + (level - size * (.29 + .17 * p)) + 'px) translate(-50%, -50%)';
    }
  };
  // Occasionally vault over a crouching playmate, if the whole arc fits.
  const dir = center < width / 2 ? 1 : -1;
  const jumper = dir === 1 ? a : b;
  const other = dir === 1 ? b : a;
  const from = jumper.x;
  const to = from + dir * size * 1.31;
  if (level > size * 1.07 && to > size * .48 && to < width - size * .48 && Math.random() < .48) {
    yield {
      duration: .82,
      update(t) {
        const f = unit((t - .16) / .49);
        jumper.x = from + (to - from) * f;
        jumper.y = level - size * 2.24 * f * (1 - f);
        jumper.pose = frameAt(leap, t / .82);
        other.pose = frameAt([26, 12, 13, 13, 13, 13, 12, 26], t / .82);
      }
    };
  }
}

function* play(target) {
  yield* meet(target?.x ?? (cats[0].x + cats[1].x) / 2, target?.y ?? floor);
  while (true) {
    // Alternate who darts off first, then send the other one after their tail.
    const front = cats[leader], back = cats[1 - leader];
    leader = 1 - leader;
    const dir = front.x > back.x ? 1 : -1;
    const edge = dir === 1 ? width - size * .49 : size * .49;
    const level = ledge();
    yield travel(
      trip(front, edge, level, { speed: 1.24, hop: true }),
      trip(back, edge - dir * size * .78, level, { delay: random(.32, .49), speed: 1.12 })
    );
    yield together(gesture(front, glance, random(.74, 1.5)), gesture(back, bow, .65, .2));

    const far = width - edge;
    yield travel(
      trip(back, far, floor, { speed: 1.29 }),
      trip(front, far + dir * size * .82, floor, { speed: 1.22, delay: .38, hop: true })
    );
    // Explore separately before coming together on another terminal ledge.
    const middle = random(size * .86, width - size * .86);
    const [left, right] = ordered();
    const pace = random(.5, .82);
    yield travel(
      trip(left, random(size * .49, middle - size * .37), ledge(), { speed: pace, delay: dir === 1 ? .32 : 0 }),
      trip(right, random(middle + size * .37, width - size * .49), ledge(), { speed: pace, delay: dir === -1 ? .32 : 0 })
    );
    const look = [32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 34, 33, 32, 26];
    yield together(gesture(front, look, random(1.6, 2.7)), gesture(back, glance, 1.6, .2));
    yield* meet(middle, ledge());
  }
}

function startScene(target) {
  heart.style.opacity = 0;
  routine = play(target);
  scene = routine.next().value;
  elapsed = 0;
  cats.forEach(draw);
}

function tick(now) {
  const dt = Math.min(.07, (now - lastTime) / 1000);
  if (dt >= 1 / 60 - .001) {
    lastTime = now;
    elapsed += dt;
    while (elapsed >= scene.duration) {
      scene.update(scene.duration);
      elapsed -= scene.duration;
      scene = routine.next().value;
    }
    scene.update(elapsed);
    cats.forEach(draw);
  }
  animation = requestAnimationFrame(tick);
}

function resume() {
  cancelAnimationFrame(animation);
  if (!enabled || !ready || !routine || document.hidden) return;
  lastTime = performance.now();
  animation = requestAnimationFrame(tick);
}

async function setEnabled(on) {
  enabled = on;
  toggle.setAttribute('aria-pressed', String(on));
  toggle.title = on ? '让小米和一一休息' : '叫小米和一一来玩';
  cancelAnimationFrame(animation);
  stage.hidden = !on;
  if (!on) return;
  loading ??= Promise.all(cats.map(cat => {
    cat.sheet.src = new URL(cat.name + '.webp', import.meta.url);
    return cat.sheet.decode();
  }));
  try {
    await loading;
  } catch {
    loading = null;
    setEnabled(false);
    toggle.title = '猫咪加载失败，点击重试';
    return;
  }
  if (!enabled) return;
  ready = true;
  routine = null;
  layout();
}

toggle.hidden = false;
toggle.addEventListener('click', () => setEnabled(!enabled));
toggle.addEventListener('cats', e => {
  if (enabled && ready && routine && e.detail) startScene({ x: width * .5, y: floor });
  else setEnabled(e.detail);
});
document.addEventListener('visibilitychange', resume);
function onResize() {
  if (enabled && ready) layout();
}
window.addEventListener('resize', onResize);
window.visualViewport?.addEventListener('resize', onResize);
reduce.addEventListener('change', () => setEnabled(!reduce.matches));
// No overlay hit targets. Only clicks away from links, controls or text selections call the pair.
document.addEventListener('click', event => {
  if (!enabled || !ready || !routine || event.detail === 0 || event.target.closest('a,button,form,nav,header,.extra-keys')) return;
  if (event.clientY < top || event.clientY > top + floor || !getSelection().isCollapsed) return;
  startScene({ x: event.clientX, y: event.clientY - top });
});
setEnabled(!reduce.matches);
