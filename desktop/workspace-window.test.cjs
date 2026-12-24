const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {workspaceOptions, registerWorkspaceControls, workspaceErrorPage} = require('./workspace-window.cjs');

test('小屏窗口不超出工作区，保留透明外壳与隔离预加载',()=>{
  const o=workspaceOptions('preload.cjs',{width:480,height:600});
  assert.deepEqual([o.width, o.height], [360, 464]);
  assert.ok(o.width<=480 && o.height<=600);
  assert.equal(o.frame,false); assert.equal(o.transparent,true);
  assert.equal(o.webPreferences.nodeIntegration,false);
  assert.equal(o.webPreferences.contextIsolation,true);
});

test('断线纸页中英切换保持重试目标，隐藏地址中的凭据、路径和查询参数',()=>{
  const target = new URL('https://example.invalid:9443/signin?key=private');
  target.username = 'example-user';
  target.password = 'example-secret';
  const html = workspaceErrorPage(target.href, 'en');
  assert.ok(html.includes('-webkit-app-region:drag'));
  assert.match(html,/<html lang="en">/);
  assert.match(html,/href="https:\/\/example.invalid:9443\/"/);
  assert.doesNotMatch(html,/example-user|secret|signin|private/);
  for (const url of ['file:///C:/foo','http://','javascript:window.close()']) {
    const html = workspaceErrorPage(url, 'en');
    assert.match(html, /address is invalid/);
    assert.doesNotMatch(html, /href=|foo|javascript:/);
  }
  const elements = {button:{setAttribute(key,value){this[key]=value;}},h2:{},p:{},a:{}};
  const document = {documentElement:{},querySelector:selector=>elements[selector]};
  let change, hidden=0;
  const window = {doubearDesktop:{hide(){hidden++;}},notePairLocale:{initial:'zh-CN',onChange(fn){change=fn;}}};
  require('node:vm').runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],{document,window});
  assert.equal(elements.button['aria-label'],'收起信纸');
  assert.equal(elements.a.textContent,'重新连接');
  change('en');
  assert.equal(document.documentElement.lang,'en');
  assert.doesNotMatch(JSON.stringify(elements),/\p{Script=Han}/u);
  assert.equal(elements.button.title,elements.button['aria-label']);
  change('zh-CN');
  assert.equal(elements.a.textContent,'重新连接');
  elements.button.onclick();
  assert.equal(hidden,1);
});

test('窗口控制只接受当前工作区主框架；桌宠、子框架和失效窗口不能操作',()=>{
  const ipc=new EventEmitter();
  const frame={}; const sender={mainFrame:frame};
  let hidden=0, minimized=0, destroyed=false;
  const win={webContents:sender,isDestroyed:()=>destroyed,hide:()=>hidden++,minimize:()=>minimized++};
  registerWorkspaceControls(ipc,()=>win);
  ipc.emit('workspace:hide',{sender:{},senderFrame:frame});
  ipc.emit('workspace:hide',{sender,senderFrame:{}});
  assert.equal(hidden,0);
  ipc.emit('workspace:hide',{sender,senderFrame:frame});
  ipc.emit('workspace:minimize',{sender,senderFrame:frame});
  assert.equal(hidden,1);assert.equal(minimized,1);
  destroyed=true;
  ipc.emit('workspace:hide',{sender,senderFrame:frame});
  assert.equal(hidden,1);
});
