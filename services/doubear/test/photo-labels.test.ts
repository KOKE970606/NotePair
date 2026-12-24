import assert from 'node:assert/strict';
import test from 'node:test';
import { photoDimension, photoTopics, PHOTO_TOPICS } from '../src/photo-labels.ts';

test('分类覆盖新旧中英文写法，近义签不改变手工标签原文', () => {
  const checks = {
    usage: ['游戏素材', '插画', '设计稿', '角色设计', '游戏UI', '贴纸', 'Game assets', 'UI Design', 'poster'],
    style: ['像素插画', '像素风', '卡通插画', '简笔画', '复古风', 'Pixel art', '3D render', 'watercolor'],
    content: ['玫瑰', '植物插画', '项目管理', 'Projector', '披风', '麦克风', 'Codex 示例', '列车长', '项目：'],
    project: ['项目：列车长', '项目: 示例', 'Project: Forest', 'project：Garden'],
    source: ['Codex', 'Antigravity', 'CODEX'],
  };
  for (const [dimension, labels] of Object.entries(checks)) {
    for (const label of labels) assert.equal(photoDimension(label), dimension, label);
  }
  const tags = ['项目：火车', '像素艺术', 'Codex', '白花', '玫瑰', '植物插画'];
  assert.deepEqual(photoTopics(Object.freeze([...tags])), ['plants']);
  assert.deepEqual(photoTopics(tags.reverse()), ['plants']);
});

test('主题按内容跨标签命中，同一主题只收一次，项目名和碰巧相同的字不扩展', () => {
  const examples = {
    characters: ['弓箭手', 'Character design'],
    animals: ['卡通兔子', 'Ducks'],
    plants: ['玫瑰', 'Trees'],
    scenes: ['森林', 'Landscape'],
    buildings: ['塔楼', 'Houses'],
    props: ['宝箱', 'Objects'],
    transport: ['蒸汽火车', 'Train'],
    interface: ['游戏界面', 'Game UI'],
    effects: ['光效', 'Particles'],
    decor: ['装饰边框', 'Borders'],
  };
  assert.deepEqual(PHOTO_TOPICS, Object.keys(examples));
  for (const [id, labels] of Object.entries(examples)) {
    for (const name of labels) assert.deepEqual(photoTopics([name]), [id], name);
    assert.deepEqual(photoTopics(labels), [id]);
  }
  assert.deepEqual(photoTopics(['小猪角色', '卡通小猪', '森林', '游戏素材']), ['characters', 'animals', 'scenes']);
  assert.deepEqual(photoTopics(['雪花', '火花', '水花', '牛奶', '羊皮纸', 'Project: Train', '项目：森林', 'training']), []);
});
