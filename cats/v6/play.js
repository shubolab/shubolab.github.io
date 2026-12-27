import { clamp, depth, plan } from './motion.js';

const toggle = document.querySelector('#cat-toggle');
const tabs = document.querySelector('.session-strip');
const prompt = document.querySelector('#cli-form');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const stage = document.createElement('div');
stage.className = 'cat-stage';
stage.setAttribute('aria-hidden', 'true');
stage.hidden = true;
document.body.append(stage);

let enabled = false,
  loading,
  actors,
  box,
  scale,
  scene,
  time = 0,
  clock = 0;
let settling,
  positions,
  previous,
  last,
  request,
  top,
  height,
  paused = false;
const names = ['xiaomi', 'yiyi'];
function canvases() {
  return names.map((name) => {
    const canvas = document.createElement('canvas');
    canvas.className = name;
    return canvas;
  });
}

async function sprites(tiles, small = false) {
  // Pre-rendered from the same two rigs, never mirror their markings.
  const pair = small ? (await import('./preview.js')).default : null;
  return Promise.all(
    tiles.map(async (tile, i) => {
      const image = new Image();
      image.src = pair ? pair[i] : new URL(i ? './y.webp' : './x.webp', import.meta.url);
      await image.decode();
      const w = image.width / 13,
        h = image.height / 8;
      const ctx = tile.getContext('2d');
      return (d) => {
        const row = ((Math.round(d.yaw / 45) % 8) + 8) % 8;
        const col = d.speed < 0.065 ? 12 : Math.floor(12 * d.phase) % 12;
        ctx.clearRect(0, 0, tile.width, tile.height);
        ctx.drawImage(image, col * w, row * h, w, h, 0, 0, tile.width, tile.height);
      };
    }),
  );
}

// Whichever renderer is ready first starts the same timeline. Upgrading
// must not reposition the cats, replay the opening or cancel a visitor's call.
function show(tiles, paints, mode) {
  if (actors) {
    tiles.forEach((tile, i) => {
      const last = actors.tiles[i];
      tile.width = last.width;
      tile.height = last.height;
      tile.style.width = last.style.width;
    });
  }
  actors = { tiles, paints };
  stage.replaceChildren(...tiles);
  stage.dataset.mode = mode;
  if (!enabled) return;
  if (scene && !paused) paint();
  layout();
}
async function prepare() {
  let lost = false,
    firstPaint;
  const small = canvases();
  const preview = sprites(small, true)
    .then((paints) => {
      firstPaint = paints;
      if (!actors) show(small, paints, 'preview');
    })
    .catch((err) => console.warn('Cat preview unavailable', err));
  async function fallback() {
    const tiles = canvases();
    try {
      show(tiles, await sprites(tiles), 'atlas');
    } catch {
      await preview;
      if (!actors) {
        loading = null;
        enable(false);
        toggle.title = '猫咪加载失败，点击重试';
      }
    }
  }
  try {
    const tiles = canvases();
    const { models } = await import('./actors.js?rev=3');
    const paints = await models(tiles, () => {
      if (lost) return;
      lost = true;
      if (actors?.tiles === tiles) {
        cancelAnimationFrame(request);
        actors = null;
        if (firstPaint) show(small, firstPaint, 'preview');
        fallback();
      }
    });
    show(tiles, paints, '3d');
  } catch (err) {
    console.warn('Switching to the eight-direction animation', err);
    await fallback();
  }
}

function regions() {
  const out = [];
  for (const node of document.querySelectorAll(
    '.terminal-buffer a, .terminal-buffer button, .fetch-info, .result',
  )) {
    const r = node.getBoundingClientRect();
    if (r.height && r.bottom > top && r.top < top + height) out.push(r);
  }
  return ({ x, y }) => {
    x *= scale;
    y = top + y * scale * depth - 0.17 * scale;
    return out.some(
      (r) =>
        x > r.left - 0.32 * scale &&
        x < r.right + 0.32 * scale &&
        y > r.top - 0.19 * scale &&
        y < r.bottom + 0.19 * scale,
    )
      ? 0.62
      : 0;
  };
}

function start(call = null) {
  settling = call ? positions : null;
  const roots = positions.map(({ x, y, yaw }) => ({ x, y, yaw }));
  box.penalty = regions();
  scene = plan(roots, box, previous, call);
  previous = scene.front;
  time = 0;
}

function paint() {
  positions = scene.sample(time, clock);
  if (settling) {
    // A click can interrupt a stride. Finish lowering each paw gradually
    // and let the tail follow before turning towards the new destination.
    const x = clamp(time / 0.16),
      k = x * x * (3 - 2 * x);
    const blend = (a, b) => a + (b - a) * k;
    positions.forEach((d, i) => {
      const before = settling[i];
      for (const key of [
        'run',
        'pitch',
        'roll',
        'twist',
        'look',
        'nod',
        'tilt',
        'blink',
        'twitch',
        'ears',
        'bow',
      ]) {
        d[key] = blend(before[key], d[key]);
      }
      d.cycle += (before.cycle - Math.round(before.cycle)) * (1 - k);
      for (let j = 0; j < 4; j++) {
        for (const key of ['x', 'y', 'yaw', 'z', 'f'])
          d.pads[j][key] = blend(before.pads[j][key], d.pads[j][key]);
      }
      d.curve = d.curve.map((v, j) => v.map((v, k) => blend(before.curve[j][k], v)));
    });
    if (k === 1) settling = null;
  }
  positions.forEach((d, i) => {
    const tile = actors.tiles[i];
    const x = scale * (d.x - 0.65),
      y = scale * (d.y * depth - 0.795);
    tile.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    tile.style.zIndex = d.y > positions[1 - i].y ? '2' : '1';
    actors.paints[i](d, clock);
  });
}

function tick(now) {
  const delta = (now - last) / 1000;
  if (delta >= 1 / 60 - 0.001) {
    last = now;
    const dt = Math.min(0.065, delta);
    clock += dt;
    time += dt;
    if (time >= scene.duration) {
      const remaining = time - scene.duration;
      positions = scene.sample(scene.duration, clock - remaining);
      start();
      time = remaining;
    }
    paint();
  }
  request = requestAnimationFrame(tick);
}

function resume() {
  cancelAnimationFrame(request);
  if (!enabled || !actors || paused || document.hidden || !scene) return;
  last = performance.now();
  request = requestAnimationFrame(tick);
}

function layout() {
  if (!enabled || !actors) return;
  top = tabs.getBoundingClientRect().bottom;
  const view = window.visualViewport;
  const bottom = Math.min(
    prompt.getBoundingClientRect().top,
    view ? view.height + view.offsetTop : innerHeight,
  );
  height = bottom - top;
  stage.style.top = top + 'px';
  stage.style.height = Math.max(0, height) + 'px';
  const width = stage.clientWidth;
  paused = height < 104 || width < 175 || view?.scale > 1.01;
  stage.style.visibility = paused ? 'hidden' : '';
  if (paused) {
    resume();
    return;
  }
  scale = Math.min(315, Math.max(188, width * 0.236), width * 0.384, height * 0.54);
  const w = width / scale,
    h = height / scale;
  const old = box;
  if (
    old &&
    actors.tiles[0].style.width &&
    old.right === w - 0.5 &&
    old.bottom === (h - 0.161) / depth
  ) {
    resume();
    return;
  }
  box = { left: 0.5, right: w - 0.5, top: 0.688 / depth, bottom: (h - 0.161) / depth };
  const side = Math.round((scale * Math.min(2, Math.max(1.4, devicePixelRatio))) / 10) * 10;
  for (const tile of actors.tiles) {
    tile.width = 1.3 * side;
    tile.height = 1.05 * side;
    tile.style.width = 1.3 * scale + 'px';
  }
  if (positions && old) {
    const mid = (positions[0].x + positions[1].x) * 0.5;
    const row = (positions[0].y + positions[1].y) * 0.5;
    const x = clamp((mid / (old.left + old.right)) * w, box.left + 0.4, box.right - 0.4);
    const y = clamp(
      (row / (old.top + old.bottom)) * (box.top + box.bottom),
      box.top + 0.4,
      box.bottom - 0.4,
    );
    const angle = Math.atan2(positions[0].y - positions[1].y, positions[0].x - positions[1].x);
    positions.forEach((p, i) => {
      p.x = x + (i ? -0.4 : 0.4) * Math.cos(angle);
      p.y = y + (i ? -0.4 : 0.4) * Math.sin(angle);
    });
  } else {
    const y = width < 700 ? box.top + 0.24 : box.bottom - 0.13;
    positions = [
      { x: box.right - 0.02, y, yaw: -90 },
      { x: box.right - 0.85, y, yaw: -90 },
    ];
  }
  start();
  paint();
  resume();
}

function enable(on) {
  enabled = on;
  toggle.setAttribute('aria-pressed', String(on));
  toggle.title = on ? '让小米和一一休息' : '叫小米和一一来玩';
  stage.hidden = !on;
  cancelAnimationFrame(request);
  if (!on) {
    stage.classList.remove('scrolling');
    return;
  }
  loading ??= prepare();
  if (actors) layout();
}

function call(x, y) {
  if (!scene || !actors || paused) return;
  start({ x: x / scale, y: (y - top) / scale / depth });
}

toggle.hidden = false;
toggle.addEventListener('click', () => enable(!enabled));
toggle.addEventListener('cats', (e) => {
  if (enabled && actors && e.detail) call(stage.clientWidth / 2, top + height);
  else enable(e.detail);
});
document.addEventListener('visibilitychange', resume);
window.addEventListener('resize', layout);
window.visualViewport?.addEventListener('resize', layout);
reduce.addEventListener('change', () => enable(!reduce.matches));

// The layer has no hit targets. Leave the terminal, navigation and selections intact.
document.addEventListener('click', (e) => {
  if (
    !enabled ||
    !e.detail ||
    !getSelection().isCollapsed ||
    e.target.closest('a,button,form,nav,header,.extra-keys') ||
    e.clientY < top ||
    e.clientY > top + height
  )
    return;
  call(e.clientX, e.clientY);
});
document.addEventListener('selectionchange', () => {
  stage.classList.toggle('reading', !getSelection().isCollapsed);
});
let scrolling;
window.addEventListener(
  'scroll',
  () => {
    if (!enabled) return;
    stage.classList.add('scrolling');
    clearTimeout(scrolling);
    scrolling = setTimeout(() => stage.classList.remove('scrolling'), 230);
  },
  { passive: true },
);
enable(!reduce.matches);
