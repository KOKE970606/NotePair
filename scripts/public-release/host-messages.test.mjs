// 全部使用虚构的网卡快照，不读取本机网络，也不启动主机。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  language, starting, ready, failure, stopped, runtimeFailure, logUnavailable, diagnosticWarning,
} from '../public-host/host-messages.mjs';

const log = '%LOCALAPPDATA%\\DouBearHost\\logs\\host.log';
const port = 16831;
const local = 'http://127.0.0.1:16831';
const langs = ['zh', 'en'];
const row = (address, extra) => ({ family: 'IPv4', internal: false, address, ...extra });
const urls = text => text.split('\n').filter(line => line.includes('http://'));
const adapters = {
  'Wi-Fi': [row('192.168.5.20', { family: 4, netmask: '255.255.255.0' }), row('fe80::3', { family: 'IPv6' })],
  '以太网 2': [row('172.31.250.3', { cidr: '172.31.250.3/24' })],
  'Studio LAN': [row('10.88.100.6'), row('192.168.5.20')],
};

test('中文系统用简体中文，其他语言与无效输入用英文', () => {
  for (const locale of ['zh', 'zh_Hans', 'zh-CN', 'ZH-hk', 'zh-TW', 'zh_CN.UTF-8']) assert.equal(language(locale), 'zh');
  for (const locale of ['en-US', 'ja', 'es-ES', 'fr_FR', 'zhang', '', undefined, null]) assert.equal(language(locale), 'en');
});

test('启动中不提前宣布地址，就绪后区分本机浏览器和客户端，停止后可以关闭窗口', () => {
  for (const lang of langs) {
    const zh = lang === 'zh';
    assert.match(starting(lang, false), zh ? /正在启动.*仅本机/ : /Starting.*this PC only/);
    assert.match(starting(lang, true), zh ? /正在启动.*局域网/ : /Starting.*LAN/);
    assert.deepEqual(urls(starting(lang, false)), []);
    assert.deepEqual(urls(starting(lang, true)), []);
    const text = ready(lang, false, port, adapters);
    assert.match(text, zh ? /主机已就绪/ : /host is ready/);
    assert.match(text, zh ? /保持此窗口开启/ : /Keep this window open/);
    assert.deepEqual(urls(text), [local + '/admin', local]);
    const lines = text.split('\n');
    assert.match(lines[lines.indexOf(local + '/admin') - 1], zh ? /本机管理页.*浏览器/ : /Admin page.*browser/);
    assert.match(lines[lines.indexOf(local) - 1], zh ? /本机客户端/ : /Client on this PC/);
    assert.match(text, zh ? /其他电脑暂时不能连接/ : /Other PCs cannot connect yet/);
    assert.match(text, /Ctrl\+C.*Start-LAN\.bat/);
    assert.doesNotMatch(text, /Wi-Fi|以太网|Studio LAN|192\.168|10\.88|172\.31/);
    assert.match(stopped(lang), zh ? /已停止.*\n.*关闭/ : /stopped.*\n.*close/);
  }
});

test('局域网按连接名分列，每个地址独立一行并去重，自定义连接单列，提醒先核对', () => {
  for (const lang of langs) {
    const zh = lang === 'zh';
    const text = ready(lang, true, String(port), adapters);
    assert.deepEqual(urls(text), [local + '/admin', local,
      'http://192.168.5.20:16831', 'http://172.31.250.3:16831', 'http://10.88.100.6:16831']);
    assert.match(text, zh ? /可信局域网.*未加密/ : /trusted LAN.*unencrypted/);
    assert.match(text, zh ? /保持此窗口开启.*Ctrl\+C/ : /Keep this window open.*Ctrl\+C/);
    assert.match(text, zh ? /只复制下方地址.*公网地址.*\/admin/ : /public IPs.*\/admin/);
    assert.ok(text.includes('Wi-Fi\nhttp://192.168.5.20:16831'));
    assert.ok(text.includes('以太网 2\nhttp://172.31.250.3:16831'));
    const caution = zh ? '需先核对网卡' : 'Check this adapter first';
    assert.ok(text.indexOf(caution) > text.indexOf('以太网 2'));
    assert.ok(text.indexOf('Studio LAN\nhttp://10.88.100.6:16831') > text.indexOf(caution));
    assert.match(text, /ipconfig.*IPv4/);
    assert.ok(!text.includes('0.0.0.0'));
    assert.match(ready(lang, true, 12345, { WLAN: [row('10.1.2.3')] }), /WLAN\nhttp:\/\/10\.1\.2\.3:12345$/);
  }
});

test('不推荐环回、公网、自分配、运营商共享、网段、广播、单机路由或畸形地址，支持实际子网掩码', () => {
  const bad = [
    ...['127.0.0.1', '0.0.0.0', '169.254.2.3', '100.64.0.2', '192.169.2.3', '172.15.2.3', '172.32.2.3',
      '203.0.113.1', '224.0.0.1', '::ffff:192.168.1.1', '10.2.3.444', '10.0.0.1\nhttp://example.invalid',
      '10.0.0.001', '10.1.0.1/admin', '10.0.0.0', '10.0.0.255', '', undefined].map(address => row(address)),
    row('10.2.3.4', { internal: true }), row('10.2.3.5', { family: 'IPv6' }),
    row('10.2.3.6', { netmask: '255.255.255.255' }), row('10.2.3.7', { netmask: '0.0.0.0' }),
    row('10.2.3.8', { netmask: '255.0.255.0' }), row('10.2.3.9', { cidr: '10.2.3.9/31' }),
    row('10.2.3.127', { cidr: '10.2.3.127/25' }), row('10.2.3.128', { netmask: '255.255.255.128' }),
  ];
  for (const interfaces of [undefined, {}, { Ethernet: bad }, { 'Wi-Fi': null }]) {
    for (const lang of langs) {
      const text = ready(lang, true, port, interfaces);
      assert.deepEqual(urls(text), [local + '/admin', local]);
      assert.match(text, lang === 'zh' ? /未找到可确认的局域网地址/ : /No LAN address found/);
      assert.match(text, /ipconfig.*IPv4/);
      assert.match(text, /Ctrl\+C.*Start-LAN\.bat/);
    }
  }
  const text = ready('en', true, port, { Ethernet: [
    row('10.1.3.0', { cidr: '10.1.3.0/23' }), row('172.16.5.255', { netmask: '255.255.0.0' }),
  ] });
  assert.deepEqual(urls(text).slice(2), ['http://10.1.3.0:16831', 'http://172.16.5.255:16831']);
});

test('跳过已知虚拟、隧道及 VPN 接口，过滤终端控制字符、伪造地址和标签', () => {
  const unsafe = Object.fromEntries([
    'vEthernet (Default Switch)', 'VMware Network Adapter VMnet8', 'VirtualBox Host-Only', 'DockerNAT', 'TAP-Windows',
    'Wi-Fi Direct', 'Work VPN', 'OpenVPN', 'WireGuard', 'tun0', 'Tailscale', 'ZeroTier One', 'wg1', 'WSL',
    '本地虚拟网卡', '隧道适配器', 'Hyper-V', 'Wi-Fi\nAdmin', '\x1b[31mEthernet', 'Office\u202eX', 'Host 10.3.2.1',
    'Client http://192.168.1.1', 'VPN'.repeat(30),
  ].map((name, index) => [name, [row('10.3.0.' + (index + 1))]]));
  unsafe.Ethernet = [row('10.20.30.40', { mac: '00:15:5d:01:02:03' }),
    row('10.20.30.41', { mac: '00-50-56-01-02-03' }), row('10.20.30.42', { mac: '00:00:00:00:00:00' })];
  for (const lang of langs) {
    const text = ready(lang, true, port, unsafe);
    assert.deepEqual(urls(text), [local + '/admin', local]);
    assert.doesNotMatch(text, /VMware|VPN|虚拟|\u202e|\x1b/);
    assert.match(text, /ipconfig/);
  }
  for (const value of ['16831\nBAD', '1/admin', 0, 65536, -1, null]) {
    assert.throws(() => ready('zh', true, value, adapters), RangeError);
    assert.doesNotMatch(failure('en', 'EADDRINUSE', value), /BAD|\/admin/);
  }
});

test('启动失败、运行意外停止和日志问题分别提示，可识别错误码、处理步骤与日志，不显示异常详情', () => {
  for (const lang of langs) {
    const zh = lang === 'zh';
    const cases = [
      ['EADDRINUSE', /16831.*\n.*Ctrl\+C/], ['EACCES', zh ? /权限/ : /Access denied/],
      ['EPERM', zh ? /权限/ : /Access denied/], ['ENOENT', zh ? /ZIP.*解压/ : /Extract.*ZIP/],
      ['ENOSPC', zh ? /磁盘空间/ : /disk is full/], ['SQLITE_BUSY', zh ? /查看日志/ : /Check the log/],
    ];
    for (const [code, help] of cases) {
      const text = failure(lang, code, port);
      assert.match(text, zh ? /启动失败/ : /failed to start/);
      assert.ok(text.includes(code));
      assert.match(text, help);
      assert.equal(text.split('\n').at(-1), log);
      assert.deepEqual(urls(text), []);
    }
    assert.match(runtimeFailure(lang, 9), zh ? /意外停止.*9/ : /stopped unexpectedly.*9/);
    assert.ok(runtimeFailure(lang, 'ERR_EXIT').includes(log));
    assert.ok(diagnosticWarning(lang).includes(log));
    assert.match(logUnavailable(lang), zh ? /无法写入.*日志/ : /Cannot write the host log/);
    for (const code of ['EACCES\nBAD', '\x1b[31mBAD', 'C:\\BAD', { message: 'BAD' }]) {
      assert.doesNotMatch(failure(lang, code, port), /BAD|\x1b/);
      assert.doesNotMatch(runtimeFailure(lang, code), /BAD|\x1b/);
    }
  }
});

test('常用控制台宽度内各行无需折断，消息保持纯文本', () => {
  for (const lang of langs) {
    const messages = [starting(lang, false), starting(lang, true), ready(lang, false, port),
      ready(lang, true, port, adapters), ready(lang, true, port, {}), runtimeFailure(lang, 'ERR_HOST_EXIT'),
      stopped(lang), diagnosticWarning(lang), logUnavailable(lang),
      ...['EADDRINUSE', 'EACCES', 'EPERM', 'ENOENT', 'ENOSPC', 'UNKNOWN'].map(code => failure(lang, code, port))];
    for (const message of messages) {
      assert.doesNotMatch(message, /[\x00-\x09\x0b-\x1f\x7f-\x9f]|\p{Extended_Pictographic}/u);
      for (const line of message.split('\n')) {
        const width = [...line].reduce((n, c) => n + (c.charCodeAt(0) <= 127 ? 1 : 2), 0);
        assert.ok(width < 80, line);
      }
    }
  }
});
