const test = require('node:test');
const assert = require('node:assert/strict');
const { frameOnPaper, sketchOutline } = require('./sketch-assist.cjs');
const { SAFE, edgeAnchorOnShape, applySketchPatch, validSticker } = require('./pen-sketch.cjs');

const widths = [460, 640, 1080];
const edge = (from, to, label = '') => ({ from, to, label });
const checkout = {
  title: '选卡结账', nodes: ['购物车', '填写地址', '存过卡吗？', '核对订单', '完成', '添加新卡'], decisions: [2],
  edges: [edge(0, 1), edge(1, 2), edge(2, 3, '是'), edge(3, 4, '支付'), edge(2, 5, '否'), edge(5, 3)],
};

function intersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function check(frame, room) {
  const paper = frameOnPaper(frame, room);
  assert.ok(paper && paper.width <= room && paper.height <= 940, frame.title + ' ' + room);
  const { shapes: all, edges, strokes } = JSON.parse(paper.body);
  const shapes = all.filter(s => s.kind !== 'text' && s.kind !== 'sticker');
  const [heading, summary] = all.filter(s => s.kind === 'text');
  const sticker = all.find(s => s.kind === 'sticker');
  assert.equal(all.length, shapes.length + (summary ? 3 : 2));
  assert.equal(heading.accent, 'heading');
  assert.equal(heading.text.replaceAll('\n', ''), frame.title);
  assert.equal(summary?.text.replaceAll('\n', ''), frame.summary || undefined);
  if (summary) {
    assert.equal(summary.accent, 'summary');
    assert.equal(heading.x, summary.x);
    assert.ok(heading.fontSize > summary.fontSize);
    assert.ok(heading.y + heading.h <= summary.y);
  }
  assert.ok(validSticker(sticker, []));
  assert.ok(sticker.x + sticker.w < heading.x);
  assert.ok(Math.min(...shapes.map(s => s.y)) > Math.max(sticker.y + sticker.h, (summary || heading).y + (summary || heading).h));
  assert.deepEqual(shapes.map(s => s.text.replaceAll('\n', '')), frame.nodes);
  assert.deepEqual(strokes, []);
  assert.deepEqual(edges.map(e => [e.fromId, e.toId, e.label]),
    frame.edges.map(e => [shapes[e.from].id, shapes[e.to].id, e.label]));
  const boxes = [...all];
  for (const e of edges) {
    const a = shapes.find(s => s.id === e.fromId), b = shapes.find(s => s.id === e.toId);
    const p = edgeAnchorOnShape(a, b.x + b.w / 2, b.y + b.h / 2);
    const q = edgeAnchorOnShape(b, a.x + a.w / 2, a.y + a.h / 2);
    const cx = (p.x + q.x) / 2 + e.bendX, cy = (p.y + q.y) / 2 + e.bendY;
    for (let i = 0; i <= 100; i++) {
      const t = i / 100, u = 1 - t;
      const x = u * u * p.x + 2 * t * u * cx + t * t * q.x;
      const y = u * u * p.y + 2 * t * u * cy + t * t * q.y;
      for (const s of all) {
        const dx = Math.abs((x - s.x) * 2 / s.w - 1), dy = Math.abs((y - s.y) * 2 / s.h - 1);
        const outside = s.kind === 'ellipse' ? dx * dx + dy * dy : s.accent === 'decision' ? dx + dy : Math.max(dx, dy);
        assert.ok(outside >= 1, e.id + ' 穿过 ' + s.id);
      }
      if (i === 50 && e.label) {
        const w = Math.max(36, e.label.length * e.labelSize * .95 + 14), h = Math.round(e.labelSize * 1.45);
        boxes.push({ x: x - w / 2, y: y - h / 2, w, h });
      }
    }
  }
  for (const box of boxes) {
    assert.ok(box.x >= SAFE.left && box.y >= SAFE.top);
    assert.ok(box.x + box.w <= paper.width - SAFE.right && box.y + box.h <= paper.height - SAFE.bottom);
    assert.ok(!boxes.some(other => other !== box && intersects(other, box)));
  }
  return { paper, shapes, edges, heading, summary, sticker };
}

test('六种日常版式都用可改的图形，不带线，窄纸、宽纸和长字都能排下', () => {
  for (const layout of ['schedule', 'week', 'list', 'ledger', 'journal', 'cards']) {
    const count = layout === 'journal' ? 5 : 8;
    const nodes = Array.from({ length: count }, (_, i) => i + '事'.repeat(layout === 'journal' ? 35 : 17));
    const labels = nodes.map((_, i) => '栏'.repeat(11) + i % (layout === 'week' ? 7 : 3));
    const title = '题'.repeat(24);
    for (const width of widths) {
      const paper = frameOnPaper({ layout, nodes, labels, title, summary: '说'.repeat(36), edges: [] }, width);
      assert.ok(paper && paper.width <= width && paper.height <= 940, layout);
      const { shapes, edges } = JSON.parse(paper.body);
      assert.deepEqual(edges, []);
      assert.equal(shapes.filter(s => s.kind === 'sticker').length, 1);
      for (const s of shapes) {
        assert.ok(s.x >= SAFE.left && s.y >= SAFE.top && s.x + s.w <= paper.width - SAFE.right && s.y + s.h <= paper.height - SAFE.bottom);
        assert.ok(!shapes.some(other => other !== s && intersects(s, other)), layout + ' ' + s.id);
      }
      const find = id => shapes.find(s => s.id === id);
      nodes.forEach((text, i) => {
        const item = find('item' + i);
        assert.equal(item.text.replaceAll('\n', ''), text);
        if (layout === 'schedule' || layout === 'ledger') {
          const label = find('label' + i);
          assert.equal(label.text.replaceAll('\n', ''), labels[i]);
          assert.equal(label.y, item.y);
          assert.equal(label.x < item.x, layout === 'schedule');
        }
      });
      if (layout === 'week' || layout === 'list') {
        assert.equal(shapes.filter(s => s.id.startsWith('group')).length, new Set(labels).size);
        assert.equal(find('item0').x, find('group0').x);
        assert.equal(find('item0').x, find(layout === 'week' ? 'item7' : 'item3').x);
      }
      const edited = applySketchPatch(paper.body, { updateShapes: [{ id: 'item0', text: '改好了' }] });
      assert.equal(edited.sheet.shapes.find(s => s.id === 'item0').text, '改好了');
    }
  }
});

test('日程中没写时间的格子可以留空，栏目错位时不强行落笔', () => {
  const frame = { layout: 'schedule', title: '今日安排', nodes: ['起床', '散步'], edges: [] };
  const paper = frameOnPaper({ ...frame, labels: ['07:00', ''] }, 460);
  const { shapes } = JSON.parse(paper.body);
  assert.equal(shapes.find(s => s.id === 'label1').text, '');
  assert.equal(frameOnPaper({ ...frame, labels: ['07:00'] }, 640), null);
});

test('接笔不发送图片、贴纸、素材编号、相关连线和线上的文字，保留其他框和自由端', () => {
  const paper = {
    title: '海边', shapes: [{ id: 'a', text: '海风', x: 80 }, { id: 'p', kind: 'image', assetId: 'photo_001' },
      { id: 's', kind: 'sticker', art: 'bear-pencil' }, { id: 'b', text: '贝壳' }],
    edges: [{ fromId: 'a', toId: 'p', label: '拍摄地' }, { fromId: 'p', toId: 'b', label: '照片日期' },
      { fromId: 's', toId: 'b', label: '贴纸日期' }, { fromId: 'a', toId: 's', label: '我的贴纸' },
      { fromId: 'a', toId: 'b', label: '海滩' }, { fromId: 'b', toId: null, label: '继续' }],
  };
  const outline = { title: '海边', shapes: [{ id: 'a', text: '海风' }, { id: 'b', text: '贝壳' }], edges: paper.edges.slice(-2) };
  assert.deepEqual(sketchOutline(paper), outline);
  assert.deepEqual(sketchOutline(outline), outline);
});

test('标题和说明各自可编辑，随机熊贴纸每张纸各有编号，模型不能选素材，旧稿不补说明', () => {
  const frame = { title: '收银流程', summary: '会员先录入信息，再核对总价、选择支付方式。', art: 'cloud',
    nodes: ['开始收银', '扫描商品', '有会员吗？', '输入会员信息', '显示总价', '选择支付方式'],
    edges: [edge(0, 1), edge(1, 2), edge(2, 3, '是'), edge(2, 4, '否'), edge(3, 4), edge(4, 5)] };
  const ids = new Set();
  for (const width of widths) {
    const { paper, heading, summary, sticker } = check(frame, width);
    assert.match(sticker.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.ok(['bear-pencil', 'bear-sitting', 'stamp-bear'].includes(sticker.art));
    assert.equal(sticker.rim, '#ffffff');
    assert.equal(sticker.weight, 6);
    assert.equal(sticker.w, sticker.h);
    assert.ok(!ids.has(sticker.id));
    ids.add(sticker.id);
    const changed = applySketchPatch(paper.body, { updateShapes: [
      { id: heading.id, text: '收银' }, { id: summary.id, text: '先扫商品。' },
    ] });
    assert.equal(changed.sheet.shapes.find(s => s.accent === 'heading').text, '收银');
    assert.equal(changed.sheet.shapes.find(s => s.accent === 'summary').text, '先扫商品。');
    assert.deepEqual(changed.sheet.shapes.find(s => s.kind === 'sticker'), sticker);
  }
  assert.equal(check(checkout, 460).summary, undefined);
});

test('判断和合流在宽纸保留一条主线，换窄纸折行，判断点可直接改字', () => {
  for (const width of widths) {
    const { paper, shapes } = check(checkout, width);
    assert.equal(shapes[2].accent, 'decision');
    if (width === 1080) {
      const centers = shapes.map(s => s.y + s.h / 2);
      assert.ok(centers.slice(0, 5).every(y => Math.abs(y - centers[0]) <= 1));
      assert.ok(centers[5] > centers[2]);
    }
    const changed = applySketchPatch(paper.body, { updateShapes: [{ id: shapes[2].id, text: '有卡吗？' }] });
    assert.equal(changed.sheet.shapes[2].accent, 'decision');
  }
});

test('主题可在任意序号，旧提示词也能识别一对是非分支，独立纸条不强加关系', () => {
  const topic = { title: '海边', nodes: ['看日出', '寄明信片', '海边的一天', '看灯塔', '捡贝壳'],
    focus: 2, edges: [edge(2, 0), edge(2, 1), edge(2, 3), edge(2, 4)] };
  for (const width of widths) {
    const { shapes } = check(topic, width);
    assert.equal(shapes[2].accent, 'topic');
    assert.ok(shapes[0].y < shapes[2].y && shapes[2].y < shapes[4].y);
    assert.ok(shapes[2].fontSize > shapes[0].fontSize);
    const notes = check({ title: topic.title, nodes: topic.nodes, edges: [] }, width);
    assert.ok(notes.shapes.every(s => !s.accent));
    const old = check({ title: '周末', nodes: ['下雨', '看展', '去湖边', '带胶卷'],
      edges: [edge(0, 1, '是'), edge(0, 2, '否')] }, width);
    assert.equal(old.shapes[0].accent, 'decision');
    assert.ok(old.shapes[3].y > old.shapes[1].y);
  }
});

test('长框字、长标注和回指不压其他框，不截字，不丢连线', () => {
  const label = '沿着海岸的蜿蜒小路走';
  for (const width of widths) {
    for (const edges of [
      checkout.edges, [edge(0, 1), edge(1, 2), edge(2, 0)],
      Array.from({ length: 5 }, (_, i) => edge(0, i + 1)),
    ]) {
      check({ title: '题'.repeat(24), summary: '说'.repeat(36),
        nodes: Array(edges.length === 3 ? 3 : 6).fill('坐在左边沿着海岸看灯塔和老码头的橘猫'),
        edges: edges.map(e => ({ ...e, label })), decisions: edges === checkout.edges ? [2] : [] }, width);
    }
  }
});
