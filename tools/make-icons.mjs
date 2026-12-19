import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, "..");

function logoSvg(size, { maskable = false } = {}) {
  const pad = maskable ? size * 0.12 : 0;
  const inner = size - pad * 2;
  const tile = inner * (maskable ? 0.78 : 0.88);
  const bx = pad + (inner - tile) / 2;
  const by = pad + (inner - tile) / 2;
  const scale = tile / 24;
  const dots = Array.from({ length: 7 }, (_, r) =>
    Array.from({ length: 7 }, (_, c) => {
      const x = (c + 0.5) * (size / 7);
      const y = (r + 0.5) * (size / 7);
      return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${(size * 0.0035).toFixed(2)}" fill="#4ade80" opacity="0.16"/>`;
    }).join("")
  ).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <radialGradient id="bg" cx="50%" cy="30%" r="85%">
      <stop offset="0%" stop-color="#13211a"/>
      <stop offset="100%" stop-color="#0b1015"/>
    </radialGradient>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#182a20"/>
      <stop offset="100%" stop-color="#0c130f"/>
    </linearGradient>
    <linearGradient id="mark" x1="6" y1="6" x2="30" y2="30" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#d1fae5"/>
      <stop offset="45%" stop-color="#4ade80"/>
      <stop offset="100%" stop-color="#22c55e"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#bg)"/>
  ${dots}
  <g transform="translate(${bx} ${by}) scale(${scale}) scale(${24 / 36})">
    <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="4" fill="url(#tile)" stroke="#4ade80" stroke-opacity="0.45" stroke-width="1.5"/>
    <g transform="translate(6 6)">
      <path d="M17.7 7.55A7.25 7.25 0 1 0 17.7 16.45" stroke="url(#mark)" stroke-width="3.1" stroke-linecap="round" fill="none"/>
      <path d="M12.4 12H18.6" stroke="url(#mark)" stroke-width="3.1" stroke-linecap="round" fill="none"/>
      <circle cx="12" cy="12" r="1.35" fill="#0b120e" stroke="#d1fae5" stroke-width="1.1"/>
    </g>
  </g>
</svg>`;
}

async function writePng(file, size, opts) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(Buffer.from(logoSvg(size, opts))).png().toFile(file);
  console.log("wrote", path.relative(root, file));
}

await writePng(path.join(root, "public/icons/icon-192.png"), 192);
await writePng(path.join(root, "public/icons/icon-512.png"), 512);
await writePng(path.join(root, "public/icons/icon-maskable-512.png"), 512, { maskable: true });
await writePng(path.join(root, "app/apple-icon.png"), 180);
await writePng(path.join(root, "app/icon.png"), 64);
await writePng(path.join(root, "build/icon.png"), 1024);
