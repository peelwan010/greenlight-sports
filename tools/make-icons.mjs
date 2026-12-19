import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, "..");

function logoSvg(size, { maskable = false } = {}) {
  const pad = maskable ? size * 0.2 : 0;
  const inner = size - pad * 2;
  const badge = inner * 0.62;
  const bx = pad + (inner - badge) / 2;
  const by = pad + (inner - badge) / 2;
  const scale = badge / 24;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <radialGradient id="bg" cx="50%" cy="35%" r="80%">
      <stop offset="0%" stop-color="#16201b"/>
      <stop offset="100%" stop-color="#0e1116"/>
    </radialGradient>
  </defs>
  <rect width="${size}" height="${size}" fill="url(#bg)"/>
  <g transform="translate(${bx} ${by}) scale(${scale})">
    <rect width="24" height="24" rx="5.5" fill="#4ade80"/>
    <circle cx="6" cy="17" r="2.6" fill="#0c1210"/>
    <circle cx="17.5" cy="6.5" r="2.6" fill="#0c1210"/>
    <path d="M8.2 15.2C10.5 11 13.2 9.2 15.5 8.2" stroke="#0c1210" stroke-width="2.1" stroke-linecap="round" fill="none"/>
    <path d="M11.4 6.2h8.4v8.4" stroke="#0c1210" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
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
