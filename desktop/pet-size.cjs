// 固定使用原 180 像素熊的 50%，不读取旧版大小档位。
const petPx = 90;

/** 小熊脚下留一条放计数牌：熊本身是 px×px 的正方形，窗口再往下高出这么多；牌子还会往上借熊图底下那一成空白。 */
function footPx(px) {
  // 牌子是配角：字比熊小一号（用户 11-19：缩到约 75%）；牌子上下多留些白（用户 11-20：上下间隔拉高）。50% 档至少留 20px。
  return Math.max(20, Math.round(px * 0.16));
}
/** 桌宠窗口的高：熊加脚下那条。 */
function petHeight(px) {
  return px + footPx(px);
}

module.exports = { petPx, footPx, petHeight };
