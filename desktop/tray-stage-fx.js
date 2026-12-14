// 动画层和桌面舞台共用的手绘特效，以及盒子弹一下。不跑物理循环。
(() => {
  const GLASS_ANIMS = ['is-drop-bounce', 'is-jelly-grow', 'is-jelly-shrink', 'is-catching', 'is-limit-bump'];

  function create(host) {
    function playBoxAnim(boxEl, cls) {
      if (!boxEl || host.calmQuery.matches) return;
      boxEl.classList.remove(...GLASS_ANIMS);
      void boxEl.offsetWidth;
      boxEl.classList.add(cls);
      boxEl.addEventListener('animationend', () => boxEl.classList.remove(cls), { once: true });
    }

    function spawnPopRing(cx, cy) {
      if (host.calmQuery.matches) return;
      const ring = document.createElement('div');
      ring.className = 'pop-ring';
      ring.style.left = `${cx}px`;
      ring.style.top = `${cy}px`;
      host.stage.appendChild(ring);
      window.setTimeout(() => ring.remove(), 460);
      if (!host.art) return;
      for (let i = 0; i < 3; i += 1) {
        const ang = (Math.PI * 2 * i) / 3 + Math.random() * 0.6;
        const dist = 24 + Math.random() * 14;
        const b = document.createElement('img');
        b.className = 'bubble-drop';
        b.src = host.art(i === 0 ? host.FX.bubble[0] : host.FX.drop[i % host.FX.drop.length]);
        b.alt = '';
        b.style.width = '16px';
        b.style.height = '16px';
        b.style.left = `${cx - 8}px`;
        b.style.top = `${cy - 8}px`;
        b.style.setProperty('--dx', `${(Math.cos(ang) * dist).toFixed(0)}px`);
        b.style.setProperty('--dy', `${(Math.sin(ang) * dist).toFixed(0)}px`);
        b.style.setProperty('--rot', `${((Math.random() - 0.5) * 40).toFixed(0)}deg`);
        host.stage.appendChild(b);
        window.setTimeout(() => b.remove(), 580);
      }
    }

    function spawnDropSparks(cx, cy) {
      if (host.calmQuery.matches || !host.art) return;
      const offsets = [
        { sx: '-26px', sy: '-24px' },
        { sx: '28px', sy: '-20px' },
        { sx: '-22px', sy: '24px' },
        { sx: '26px', sy: '22px' },
      ];
      offsets.forEach((o, i) => {
        const sp = document.createElement('div');
        sp.className = 'drop-spark';
        sp.style.left = `${cx - 10}px`;
        sp.style.top = `${cy - 10}px`;
        sp.style.setProperty('--sx', o.sx);
        sp.style.setProperty('--sy', o.sy);
        const img = document.createElement('img');
        img.src = host.art(host.FX.spark[i % host.FX.spark.length]);
        img.alt = '';
        sp.appendChild(img);
        host.stage.appendChild(sp);
        window.setTimeout(() => sp.remove(), 500);
      });
    }

    // 起拍间隔和单朵寿命分开。连撞可以叠放，整串共用第一次读到的手感。
    const beats = new WeakMap();
    async function spawnBonk(area, cx, cy, now) {
      if (host.calmQuery.matches) return;
      const last = beats.get(area);
      if (last && now < last.nextAt) return;
      const files = host.FX.bonk;
      const src = host.art(files[Math.floor(Math.random() * files.length)]);
      if (!src) return;
      const img = document.createElement('img');
      img.className = 'fx-bonk';
      img.src = src;
      img.alt = '';
      img.draggable = false;
      // 三小朵共用一层，从同一撞点向四周散开。
      const dust = document.createElement('span');
      dust.className = 'fx-bonk-dust';
      dust.style.setProperty('--puff-art', `url("${src}")`);
      dust.style.rotate = `${Math.round(Math.random() * 360)}deg`;
      dust.style.left = img.style.left = `clamp(34px, ${cx}px, 100% - 34px)`;
      dust.style.top = img.style.top = `clamp(34px, ${cy}px, 100% - 34px)`;
      const beat = { nextAt: Infinity, feel: last?.feel ?? host.getFeel() };
      beats.set(area, beat);
      area.append(dust, img);
      try {
        const [feel] = await Promise.all([beat.feel, img.decode()]);
        if (!feel || !img.isConnected || host.calmQuery.matches) return;
        beat.nextAt = now + feel.bonkIntervalMs;
        dust.animate([
          { offset: 0, opacity: 0, scale: '.52' },
          { offset: .38, opacity: .88, scale: '1.55', easing: 'ease-out' },
          { offset: 1, opacity: 0, scale: '2.15' },
        ], { duration: feel.bonkMs * .54, easing: 'ease-out' });
        // 原地鼓开、回弹、停一拍，最后从撞点向外扩散。
        const motion = img.animate([
          { offset: 0, opacity: 0, transform: 'scale(.36, .25) rotate(-6deg)', easing: 'ease-out' },
          { offset: .18, opacity: .94, transform: 'scale(1.18, 1.12) rotate(2deg)', easing: 'ease-in-out' },
          { offset: .31, opacity: .94, transform: 'scale(.96, 1.02) rotate(-1deg)', easing: 'ease-out' },
          { offset: .44, opacity: .94, transform: 'scale(1) rotate(0deg)' },
          { offset: .55, opacity: .94, transform: 'scale(1) rotate(0deg)', easing: 'cubic-bezier(.25, 0, .35, 1)' },
          { offset: 1, opacity: 0, transform: 'scale(1.5) rotate(0deg)' },
        ], { duration: feel.bonkMs });
        const stop = () => motion.cancel();
        host.calmQuery.addEventListener('change', stop);
        try {
          await motion.finished;
        } finally {
          host.calmQuery.removeEventListener('change', stop);
        }
      } catch (error) {
        if (error.name !== 'AbortError' && error.name !== 'EncodingError') console.warn('碰撞图案未播放', error);
      } finally {
        if (beats.get(area) === beat) beats.delete(area);
        dust.remove();
        img.remove();
      }
    }

    return { GLASS_ANIMS, playBoxAnim, spawnPopRing, spawnDropSparks, spawnBonk };
  }

  window.trayStageFx = { create };
})();
