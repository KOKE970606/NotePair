const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  TRAY_COLORS,
  TRAY_ICONS,
  TRAY_ICON_NAMES,
  createTrayStore,
  resolveDeviceFingerprint,
  planCapacity,
  sanitizeItem,
} = require('./tray-store.cjs');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubear-tray-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function item(key, name) {
  return { key, parsePath: `C:\\Desktop\\${name}.lnk`, name, isVirtual: false };
}

test('本机指纹：写下来就不变，沿用计数器的标识，两台电脑不混', (t) => {
  const fresh = tempDir(t);
  const made = resolveDeviceFingerprint(fresh, { machineId: 'machine-a' });
  assert.match(made, /^[a-f0-9]{24}$/);
  assert.equal(resolveDeviceFingerprint(fresh, { machineId: 'machine-b' }), made);
  const saved = JSON.parse(fs.readFileSync(path.join(fresh, 'tray-device.json'), 'utf8'));
  assert.equal(saved.fingerprint, made);

  const fromKeys = tempDir(t);
  fs.writeFileSync(path.join(fromKeys, 'keycount.json'), JSON.stringify({ device: 'pc-abcdef012345' }));
  fs.writeFileSync(path.join(fromKeys, 'tray-device.json'), JSON.stringify({ fingerprint: 'NO' }));
  assert.equal(resolveDeviceFingerprint(fromKeys, { machineId: 'ignored' }), 'pc-abcdef012345');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fromKeys, 'tray-device.json'), 'utf8')), { fingerprint: 'NO' });

  const kept = tempDir(t);
  fs.writeFileSync(path.join(kept, 'tray-device.json'), JSON.stringify({ fingerprint: 'kept-finger-01' }));
  fs.writeFileSync(path.join(kept, 'keycount.json'), JSON.stringify({ device: 'pc-zzzzzzzzzzzz' }));
  assert.equal(resolveDeviceFingerprint(kept, { machineId: 'other' }), 'kept-finger-01');

  const shared = tempDir(t);
  const left = createTrayStore({ userDataDir: shared, fingerprint: 'finger-aaa1' });
  const right = createTrayStore({ userDataDir: shared, fingerprint: 'finger-bbb2' });
  left.createBox({ title: '甲盒', icon: 'work' });
  assert.equal(right.listBoxes().length, 0);
  assert.equal(createTrayStore({ userDataDir: shared, fingerprint: 'finger-aaa1' }).listBoxes()[0].title, '甲盒');
  assert.equal(left.listBoxes().length, 1);
  assert.ok(fs.existsSync(path.join(shared, 'desktop-tray', 'finger-aaa1.json')));
  assert.equal(fs.existsSync(path.join(shared, 'desktop-tray', 'finger-bbb2.json')), false);
});

test('同名可以并存；不认识的颜色和图标落到白名单；盒子不能套盒子', (t) => {
  const store = createTrayStore({ userDataDir: tempDir(t), fingerprint: 'finger-box01' });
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

test('格位装得下才许缩小：五个图标改窄变成 2×3，写死 2×2 会被拒绝，放满了自动加一行', (t) => {
  const store = createTrayStore({ userDataDir: tempDir(t), fingerprint: 'finger-grid1' });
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

test('跨盒移走、同盒调序、移出不碰文件、解除后散落列表不再包含盒里的图标，临时文件不残留', (t) => {
  const dir = tempDir(t);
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

test('十色十二图的标识、顺序和默认名称与界面相同，重开保留图标与自定义名称', (t) => {
  const { COLORS, THEME_ICONS } = require('./tray-box-physics.cjs');
  const colors = ['butter', 'mint', 'sky', 'apricot', 'lilac', 'obsidian', 'midnight', 'rose', 'crimson', 'frost'];
  const names = {
    game: '游戏', work: '办公', draw: '画图', web: '网页', code: '代码', music: '音乐',
    galaxy: '日常', ai: '灵感', blackhole: '杂物', finance: '财经', education: '教育', fitness: '运动',
  };
  assert.deepEqual(TRAY_COLORS, colors);
  assert.deepEqual(TRAY_COLORS, COLORS.map((entry) => entry.id));
  assert.deepEqual(TRAY_ICONS, Object.keys(names));
  assert.deepEqual(TRAY_ICONS, THEME_ICONS.map((entry) => entry.id));
  assert.deepEqual(TRAY_ICON_NAMES, names);
  const opts = { userDataDir: tempDir(t), fingerprint: 'finger-colors' };
  const store = createTrayStore(opts);
  for (const [index, { id, name }] of THEME_ICONS.entries()) {
    const color = colors[index % colors.length];
    const { box } = store.createBox({ icon: id, color });
    assert.equal(box.icon, id);
    assert.equal(box.title, name + '盒子');
    assert.equal(box.color, color);
  }
  const { box } = store.createBox({ color: colors.at(-1) });
  const title = '一二三四五六七八九熊';
  assert.equal(store.updateBox(box.id, { title: '  ' + title + '  ' }).box.title, title);
  assert.deepEqual(createTrayStore(opts).listBoxes(), store.listBoxes());
});

test('指纹或盒子配置损坏时不接管桌面、不写空配置，原件可恢复', (t) => {
  const userDataDir = tempDir(t);
  const errors = [];
  const opts = { userDataDir, machineId: 'machine-a', onError: (error) => errors.push(error) };
  const original = createTrayStore(opts);
  const box = original.createBox({ title: '还在这儿' }).box;
  const deviceFile = path.join(userDataDir, 'tray-device.json');
  const { fingerprint, file } = original;
  const entry = item('a', '甲');
  const badBytes = fs.readFileSync(file);
  badBytes[badBytes.indexOf(box.title)] = 0xff;
  for (const [target, broken] of [
    [deviceFile, '{'],
    [deviceFile, '{"fingerprint":"NO"}'],
    [file, '{"boxes":'],
    [file, 'null'],
    [file, badBytes],
    [file, JSON.stringify({ fingerprint, boxes: {} })],
    [file, JSON.stringify({ fingerprint: 'other-device', boxes: [box] })],
    [file, JSON.stringify({ fingerprint, boxes: [box, {}] })],
    [file, JSON.stringify({ fingerprint, boxes: [box, box] })],
    [file, JSON.stringify({ fingerprint, boxes: [{ ...box, items: [entry, {}] }] })],
    [file, JSON.stringify({ fingerprint, boxes: [{ ...box, items: [entry, entry] }] })],
    [file, JSON.stringify({ fingerprint, boxes: [{ ...box, items: [entry] }, { ...box, id: 'other', items: [entry] }] })],
  ]) {
    const saved = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, broken);
    const store = createTrayStore(opts);
    assert.deepEqual(store.listBoxes(), []);
    assert.deepEqual(store.looseDesktopItems([entry]), [entry]);
    assert.deepEqual(store.createBox({}), { ok: false, reason: 'storage' });
    assert.equal(errors.length, 1);
    assert.ok(errors.pop() instanceof Error);
    assert.deepEqual(fs.readFileSync(target), Buffer.from(broken));
    fs.writeFileSync(target, saved);
    assert.deepEqual(createTrayStore(opts).listBoxes(), [box]);
  }
});

test('首次写指纹失败时仍可启动，排除故障后重开才建立盒子', (t) => {
  const userDataDir = tempDir(t);
  const errors = [];
  const opts = { userDataDir, machineId: 'machine-a', onError: (error) => errors.push(error) };
  const rename = fs.renameSync;
  const failRename = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'tray-device.json') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  const failed = createTrayStore(opts);
  assert.deepEqual(failed.listBoxes(), []);
  assert.deepEqual(failed.createBox({}), { ok: false, reason: 'storage' });
  assert.equal(errors.length, 1);
  assert.deepEqual(fs.readdirSync(userDataDir), []);
  failRename.mock.restore();
  const created = createTrayStore(opts).createBox({});
  assert.equal(created.ok, true);
  assert.deepEqual(createTrayStore(opts).listBoxes(), [created.box]);
});

test('无权限读取配置时保留原件；权限恢复后重开仍是上一版', (t) => {
  const errors = [];
  const opts = { userDataDir: tempDir(t), fingerprint: 'finger-denied', onError: (error) => errors.push(error) };
  const original = createTrayStore(opts);
  const box = original.createBox({ title: '旧盒子' }).box;
  const read = fs.readFileSync;
  const blocked = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === original.file) throw Object.assign(new Error('无权读取'), { code: 'EACCES' });
    return read(file, ...args);
  });
  const store = createTrayStore(opts);
  blocked.mock.restore();
  assert.deepEqual(store.listBoxes(), []);
  assert.deepEqual(store.createBox({}), { ok: false, reason: 'storage' });
  assert.deepEqual(errors.map((error) => error.code), ['EACCES']);
  assert.deepEqual(createTrayStore(opts).listBoxes(), [box]);
});

test('新建、改名、跨盒、移出和解除写失败时均不改变内存或原件，恢复后可重试', (t) => {
  const errors = [];
  const opts = { userDataDir: tempDir(t), fingerprint: 'finger-write', onError: (error) => errors.push(error) };
  const store = createTrayStore(opts);
  const a = store.createBox({ title: '甲盒' }).box.id;
  const b = store.createBox({ title: '乙盒' }).box.id;
  const entry = item('file-a', '文件');
  store.putItem(a, entry);
  const previous = store.listBoxes();
  const bytes = fs.readFileSync(store.file);
  const failRename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  const failure = { ok: false, reason: 'storage' };
  for (const [action, expected] of [
    [() => store.createBox({}), failure],
    [() => store.updateBox(a, { title: '改名', x: 23, cols: 4 }), failure],
    [() => store.putItem(b, entry), failure],
    [() => store.removeItem(a, entry.key), { ...failure, removed: null, box: previous[0] }],
    [() => store.dissolveBox(a), { ...failure, releasedItems: [], remainingCount: 2 }],
  ]) {
    assert.deepEqual(action(), expected);
    assert.deepEqual(store.listBoxes(), previous);
    assert.deepEqual(fs.readFileSync(store.file), bytes);
    assert.deepEqual(createTrayStore(opts).listBoxes(), previous);
  }
  assert.equal(errors.length, 5);
  failRename.mock.restore();
  assert.equal(store.updateBox(a, { title: '改名' }).ok, true);
  assert.equal(store.putItem(b, entry).ok, true);
  assert.deepEqual(store.getBox(a).items, []);
  assert.deepEqual(store.dissolveBox(b).releasedItems, [entry]);
  assert.deepEqual(createTrayStore(opts).listBoxes(), store.listBoxes());
});

test('盒内改名原位替换项目键，重启后仍在原槽', (t) => {
  const dir = tempDir(t);
  const store = createTrayStore({ userDataDir: dir, fingerprint: 'desktop-tray-test', machineId: 'machine-a' });
  const box = store.createBox({ title: '改名盒' }).box;
  store.putItem(box.id, item('old', '海边'));
  store.putItem(box.id, item('keep', '湖边'));
  const next = { key: 'new', parsePath: 'C:\\Desktop\\湖岸.lnk', name: '湖岸', isVirtual: false };
  const other = store.createBox({ title: '另一盒' }).box;
  store.putItem(other.id, item('another', '另一项'));
  assert.equal(store.renameItem(box.id, 'old', item('another', '同键')).ok, false);
  assert.equal(store.renameItem(box.id, 'old', next).ok, true);
  assert.deepEqual(store.getBox(box.id).items.map(entry => entry.key), ['new', 'keep']);
  assert.deepEqual(createTrayStore({ userDataDir: dir, fingerprint: 'desktop-tray-test', machineId: 'machine-a' }).getBox(box.id).items[0], next);
  const blocked = t.mock.method(fs, 'renameSync', () => { throw Error('disk full'); });
  assert.deepEqual(store.renameItem(box.id, 'new', item('changed', '已改名')),
    { ok: false, reason: 'storage', updated: true });
  assert.equal(store.getBox(box.id).items[0].key, 'changed');
  assert.deepEqual(store.looseDesktopItems([next]), [next]);
  blocked.mock.restore();
  assert.equal(store.updateBox(box.id, { title: '正常保存' }).ok, true);
  assert.equal(createTrayStore({ userDataDir: dir, fingerprint: 'desktop-tray-test', machineId: 'machine-a' }).getBox(box.id).items[0].key, 'changed');
});

test('R5：keycount.json 损坏不拖垮收纳盒指纹初始化', (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'keycount.json'), '{broken-json', 'utf8');
  const store = createTrayStore({ userDataDir: dir, machineId: 'machine-r5' });
  assert.equal(store.readable, true);
  assert.equal(store.createBox({ title: '测试盒' }).ok, true);
});
