// 焊渣上的热气：一缕烟用着色器画，火星用二维画布画，余热忽明忽暗由 onLevel 交给页面。
const SMOKE = `
precision highp float;
uniform vec2 size, from;
uniform float time, level, scale, ball;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + 17.; a *= .5; } return v; }
float strand(vec2 p, float seed, float lean) {
  float h = max(p.y, 0.);
  float sway = (fbm(vec2(h * 3.2 - time * .34, seed)) - .48) * (.015 + .62 * h) + lean * h;
  float fold = (fbm(vec2(h * 11. - time * .9, seed + 5.)) - .48) * .16 * h;
  float width = .006 + .075 * h;
  float off = (p.x - sway - fold) / width;
  float body = exp(-off * off) + .55 * exp(-pow((off - 1.6 - 2. * fold / width * .1) / .5, 2.));
  float gaps = smoothstep(.16, .58, fbm(vec2(p.x * 13. + seed, h * 7. - time * .8)));
  return body * gaps * smoothstep(0., .02, p.y) * exp(-h * 1.5) / (1. + h * 2.2);
}
void main() {
  vec2 p = vec2(gl_FragCoord.x - from.x, gl_FragCoord.y - from.y) / scale;
  float thick = strand(p, 3.1, .10) + .7 * strand(p - vec2(.052, -.035), 9.7, .02) + .5 * strand(p + vec2(.058, .03), 21.3, .16);
  // 烟从焊渣背后升起，焊渣本身挡住它。
  thick *= smoothstep(ball * .97, ball * 1.04, length(p));
  float near = exp(-max(p.y, 0.) * 9.);
  vec3 tint = mix(vec3(.80, .84, .90), vec3(1., .66, .42), near * level);
  float alpha = clamp(thick * .95, 0., .72);
  gl_FragColor = vec4(tint * alpha, alpha);
}`;
const CORNERS = 'attribute vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }';
// 焊渣在画面里的位置和大小，按画面宽度算；横竖两套画面各一份。
const BEAD = { wide: { x: .7605, y: .1585, r: .0612, floor: .206 }, tall: { x: .638, y: .808, r: .080, floor: .882 } };

function smokeProgram(gl) {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, CORNERS], [gl.FRAGMENT_SHADER, SMOKE]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, 'at');
  gl.vertexAttribPointer(gl.getAttribLocation(program, 'at'), 2, gl.FLOAT, false, 0, 0);
  return program;
}

export function startHeat(canvas, tall) {
  const view = canvas.getContext('2d');
  const smoke = document.createElement('canvas');
  const gl = smoke.getContext('webgl', { premultipliedAlpha: true, alpha: true });
  const program = gl && smokeProgram(gl);
  const uniform = (name) => gl.getUniformLocation(program, name);
  const sparks = [];
  const heat = { onLevel() {}, start, stop };
  let frame = 0;
  let began = 0;
  let last = 0;

  const flicker = (t) => {
    const slow = .5 + .5 * Math.sin(t * 1.7 + Math.sin(t * .6) * 2);
    const quick = .5 + .5 * Math.sin(t * 9.1) * Math.sin(t * 6.3 + 1);
    return .30 + .55 * slow + .15 * quick;
  };

  function fit() {
    const ratio = Math.min(devicePixelRatio, 2);
    const [width, height] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
    if (canvas.width === width && canvas.height === height) return;
    Object.assign(canvas, { width, height });
    Object.assign(smoke, { width: Math.round(width / 2), height: Math.round(height / 2) });
  }

  function drawSmoke(t, level, bead) {
    if (!program) return;
    const { width, height } = smoke;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(uniform('from'), bead.x * width, height - bead.y * width);
    const scale = width * (tall.matches ? .62 : .42);
    gl.uniform1f(uniform('scale'), scale);
    gl.uniform1f(uniform('ball'), (bead.r * width) / scale);
    gl.uniform1f(uniform('time'), t);
    gl.uniform1f(uniform('level'), level);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    view.globalAlpha = Math.min(1, t / 2);
    view.drawImage(smoke, 0, 0, canvas.width, canvas.height);
    view.globalAlpha = 1;
  }

  function throwSpark(bead) {
    const turn = Math.random() * Math.PI * 2;
    const speed = bead.r * (.5 + Math.random() * 1.3);
    sparks.push({
      x: bead.x + Math.cos(turn) * bead.r * 1.25, y: bead.floor + Math.sin(turn) * bead.r * .5,
      vx: Math.cos(turn) * speed, vy: -bead.r * (1.1 + Math.random() * 2.2),
      age: 0, life: .5 + Math.random() * .9, size: .0008 + Math.random() * .0009,
    });
  }

  function drawSparks(step, bead) {
    const wide = canvas.width;
    view.globalCompositeOperation = 'lighter';
    view.lineCap = 'round';
    for (let i = sparks.length - 1; i >= 0; i -= 1) {
      const spark = sparks[i];
      spark.age += step;
      if (spark.age > spark.life) { sparks.splice(i, 1); continue; }
      spark.vy += bead.r * 3.1 * step;
      spark.x += spark.vx * step;
      spark.y += spark.vy * step;
      const rest = 1 - spark.age / spark.life;
      const tail = [(spark.x - spark.vx * .035) * wide, (spark.y - spark.vy * .035) * wide];
      for (const [width, color] of [[7, `rgb(255 90 10 / ${.22 * rest})`], [2, `rgb(255 ${Math.round(120 + 110 * rest)} ${Math.round(30 + 120 * rest)} / ${rest})`]]) {
        view.lineWidth = spark.size * wide * width * .7;
        view.strokeStyle = color;
        view.beginPath();
        view.moveTo(...tail);
        view.lineTo(spark.x * wide, spark.y * wide);
        view.stroke();
      }
    }
    view.globalCompositeOperation = 'source-over';
  }

  function tick(now) {
    began ||= now;
    const t = (now - began) / 1000;
    const step = Math.min(.05, (now - last) / 1000);
    last = now;
    const bead = BEAD[tall.matches ? 'tall' : 'wide'];
    // 刚停下来时和影片最后一帧一样亮，过两秒才开始明暗起伏。
    const level = 1 - (1 - flicker(t)) * Math.min(1, Math.max(0, t - 1.4) / 1.5);
    heat.onLevel(level);
    fit();
    view.clearRect(0, 0, canvas.width, canvas.height);
    drawSmoke(t, level, bead);
    if (Math.random() < step * (1.2 + 5 * level * level)) throwSpark(bead);
    drawSparks(step, bead);
    frame = requestAnimationFrame(tick);
  }

  function start() {
    if (frame) return;
    began = 0;
    last = performance.now();
    canvas.classList.add('on');
    frame = requestAnimationFrame(tick);
  }

  function stop() {
    cancelAnimationFrame(frame);
    frame = 0;
    canvas.classList.remove('on');
  }

  return heat;
}
