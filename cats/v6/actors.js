import { pose, trackFoot } from './rig.js';
import { meshes } from './coat.js';

// Orthographic, 25° above the floor. The actor's origin is at (130,159)
// in the 260 × 210 reference view. Each cat only redraws its own tile.
const vert = `#version 300 es
precision highp float;
uniform mat4 bones[39];
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 pigment;
layout(location=3) in vec4 joints;
layout(location=4) in vec4 weights;
out vec3 N,wp,local,tint;
void main(){
  mat4 skin=bones[int(joints.x)]*weights.x + bones[int(joints.y)]*weights.y
           +bones[int(joints.z)]*weights.z + bones[int(joints.w)]*weights.w;
  wp=(skin*vec4(position,1.)).xyz;
  local=position; N=mat3(skin)*normal; tint=pigment;
  gl_Position=vec4(wp.x/.65,(wp.y*.422618+wp.z*.906308-.27)/.525,
                   wp.y*.906308-wp.z*.422618,1.);
}`;
const frag = `#version 300 es
precision highp float;
out vec4 color;
const vec3 cameraPosition=vec3(0.,-6.34,3.16);

uniform float fur,milk,kind,blink;
in vec3 N,wp,local,tint;
float hash(vec3 p){p=fract(p*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
void main(){
 vec3 n=normalize(N),v=normalize(cameraPosition-wp);
 vec3 key=normalize(vec3(-.93,-.64,.91)),rim=normalize(vec3(-.55,1.,.71));
 vec3 base=tint;
 float fog=1.-abs(dot(n,v));
 float rnd=hash(floor(local*3400.))-.5;
 vec2 u=vec2(abs(local.x)-mix(.0225,.0254,milk), local.z-mix(.2782,.3031,milk))*1000.;
 float mask=(1.-smoothstep(10.,19.,length(u)))*smoothstep(.206,.223,-local.y-.038*(1.-milk));
 vec3 skin=mix(vec3(.371,.367,.37),vec3(.907,.895,.86),milk);
 if(kind==0.||kind==2.){
    float fill=mix(1.-smoothstep(.38,.57,base.r),1.,milk);
    base=mix(base,max(base,skin*.952),mask*fill*(kind==2.?.34+.48*blink:.78));
 }
 if(kind==2.)base=mix(base,skin,blink*.82);
 float L=dot(n,key);
 float spec=pow(max(0.,dot(n,normalize(key+v))),mix(23.,9.,fur));
 float bounce=.5-.5*n.z;
 float light=.5+.5*L;
 vec3 amb=vec3(.725,.748,.78)+.092*n.z+vec3(.17,.093,.032)*bounce*bounce;
 vec3 rgb=base*(amb+vec3(.358,.313,.24)*smoothstep(-.58,.96,L));
 float backlight=max(0.,dot(n,rim));
 rgb+=vec3(.97,.80,.60)*smoothstep(.05,1.,backlight)*(.24+.24*fur)*(.22+.78*fog);
 rgb+=vec3(1.,.95,.84)*spec*.043+vec3(.84,.91,.99)*pow(fog,3.)*.056;
 if(kind==0.)rgb+=rnd*.045;
 if(kind==1.){
    // Original iris and pupils, with softbox reflections and an animated eyelid.
    float r=length(u/vec2(11.,8.5));
    vec2 d=u;d.x*=sign(local.x);
    vec2 hi=(d-vec2(-3.,2.7))/vec2(1.24,1.63);
    float g=1.-smoothstep(.54,1.20,length(hi));
    vec3 iris=base*mix(vec3(1.31,1.36,1.29),vec3(1.57,1.54,1.42),milk);
    iris*=.97-.22*clamp(u.y*.12,-1.,1.);
    iris+=vec3(.048,.059,.082)*smoothstep(-1.,5.,u.y);
    iris+=vec3(.99,.99,.965)*g+.46*(1.-smoothstep(.35,.82,length(d-vec2(3.2,-2.4))));
    iris+=vec3(.135,.151,.20)*pow(max(0.,dot(n,normalize(key+v))),27.);
    float crease=u.y+1.38-.022*u.x*u.x-.062*u.x;
    float lid=min((1.-blink)*11.-crease,(1.-blink)*10.+crease);
    vec3 closed=skin*(.947+.10*dot(n,key)+rnd*.046);
    rgb=mix(closed,iris,smoothstep(-.44,.28,lid));
    rgb=mix(rgb,vec3(.193,.123,.10),smoothstep(.18,.88,blink)*(1.-smoothstep(.12,.64,abs(lid))));
 }
 if(kind==3.)rgb+=vec3(.108,.047,.048)+spec*.062;
 if(kind==4.)rgb=mix(rgb,vec3(.94,.922,.89),.49);
 if(kind==5.)rgb=mix(rgb,tint,.21);
 rgb=min(rgb,vec3(.844)+.161*(1.-exp(-max(vec3(0.),rgb-.844)*5.7)));
 rgb*=.72+.28*smoothstep(-.004,.028,wp.z);
 color=vec4(rgb,1.);
}`;

const read = (a, k, n) => new Float32Array(a, k, n);
function upload(gl, a, m) {
  const { name, n } = m;
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  function buffer(type, v) {
    gl.bindBuffer(type, gl.createBuffer());
    gl.bufferData(type, v, gl.STATIC_DRAW);
  }
  function input(idx, v, size, unit = false) {
    buffer(gl.ARRAY_BUFFER, v);
    gl.enableVertexAttribArray(idx);
    gl.vertexAttribPointer(
      idx,
      size,
      v instanceof Uint8Array ? gl.UNSIGNED_BYTE : gl.FLOAT,
      unit,
      0,
      0,
    );
  }
  const xyz = read(a, m.p, n * 3),
    normal = read(a, m.norm, n * 3),
    rgb = new Uint8Array(a, m.c, n * 3);
  const wrap = !!m.fur,
    j = m.j === undefined ? null : new Uint8Array(a, m.j, n * 4),
    w = j && new Uint8Array(a, m.w, n * 4);
  const grow = (data, width) => {
    if (!wrap) return data;
    const o = new data.constructor(data.length * 3);
    for (let i = 0; i < n; i++)
      for (let k = 0; k < width; k++)
        o[3 * i * width + k] =
          o[(3 * i + 1) * width + k] =
          o[(3 * i + 2) * width + k] =
            data[i * width + k];
    return o;
  };
  const p = grow(xyz, 3);
  if (wrap) {
    const tip = read(a, m.tip, n * 3);
    for (let i = 0; i < n; i++) {
      const d = i * 9,
        k = i * 3;
      const h = 0.00088 + 0.00042 * (((i * 5189) % 1021) / 1021);
      let ax = Math.sin(i * 43) * h,
        ay = Math.cos(i * 47) * h,
        az = Math.sin(i * 27) * h;
      p[d] -= ax;
      p[d + 1] -= ay;
      p[d + 2] -= az;
      p[d + 3] += ax;
      p[d + 4] += ay;
      p[d + 5] += az;
      for (let c = 0; c < 3; c++) p[d + 6 + c] = tip[k + c];
    }
  }

  input(0, p, 3);
  input(1, grow(normal, 3), 3);
  input(2, grow(rgb, 3), 3, true);
  input(3, grow(j, 4), 4);
  input(4, grow(w, 4), 4, true);
  if (!wrap) buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(a, m.i, m.l));
  gl.bindVertexArray(null);
  const kind = /eye|Eye/.test(name)
    ? 1
    : /Lid|Lacrimal/.test(name)
      ? 2
      : /[nN]ose/.test(name)
        ? 3
        : /Whiskers|vibrissae/.test(name)
          ? 4
          : 0;
  return { vao, kind, fur: +wrap, n: wrap ? n * 3 : m.l };
}
function outfit(gl, id, data) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vert],
    [gl.FRAGMENT_SHADER, frag],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const loc = (name) => gl.getUniformLocation(program, name);
  const bones = loc('bones[0]'),
    blink = loc('blink'),
    fur = loc('fur'),
    kind = loc('kind');
  gl.uniform1f(loc('milk'), +(id === 'y'));
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(0, 0, 0, 0);
  const draws = meshes[id].map((m) => upload(gl, data, m));
  if (gl.getError() !== gl.NO_ERROR) throw Error('Cannot allocate cat buffers');
  return (d, t) => {
    // Translate the actor's tile with CSS. Only the relative pose belongs here.
    const relative = { ...d, x: 0, y: 0 };
    relative.foot = d.pads.map(({ x, y, yaw, z, f }, j) =>
      trackFoot(id, j, relative, x - d.x, d.y - y, yaw, z, f),
    );
    const { packed } = pose(id, t, relative);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.uniformMatrix4fv(bones, false, packed, 0, packed.length - 1);
    gl.uniform1f(blink, packed[packed.length - 1]);
    for (const part of draws) {
      gl.uniform1f(kind, part.kind);
      gl.uniform1f(fur, part.fur);
      gl.bindVertexArray(part.vao);
      if (part.fur) gl.drawArrays(gl.TRIANGLES, 0, part.n);
      else gl.drawElements(gl.TRIANGLES, part.n, gl.UNSIGNED_INT, 0);
    }
  };
}

export async function models(canvases, onLoss) {
  const contexts = canvases.map((c) =>
    c.getContext('webgl2', {
      alpha: true,
      antialias: true,
      powerPreference: 'low-power',
      depth: true,
    }),
  );
  if (contexts.some((c) => !c) || !window.DecompressionStream) throw Error('No 3D support');
  const draw = await Promise.all(
    ['x', 'y'].map(async (id, i) => {
      const url = new URL('./' + id + '.bin', import.meta.url);
      // A slow connection can keep playing the preview for the entire download.
      async function get() {
        const res = await fetch(url, { signal: AbortSignal.timeout?.(50000) });
        if (!res.ok) throw Error(id + ' model: HTTP ' + res.status);
        const data = await res.arrayBuffer();
        const magic = new Uint8Array(data, 0, 2);
        if (magic[0] !== 31 || magic[1] !== 139) return data;
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Response(stream).arrayBuffer();
      }
      const buffer = await get().catch(async (err) => {
        console.warn('Retrying cat model ' + id, err);
        return get();
      });
      return outfit(contexts[i], id, buffer);
    }),
  );
  canvases.forEach((c) => c.addEventListener('webglcontextlost', onLoss, { once: true }));
  return draw;
}
