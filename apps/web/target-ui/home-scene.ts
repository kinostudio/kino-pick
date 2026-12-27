// 首頁主視覺的照片，全部由程式畫出，不使用任何客戶照片（手冊 8.2）。
type Ctx = CanvasRenderingContext2D;

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function linear(
  c: Ctx,
  [x0, y0, x1, y1]: [number, number, number, number],
  ...stops: string[]
) {
  const gradient = c.createLinearGradient(x0, y0, x1, y1);
  stops.forEach((stop, i) =>
    gradient.addColorStop(i / (stops.length - 1), stop),
  );
  return gradient;
}

function ellipse(c: Ctx, x: number, y: number, rx: number, ry: number) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, 7);
  c.fill();
}

function shape(c: Ctx, path: string, color: string) {
  c.fillStyle = color;
  c.fill(new Path2D(path));
}

/** 站著的兩個人，(x, y) 是腳底，h 是身高。 */
function couple(c: Ctx, x: number, y: number, h: number) {
  const body = '#1d1c22';
  c.save();
  c.translate(x, y);
  c.scale(h, h);
  c.fillStyle = body;
  c.fillRect(-0.128, -0.9, 0.054, 0.06);
  c.fillRect(0.104, -0.81, 0.036, 0.06);
  ellipse(c, -0.1, -0.93, 0.055, 0.068);
  shape(
    c,
    'M-.13 -.87C-.24 -.84 -.25 -.8 -.25 -.7L-.24 -.42L-.2 -.42L-.19 0L-.11 0L-.095 -.38L-.08 0L0 0L.005 -.7C0 -.82 -.04 -.85 -.07 -.87Z',
    body,
  );
  ellipse(c, 0.125, -0.83, 0.052, 0.064);
  ellipse(c, 0.165, -0.85, 0.034, 0.034);
  c.lineWidth = 0.045;
  c.lineCap = 'round';
  c.strokeStyle = body;
  c.stroke(new Path2D('M-.03 -.74Q.03 -.5 .08 -.52'));
  shape(
    c,
    'M.1 -.77C.05 -.74 .06 -.6 .08 -.52C.04 -.3 -.02 -.12 -.06 0L.46 0C.34 -.1 .24 -.3 .18 -.52C.21 -.64 .2 -.74 .15 -.77Z',
    '#e8dcd2',
  );
  c.restore();
}

/** 修圖前才有的路人。 */
function passerby(c: Ctx, x: number, y: number, h: number) {
  c.save();
  c.translate(x, y);
  c.scale(h, h);
  c.fillStyle = '#3a3f4a';
  ellipse(c, 0, -0.92, 0.06, 0.075);
  c.fillRect(-0.03, -0.88, 0.06, 0.08);
  shape(c, 'M-.1 -.82Q0 -.87 .1 -.82L.13 -.42L-.12 -.42Z', '#b4473a');
  c.strokeStyle = '#b4473a';
  c.lineWidth = 0.05;
  c.lineCap = 'round';
  c.stroke(new Path2D('M.09 -.78L.17 -.6L.1 -.84'));
  shape(
    c,
    'M-.12 -.43L.13 -.43L.17 0L.08 0L.01 -.32L-.08 0L-.17 0Z',
    '#2c3344',
  );
  c.restore();
}

function seaside(c: Ctx, w: number, h: number, k: number) {
  const next = random(11);
  c.fillStyle = linear(c, [0, 0, 0, h * 0.6], '#6f8fae', '#c9b7b0', '#f2cfa2');
  c.fillRect(0, 0, w, h);
  const sun = w * (0.66 + k * 0.02);
  for (let i = 0; i < 9; i++) {
    c.fillStyle = `rgba(255,236,220,${0.05 + next() * 0.1})`;
    const x = w * next();
    const y = h * (0.08 + next() * 0.3);
    ellipse(c, x, y, w * (0.1 + next() * 0.2), h * 0.018);
  }
  const glow = c.createRadialGradient(
    sun,
    h * 0.47,
    0,
    sun,
    h * 0.47,
    h * 0.75,
  );
  glow.addColorStop(0, 'rgba(255,226,170,.95)');
  glow.addColorStop(0.4, 'rgba(255,226,170,.33)');
  glow.addColorStop(1, 'rgba(255,226,170,0)');
  c.fillStyle = glow;
  c.fillRect(0, 0, w, h);
  c.fillStyle = '#fff6df';
  ellipse(c, sun, h * 0.47, h * 0.05, h * 0.05);
  c.fillStyle = linear(
    c,
    [0, h * 0.56, 0, h * 0.88],
    '#b99a86',
    '#57707f',
    '#33495a',
  );
  c.fillRect(0, h * 0.56, w, h * 0.44);
  for (let i = 0; i < 150; i++) {
    const t = next() ** 1.5;
    const spread = w * (0.02 + t * 0.17);
    c.fillStyle = `rgba(255,238,205,${0.75 * (1 - t) + 0.1})`;
    const x = sun + (next() - 0.5) * spread * 2;
    c.fillRect(
      x,
      h * (0.565 + t * 0.27),
      w * (0.006 + next() * 0.03),
      Math.max(1, h * 0.004 * (1 + t)),
    );
  }
  c.fillStyle = '#e9ddd0';
  c.beginPath();
  c.moveTo(0, h * 0.83);
  c.bezierCurveTo(w * 0.3, h * 0.78, w * 0.6, h * 0.9, w, h * 0.82);
  c.lineTo(w, h);
  c.lineTo(0, h);
  c.fill();
  c.fillStyle = linear(c, [0, h * 0.8, 0, h], '#8a7667', '#4d4038');
  c.beginPath();
  c.moveTo(0, h * 0.85);
  c.bezierCurveTo(w * 0.3, h * 0.8, w * 0.6, h * 0.92, w, h * 0.84);
  c.lineTo(w, h);
  c.lineTo(0, h);
  c.fill();
  couple(c, w * (0.36 + k * 0.035), h * 0.91, h * 0.46);
}

function wash(
  c: Ctx,
  operation: GlobalCompositeOperation,
  alpha: number,
  style: string | CanvasGradient,
) {
  c.globalCompositeOperation = operation;
  c.globalAlpha = alpha;
  c.fillStyle = style;
  c.fillRect(0, 0, c.canvas.width, c.canvas.height);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';
}

/** 畫出「修圖前」與「修圖完成」兩張。k 控制人物位置。 */
export function paintScene(
  before: HTMLCanvasElement,
  after: HTMLCanvasElement,
  width: number,
  height: number,
  narrow: boolean,
) {
  for (const canvas of [before, after]) {
    canvas.width = width;
    canvas.height = height;
    const c = canvas.getContext('2d');
    if (!c) return;
    seaside(c, width, height, narrow ? 1.5 : 7);
    const full: [number, number, number, number] = [0, 0, width, height];
    if (canvas === before) {
      passerby(
        c,
        width * (narrow ? 0.86 : 0.905),
        height * 0.885,
        height * 0.25,
      );
      wash(c, 'saturation', 0.72, '#808080');
      wash(c, 'source-over', 0.42, '#75787a');
    } else {
      wash(c, 'color', 0.55, linear(c, full, '#2c4a8c', '#6f87bd', '#f0b48c'));
      wash(
        c,
        'multiply',
        0.45,
        linear(c, full, '#7c93c9', '#a9b6d8', '#c9a9a0'),
      );
    }
  }
}

/** 手繪圈的路徑（viewBox 0 0 100 100）。 */
export function ringPath(seed: number) {
  const start = -2.1 + random(seed + 9)() * 0.4;
  let path = '';
  for (let j = 0; j <= 40; j++) {
    const q = j / 40;
    const a = start + q * 7;
    const x = 50 + Math.cos(a) * (43 + q * 4 + Math.sin(a * 2 + seed) * 1.4);
    const y = 50 + Math.sin(a) * (42 + q * 4 + Math.cos(a * 3 + seed) * 1.5);
    path += (j ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
  }
  return path;
}
