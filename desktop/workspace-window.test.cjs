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

test('断线纸页仍可拖动、收起、重试，错误文字只作文本显示',()=>{
  const html=workspaceErrorPage('http://127.0.0.1:6820','<img onerror=alert(1)>',-118);
  assert.ok(html.includes('-webkit-app-region:drag'));
  assert.ok(html.includes('收起信纸') && html.includes('重新连接'));
  assert.ok(html.includes('&lt;img onerror=alert(1)&gt;'));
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
