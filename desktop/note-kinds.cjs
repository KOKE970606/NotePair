// 便利贴记录的几样固定值：纸色、胶带色、饮品色、编号和星的格式、正文上限。桌面主进程只认这一份。
// 页面 town.js 和主机 services/doubear/src/notes.ts 在别的进程里，各自留一份同样的值；
// note-kinds.test.cjs 会逐项对比，改这里时三处一起改。

/** 便利贴的纯色纸。 */
const COLORS = ['#fff0ad', '#f8dce1', '#dfead6', '#e4dff3', '#dcecf4'];
// 画板胶带：仍是一条普通便利贴记录，只是颜色取自这组胶带色。画成固定大小的一条彩色胶带，
// 用来给画板上的一片区域写个标签；只属于小镇窗口，不能拖到桌面。不参与便利贴的随机取色。
// 后三种是带熊花纹的（用户 11-26）：米色底小熊头、浅粉底小爪印、浅蓝底粉色 7 字，花纹画在 town.css。
const TAPE_COLORS = ['#f2a98f', '#9cc5a1', '#f3cf6b', '#9db9dc', '#d7a6c9', '#f3e6cf', '#f7d5dc', '#d3e4f1'];
// 饮品：每一种是一条特殊颜色的便利贴记录，正文只存每杯的时间（一行一个「HH:MM」）。
// tea 保留给原有奶茶；喝水和普通茶每天各自摆回老位置。
const WATER_COLOR = '#cfe8f4';
const PLAIN_TEA_COLOR = '#d8e9bd';
const DRINK_COLORS = [WATER_COLOR, '#e6d3bf', '#f4efe4', '#ecd9bd', PLAIN_TEA_COLOR];
const DRINK_KEYS = ['water', 'coffee', 'milk', 'tea', 'plaintea'];
/** 草图纸：每张是一条独立便利贴记录，用纯白纸色认出来，正文存结构化 JSON（v1）。 */
const SKETCH_COLOR = '#ffffff';
/** 分区回形针。纸条的实际颜色取自正文中的色号，保留色只作分类。 */
const CLIP_COLOR = '#fff4ca';
/** 便利贴和图片的编号。 */
const NOTE_ID = /^[A-Za-z0-9_-]{8,80}$/;
/** 星的编号。 */
const STAR_KEY = /^[a-z0-9]{4,16}$/;
/** 正文上限（字）。 */
const BODY_MAX = 200_000;

module.exports = { COLORS, TAPE_COLORS, WATER_COLOR, PLAIN_TEA_COLOR, DRINK_COLORS, DRINK_KEYS, SKETCH_COLOR, CLIP_COLOR, NOTE_ID, STAR_KEY, BODY_MAX };
