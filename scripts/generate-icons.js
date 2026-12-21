const fs = require("node:fs");
const path = require("node:path");
const { Resvg } = require("@resvg/resvg-js");

const root = path.join(__dirname, "..");
const assetsDir = path.join(root, "assets");
const svg = fs.readFileSync(path.join(assetsDir, "icon.svg"), "utf8");

function renderPng(size) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: size },
    background: "rgba(0,0,0,0)",
  });
  return Buffer.from(resvg.render().asPng());
}

// Build a standard multi-size PNG-compressed Windows ICO container.
function buildIco(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  for (let i = 0; i < count; i++) {
    const { size, data } = entries[i];
    const base = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, base);
    dir.writeUInt8(size >= 256 ? 0 : size, base + 1);
    dir.writeUInt8(0, base + 2); // palette
    dir.writeUInt8(0, base + 3); // reserved
    dir.writeUInt16LE(1, base + 4); // planes
    dir.writeUInt16LE(32, base + 6); // bpp
    dir.writeUInt32LE(data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += data.length;
  }
  return Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
}

const icon512 = renderPng(512);
const tray32 = renderPng(32);
const icoEntries = [16, 32, 48, 64, 128, 256].map((size) => ({
  size,
  data: renderPng(size),
}));

fs.writeFileSync(path.join(assetsDir, "icon.png"), icon512);
fs.writeFileSync(path.join(assetsDir, "tray.png"), tray32);
fs.writeFileSync(path.join(assetsDir, "icon.ico"), buildIco(icoEntries));
console.log("Generated assets/icon.png, assets/tray.png, assets/icon.ico");
