// Original two-ink event posters, drawn at the size the browser displays.
const palette = {
  paper: '#e9e8df',
  ink: '#182623',
  label: '#a7d7df',
  green: '#d8e4c0',
  teal: '#9fc7c9',
  red: '#da4f46',
};
function record(c, w, h, phase = 0) {
  c.fillStyle = palette.label;
  c.fillRect(0, 0, w, h);
  const r = h * 0.73,
    x = w * 0.84,
    y = h * 0.65;
  const disc = c.createRadialGradient(x - r * 0.35, y - r * 0.6, 1, x, y, r);
  disc.addColorStop(0, '#39433c');
  disc.addColorStop(0.52, '#252a27');
  disc.addColorStop(1, '#111b1a');
  c.fillStyle = disc;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
  for (let i = 0; i < 146; i++) {
    const rr = r * (0.315 + i * 0.0046);
    c.lineWidth = r * 0.0017;
    c.strokeStyle = i % 4 === 0 ? '#53635c' : '#38453f';
    c.beginPath();
    c.arc(x, y, rr, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = 'rgba(187,201,186,.35)';
    c.beginPath();
    c.arc(x, y, rr, -2.49 + phase, -2.12 + phase);
    c.stroke();
    c.strokeStyle = 'rgba(147,172,159,.26)';
    c.beginPath();
    c.arc(x, y, rr, 0.62 + phase, 0.99 + phase);
    c.stroke();
  }
  c.fillStyle = palette.paper;
  c.beginPath();
  c.arc(x, y, r * 0.304, 0, Math.PI * 2);
  c.fill();
  c.textAlign = 'center';
  c.fillStyle = palette.ink;
  c.font = 'bold ' + r * 0.11 + 'px Archivo';
  c.fillText('A', x, y - r * 0.08);
  c.beginPath();
  c.arc(x, y, r * 0.022, 0, 7);
  c.fill();
  c.lineWidth = 1;
  c.strokeStyle = palette.ink;
  for (let i = 0; i < 5; i++) {
    c.beginPath();
    c.moveTo(x - r * 0.1, y + r * (0.09 + i * 0.014));
    c.lineTo(x + r * 0.1, y + r * (0.09 + i * 0.014));
    c.stroke();
  }
  c.textAlign = 'left';
  c.fillStyle = palette.ink;
  for (let j = 0; j < 5; j++)
    c.fillRect(w * 0.045 + j * h * 0.024, h * 0.066, h * 0.012, h * (0.09 - j * 0.011));
  if (w / h < 1.4) return;
  c.font = '850 ' + Math.min(h * 0.19, w * 0.125, (x - r - w * 0.07) / 3.2) + 'px Archivo';
  c.letterSpacing = '-3px';
  c.fillText('SIDE A', w * 0.041, h * 0.67);
  c.fillText('SIDE B', w * 0.041, h * 0.85);
  c.letterSpacing = '0px';
}
function press(c, w, h) {
  c.fillStyle = palette.paper;
  c.fillRect(0, 0, w, h);
  const x = w * 0.04,
    y = h * 0.07;
  c.fillStyle = palette.ink;
  c.font = '900 ' + Math.min(h * 0.32, w * 0.26) + 'px Archivo';
  c.fillText('PRESS', x, y + h * 0.31);
  c.fillStyle = palette.red;
  c.font = '900 ' + Math.min(h * 0.25, w * 0.22) + 'px Archivo';
  c.fillText('PRESS', w * 0.18, y + h * 0.5);
  for (let j = 0; j < 9; j++) {
    const dx = j * w * 0.042;
    c.strokeStyle = palette.ink;
    c.lineWidth = h * 0.012;
    c.beginPath();
    c.moveTo(w * 0.04 + dx, h);
    c.lineTo(w * 0.3 + dx, h * 0.58);
    c.lineTo(w * 0.62 + dx, h * 0.64);
    c.lineTo(w * 0.36 + dx, h * 1.04);
    c.stroke();
  }
}
function film(c, w, h) {
  c.fillStyle = palette.ink;
  c.fillRect(0, 0, w, h);
  c.fillStyle = palette.teal;
  const r = Math.min(w, h) * 0.25;
  for (let j = 0; j < 5; j++) {
    const x = w * 0.07 + j * w * 0.22,
      y = h * 0.48;
    c.beginPath();
    c.ellipse(x, y, r * 0.63, r, 0, 0, 7);
    c.fill();
    c.fillStyle = palette.ink;
    c.beginPath();
    c.ellipse(x + w * 0.033, y, r * 0.46, r * 0.82, 0, 0, 7);
    c.fill();
    c.fillStyle = palette.teal;
  }
  for (let x = 0; x < w; x += Math.max(9, w * 0.072)) {
    c.fillRect(x, h * 0.07, w * 0.031, h * 0.045);
    c.fillRect(x, h * 0.885, w * 0.031, h * 0.045);
  }
}
function paper(c, w, h) {
  c.fillStyle = palette.green;
  c.fillRect(0, 0, w, h);
  for (let i = 0; i < 8; i++) {
    c.fillStyle = i % 2 === 0 ? palette.ink : palette.paper;
    c.beginPath();
    const x = w * (-0.08 + 0.15 * i);
    c.moveTo(x, h * 0.76);
    c.lineTo(x + w * 0.31, h * 0.18);
    c.lineTo(x + w * 0.37, h * 0.24);
    c.lineTo(x + w * 0.14, h * 0.86);
    c.closePath();
    c.fill();
  }
}
const painters = { record, press, film, paper };
let grainTile;
function paperGrain() {
  if (grainTile) return grainTile;
  grainTile = document.createElement('canvas');
  grainTile.width = 128;
  grainTile.height = 128;
  const g = grainTile.getContext('2d');
  let seed = 77;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 1100; i++) {
    g.fillStyle = i % 2 ? 'rgba(250,250,240,.13)' : 'rgba(25,35,29,.09)';
    g.fillRect(rand() * 128, rand() * 128, rand() * 1.4 + 0.3, rand() * 1.1 + 0.3);
  }
  return grainTile;
}
function paint(canvas, phase = 0) {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const d = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(box.width * d)) canvas.width = Math.round(box.width * d);
  if (canvas.height !== Math.round(box.height * d)) canvas.height = Math.round(box.height * d);
  const c = canvas.getContext('2d');
  c.setTransform(d, 0, 0, d, 0, 0);
  c.textAlign = 'left';
  const w = box.width,
    h = box.height;
  (painters[canvas.dataset.art] || paper)(c, w, h, phase);
  c.fillStyle = c.createPattern(paperGrain(), 'repeat');
  c.fillRect(0, 0, w, h);
}
let observer;
export async function drawArt() {
  await document.fonts.ready;
  observer?.disconnect();
  observer = new ResizeObserver((entries) => entries.forEach((entry) => paint(entry.target)));
  document.querySelectorAll('.poster').forEach((poster) => {
    const canvas = poster.querySelector('canvas');
    const image = poster.querySelector('img');
    if (!canvas) return;
    const fallback = () => {
      if (image) image.hidden = true;
      paint(canvas);
      observer.observe(canvas);
    };
    if (!image || (image.complete && !image.naturalWidth)) {
      fallback();
      return;
    }
    if (!image.complete) image.addEventListener('error', fallback, { once: true });
  });
}
