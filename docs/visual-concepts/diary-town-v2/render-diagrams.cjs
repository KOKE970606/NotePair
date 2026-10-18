// Render the two editable SVG explanation diagrams into portable PNGs.
// Requires Node.js and sharp; set NODE_PATH if sharp is installed outside this repo.
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

async function render(name) {
  const root = __dirname;
  const source = path.join(root, `${name}.svg`);
  let svg = fs.readFileSync(source, 'utf8');
  svg = svg.replace(/\s+xlink:href="[^"]*"/g, '');
  svg = svg.replace(/href="([^"]+\.png)"/g, (_, file) => {
    const image = fs.readFileSync(path.join(root, file));
    return `href="data:image/png;base64,${image.toString('base64')}"`;
  });
  const output = path.join(root, `${name}.png`);
  await sharp(Buffer.from(svg)).png().toFile(output);
  process.stdout.write(`${output}\n`);
}

Promise.all([
  render('01-界面分区与点击'),
  render('02-状态交互图'),
  render('03-连续纸页与归档卡'),
  render('04-首批美术分层总览'),
]).catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
