// 单机、配套客户端、主机的顺序与老版本验签清单一致。版本号只取自本次公开构建。
const feed = require('../../desktop/official-feed.cjs');
const originals = Object.values(feed.names);

function brandedDownloads(version) {
  if (feed.compareVersions(version, '0.7.1') < 0) return [];
  return ['Setup.exe', 'Client.exe', 'Host.zip'].map(suffix => 'NotePair-' + version + '-' + suffix);
}

// GitHub 上旧地址须保持不变，供已经安装的客户端查新和回退。
function programNames(version) {
  return [...originals, ...brandedDownloads(version)];
}

// 组装目录内的旧包名带版本号。新下载名直接复用原包字节。
function buildNames(version) {
  const internal = originals.map(name => name.replace('-win-x64.', '-' + version + '-win-x64.'));
  return [...internal, ...brandedDownloads(version)];
}

module.exports = { brandedDownloads, programNames, buildNames };

if (require.main === module) {
  const version = process.argv[2];
  console.log(JSON.stringify({
    brandedDownloads: brandedDownloads(version), programNames: programNames(version), buildNames: buildNames(version),
  }));
}
