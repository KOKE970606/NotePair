const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  TRAY_COLORS,
  TRAY_ICONS,
  createTrayStore,
  resolveDeviceFingerprint,
  planCapacity,
  sanitizeItem,
} = require('./tray-store.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-tray-store-'));
}

function item(key, name) {
  return { key, parsePath: `C:\\Desktop\\${name}.lnk`, name, isVirtual: false };
}

test('本机指纹：写下来就不变，沿用计数器的标识，两台电脑不混', () => {
  const fresh = tempDir();
  const made = resolveDeviceFingerprint(fresh, { machineId: 'machine-a' });
  assert.match(made, /^[a-f0-9]{24}$/);
  assert.equal(resolveDeviceFingerprint(fresh, { machineId: 'machine-b' }), made);
  const saved = JSON.parse(fs.readFileSync(path.join(fresh, 'tray-device.json'), 'utf8'));
  assert.equal(saved.fingerprint, made);

  const fromKeys = tempDir();
  fs.writeFileSync(path.join(fromKeys, 'keycount.json'), JSON.stringify({ device: 'pc-abcdef012345' }));
  fs.writeFileSync(path.join(fromKeys, 'tray-device.json'), JSON.stringify({ fingerprint: 'NO' }));
  assert.equal(resolveDeviceFingerprint(fromKeys, { machineId: 'ignored' }), 'pc-abcdef012345');

  const kept = tempDir();
  fs.writeFileSync(path.join(kept, 'tray-device.json'), JSON.stringify({ fingerprint: 'kept-finger-01' }));
  fs.writeFileSync(path.join(kept, 'keycount.json'), JSON.stringify({ device: 'pc-zzzzzzzzzzzz' }));
  assert.equal(resolveDeviceFingerprint(kept, { machineId: 'other' }), 'kept-finger-01');

  const shared = tempDir();
  const left = createTrayStore({ userDataDir: shared, fingerprint: 'finger-aaa1' });
  const right = createTrayStore({ userDataDir: shared, fingerprint: 'finger-bbb2' });
  left.createBox({ title: '甲盒', icon: 'work' });
  assert.equal(right.listBoxes().length, 0);
  assert.equal(createTrayStore({ userDataDir: shared, fingerprint: 'finger-aaa1' }).listBoxes()[0].title, '甲盒');
  assert.equal(left.listBoxes().length, 1);
  assert.ok(fs.existsSync(path.join(shared, 'desktop-tray', 'finger-aaa1.json')));
  assert.equal(fs.existsSync(path.join(shared, 'desktop-tray', 'finger-bbb2.json')), false);
});

test('同名可以并存；不认识的颜色和图标落到白名单；盒子不能套盒子', () => {
  const store = createTrayStore({ userDataDir: tempDir(), fingerprint: 'finger-box01' });
  const first = store.createBox({ title: '工作盒子', icon: 'work', color: 'butter' });
  const second = store.createBox({ title: '工作盒子', icon: 'game', color: 'mint' });
  assert.equal(first.ok && second.ok, true);
  assert.equal(first.box.title, second.box.title);
  assert.notEqual(first.box.id, second.box.id);
  assert.equal(store.listBoxes().length, 2);

  const fallback = store.createBox({ icon: 'nope', color: 'rainbow' });
  assert.equal(fallback.box.icon, 'work');
  assert.equal(fallback.box.color, 'butter');
  assert.equal(fallback.box.title, '办公盒子');
  assert.ok(TRAY_ICONS.includes(fallback.box.icon));
  assert.ok(TRAY_COLORS.includes(fallback.box.color));
  assert.equal(store.createBox({ title: '极客盒', icon: 'code', color: 'obsidian' }).box.color, 'obsidian');
  assert.equal(store.createBox({ title: '极简盒', icon: 'work', color: 'frost' }).box.color, 'frost');
  assert.equal(TRAY_COLORS.length, 10);
  assert.equal(store.updateBox(fallback.box.id, { title: '这是一个超过十字的标题' }).reason, 'title');
  assert.equal(store.getBox(fallback.box.id).title, '办公盒子');

  const nested = store.putItem(first.box.id, { key: 'nested', parsePath: 'C:\\a.lnk', name: 'a', items: [] });
  assert.deepEqual(nested, { ok: false, reason: 'nested' });
  assert.equal(store.getBox(first.box.id).items.length, 0);
  assert.equal(sanitizeItem({ key: 'k', parsePath: 'C:\\a.lnk', name: 'a', items: [{ key: 'in' }] }).reason, 'nested');

  const listed = store.listBoxes();
  listed[0].title = '改了副本';
  assert.equal(store.getBox(listed[0].id).title, '工作盒子');
});

test('格位装得下才许缩小：五个图标改窄变成 2×3，写死 2×2 会被拒绝，放满了自动加一行', () => {
  const store = createTrayStore({ userDataDir: tempDir(), fingerprint: 'finger-grid1' });
  const created = store.createBox({ title: '工作盒子', icon: 'work', cols: 3, rows: 2 });
  const id = created.box.id;
  for (let i = 0; i < 5; i += 1) {
    const put = store.putItem(id, item(`k${i}`, `图标${i}`));
    assert.equal(put.ok, true);
  }
  let box = store.getBox(id);
  assert.equal(box.cols * box.rows >= box.items.length, true);
  assert.deepEqual([box.cols, box.rows], [3, 2]);

  const narrowed = store.updateBox(id, { cols: 2 });
  assert.equal(narrowed.ok, true);
  assert.deepEqual([narrowed.box.cols, narrowed.box.rows], [2, 3]);
  assert.deepEqual(planCapacity({ cols: 3, rows: 2 }, { cols: 2 }, 5), { cols: 2, rows: 3 });

  const forced = store.updateBox(id, { cols: 2, rows: 2 });
  assert.deepEqual(forced, { ok: false, reason: 'capacity', minSlots: 5 });
  assert.deepEqual([store.getBox(id).cols, store.getBox(id).rows], [2, 3]);

  const shorter = store.updateBox(id, { rows: 2 });
  assert.equal(shorter.ok, true);
  assert.deepEqual([shorter.box.cols, shorter.box.rows], [3, 2]);

  store.updateBox(id, { cols: 2 });
  assert.equal(store.putItem(id, item('k5', '第六个')).box.rows, 3);
  const grown = store.putItem(id, item('k6', '第七个'));
  assert.equal(grown.ok, true);
  assert.equal(grown.box.cols, 2);
  assert.equal(grown.box.rows, 4);
  assert.equal(grown.box.cols * grown.box.rows >= grown.box.items.length, true);
});

test('跨盒移走、同盒调序、移出不碰文件、解除后散落列表不再包含盒里的图标，临时文件不残留', () => {
  const dir = tempDir();
  const file = path.join(dir, '假的.lnk');
  fs.writeFileSync(file, 'not a real shortcut');
  const store = createTrayStore({ userDataDir: dir, fingerprint: 'finger-move1' });
  const work = store.createBox({ title: '工作盒子', icon: 'work', x: 10, y: 20 }).box;
  const play = store.createBox({ title: '游戏盒子', icon: 'game' }).box;
  store.putItem(work.id, item('a', '甲'));
  store.putItem(work.id, item('b', '乙'));
  store.putItem(work.id, item('c', '丙'));
  const moved = store.putItem(play.id, item('b', '乙'));
  assert.deepEqual(moved.box.items.map((entry) => entry.key), ['b']);
  assert.deepEqual(store.getBox(work.id).items.map((entry) => entry.key), ['a', 'c']);

  const ordered = store.putItem(work.id, { key: 'c', parsePath: 'C:\\Desktop\\丙.lnk', name: '丙', isVirtual: false }, 0);
  assert.deepEqual(ordered.box.items.map((entry) => entry.key), ['c', 'a']);

  store.putItem(work.id, { key: 'disk', parsePath: file, name: '假的', isVirtual: false });
  const removed = store.removeItem(work.id, 'disk');
  assert.equal(removed.removed.parsePath, file);
  assert.equal(removed.box.items.some((entry) => entry.key === 'disk'), false);
  assert.equal(fs.readFileSync(file, 'utf8'), 'not a real shortcut');

  const dissolved = store.dissolveBox(play.id);
  assert.equal(dissolved.ok, true);
  assert.deepEqual(dissolved.releasedItems.map((entry) => entry.key), ['b']);
  assert.equal(dissolved.remainingCount, 1);
  assert.equal(store.getBox(play.id), null);

  const loose = store.looseDesktopItems([
    { key: 'a', name: '甲', x: 1 },
    { key: 'b', name: '乙' },
    { key: 'a', name: '甲重复' },
    { key: 'free', name: '还在桌面' },
  ]);
  assert.deepEqual(loose.map((entry) => entry.key), ['b', 'free']);
  assert.equal(loose[0].name, '乙');

  const names = fs.readdirSync(path.join(dir, 'desktop-tray'));
  assert.deepEqual(names.filter((name) => name.includes('.tmp')), []);
  const again = createTrayStore({ userDataDir: dir, fingerprint: 'finger-move1' });
  assert.deepEqual(again.getBox(work.id).items.map((entry) => entry.key), ['c', 'a']);
  assert.equal(again.listBoxes().length, 1);
});
