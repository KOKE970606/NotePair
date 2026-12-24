// 16:40 的盘点、预览和确认均是手册演示，不读取实际桌面。
(() => {
  const msg = (key) => NotePair.t('scenes.' + key);

  const clamp = (x) => Math.min(1, Math.max(0, x));
  const lerp = (a, b, u) => a + (b - a) * u;
  const pick = [8, 11, 12, 16, 17, 1];
  const position = (slot) =>
    slot < 13
      ? [106 + 84 * (slot % 5), 176 + 88 * Math.floor(slot / 5)]
      : slot < 22
        ? [601 + 84 * ((slot - 13) % 4), 176 + 88 * Math.floor((slot - 13) / 4)]
        : [1036 + 84 * ((slot - 22) % 3), 176 + 88 * Math.floor((slot - 22) / 3)];
  // 头两盒 13 + 9，原图下排 8 + 6 + 3 + 4 项原位保留。
  const targets = [0, 18, 1, 2, 3, 4, 5, 6, 22, 7, 8, 23, 24, 13, 14, 15, 25, 26, 16, 17, 19, 20];
  window.handbookChapters[4] = (en) => {
    const names = [
      msg('iconComputer'),
      msg('iconChat'),
      msg('iconCalc'),
      msg('iconCalendar'),
      msg('iconDocs'),
      msg('iconClock'),
      msg('iconPrint'),
      msg('iconFiles'),
      msg('iconEdit'),
      msg('iconBin'),
      msg('iconBrowser'),
      msg('iconLayout'),
      msg('iconPicker'),
      msg('iconCloud'),
      msg('iconContacts'),
      msg('iconSaved'),
      msg('iconPoster'),
      msg('iconLight'),
      msg('iconMessages'),
      msg('iconEmail'),
      msg('iconCalls'),
      msg('iconAlbum'),
    ];
    return {
      title: msg('boxesTitle'),
      duration: 15,
      turns: [
        [0, 0, 3.1, msg('previewAsk'), msg('previewWorking'), msg('previewDone'), msg('previewReply')],
        [6.45, 7.3, 11.9, msg('confirmAsk'), msg('confirmWorking'), msg('confirmDone'), msg('confirmReply')],
      ],
      mount(root) {
        const path = 'media/' + (en ? 'en/' : '');
        const before = new Image(),
          after = new Image();
        const icon = (i) => {
          const [x, y] = position(i);
          return (
            '<div class="dsk-icon"><i style="--at:' +
            -(x - 21) * 0.81 +
            'px ' +
            -(y - 21) * 0.81 +
            'px"></i>' +
            names[i] +
            '</div>'
          );
        };
        const arrow = (width) =>
          '<svg viewBox="0 0 ' +
          width +
          ' 24"><path d="M3 13Q' +
          width / 2 +
          ' 4 ' +
          (width - 4) +
          ' 13m-10-8 10 8-11 6" stroke="#577580" fill="none" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        root.innerHTML =
          '<div class="dsk-frame"><div class="dsk-scene"><canvas class="dsk-live" width="1360" height="997"></canvas></div>' +
          '<div class="dsk-sheet"><div class="dsk-h">' +
          msg('proposal') +
          '</div>' +
          '<div class="dsk-line">' +
          pick.slice(0, 5).map(icon).join('') +
          arrow(48) +
          '<div class="dsk-dest">' +
          msg('workshop') +
          '</div></div>' +
          '<div class="dsk-line">' +
          icon(1) +
          arrow(299) +
          '<div class="dsk-dest">' +
          msg('bridge') +
          '</div></div></div>' +
          '<div class="dsk-finish"><b>✓</b>' +
          msg('sorted') +
          '</div></div>';
        const get = (s) => root.querySelector('.dsk-' + s);
        const scene = get('scene'),
          sheet = get('sheet'),
          finish = get('finish'),
          c = get('live').getContext('2d');
        const rounded = (x, y, w, h, r) => {
          c.beginPath();
          c.roundRect(x, y, w, h, r);
        };
        const drawIcon = (i, x, y, z, high) => {
          const [sx, sy] = position(i);
          c.save();
          c.translate(x, y);
          c.scale(z, z);
          if (high > 0) {
            c.strokeStyle = i === 1 ? '#bb5477' : '#338167';
            c.lineWidth = 3;
            c.globalAlpha = high;
            c.beginPath();
            c.ellipse(0, 1, 31, 30, -0.3, 0, 2 * Math.PI);
            c.stroke();
            c.globalAlpha = 1;
          }
          c.shadowColor = '#33231935';
          c.shadowBlur = 12;
          c.shadowOffsetY = 2;
          rounded(-21, -21, 42, 42, 8);
          c.fillStyle = '#f5f3eb';
          c.fill();
          c.shadowColor = 'transparent';
          c.save();
          c.clip();
          c.drawImage(before, sx - 21, sy - 21, 42, 42, -21, -21, 42, 42);
          c.restore();
          c.fillStyle = '#403332';
          c.textAlign = 'center';
          c.font = (en ? '16' : '17') + 'px dbpen, sans-serif';
          c.fillText(names[i], 0, 47, 82);
          c.restore();
        };
        let last = 0,
          quiet = false;
        function draw(t, reduced) {
          last = t;
          quiet = reduced;
          const r = (a, d) => (reduced ? Number(t >= a) : 0.5 - 0.5 * Math.cos(Math.PI * clamp((t - a) / d)));
          const zoom = r(0.5, 1.6) - r(7.32, 0.86);
          const scale = 0.4915 + 0.182 * zoom;
          scene.style.transform = 'translate(' + (-5 - 6 * zoom) + 'px,' + -22 * zoom + 'px) scale(' + scale + ')';
          const plan = r(2.54, 0.48) - r(7.38, 0.33),
            done = r(12.08, 0.42);
          sheet.style.opacity = plan;
          sheet.style.transform = 'translateY(' + (1 - plan) * 56 + 'px)';
          finish.style.opacity = done;
          finish.style.transform = 'translateY(' + (1 - done) * 24 + 'px)';
          if (!(before.naturalWidth && after.naturalWidth)) return;
          c.clearRect(0, 0, 1360, 997);
          if (t >= 11.7) {
            c.drawImage(after, 0, 0);
            return;
          }
          if (t < 0.46) return;
          c.save();
          c.globalAlpha = r(0.46, 0.32);
          // 三个盒子保持原有外观。重排时仅重绘图标区域。
          const patch = (x, y, w, h, a, b) => {
            const g = c.createLinearGradient(x, y, x + 70, y + h);
            g.addColorStop(0, a);
            g.addColorStop(1, b);
            c.fillStyle = g;
            rounded(x, y, w, h, 8);
            c.fill();
          };
          patch(65, 137, 414, 265, '#f8eddf', '#f6e7d3');
          patch(561, 137, 329, 265, '#f7dce8', '#f7d3e7');
          const box = r(7.79, 0.51);
          if (box > 0) {
            c.save();
            c.globalAlpha = box;
            c.translate(1120, 207);
            c.scale(0.87 + 0.13 * box, 0.87 + 0.13 * box);
            c.translate(-1120, -207);
            c.drawImage(after, 936, 45, 362, 347, 936, 45, 362, 347);
            patch(994, 136, 250, 176, '#e2f2e8', '#ddecdf');
            c.restore();
          }
          const order = targets
            .map((_, i) => i)
            .filter((i) => !pick.includes(i))
            .concat(pick);
          for (const i of order) {
            const [sx, sy] = position(i),
              [tx, ty] = position(targets[i]);
            const j = pick.indexOf(i);
            const u = j < 0 ? r(10.22, 0.59) : r(8.22 + j * 0.37, 0.83);
            const hi = j < 0 ? 0 : r(0.94 + j * 0.21, 0.23) - r(7.65, 0.42);
            const lift = j < 0 ? 0 : Math.sin(Math.PI * u);
            const x = lerp(sx, tx, u),
              y = lerp(sy, ty, u) - lift * (j % 2 ? 97 : 68);
            drawIcon(i, x, y, 1 + lift * 0.55 + 0.09 * hi, hi);
          }
          c.restore();
          if (t > 11.48) {
            c.save();
            c.globalAlpha = r(11.48, 0.22);
            c.drawImage(after, 0, 0);
            c.restore();
          }
        }
        before.onload = after.onload = () => draw(last, quiet);
        before.src = path + 'proposal.webp';
        after.src = path + 'result.webp';
        draw(0, false);
        return draw;
      },
    };
  };
})();
