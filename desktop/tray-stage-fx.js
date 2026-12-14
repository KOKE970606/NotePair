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

    function spawnBonk(cx, cy) {
      const el = document.createElement('div');
      el.className = 'fx-bonk';
      el.style.left = `${cx}px`;
      el.style.top = `${cy}px`;
      const file = host.FX.bonk[Math.floor(Math.random() * host.FX.bonk.length)];
      const img = document.createElement('img');
      img.src = host.art(file);
      img.alt = '';
      el.appendChild(img);
      host.stage.appendChild(el);
      window.setTimeout(() => el.remove(), 250);
    }

    return { GLASS_ANIMS, playBoxAnim, spawnPopRing, spawnDropSparks, spawnBonk };
  }

  window.trayStageFx = { create };
})();
