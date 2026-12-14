// 外送平台前端共用：地圖、圖片縮圖、狀態文字（搭配 ../common.js 的 App）
const Food = {
  STATUS: {
    pending: ['待付款', 'warn'], paid: ['等待外送員接單', 'warn'], accepted: ['外送員前往商家', 'ok'],
    picked_up: ['外送中', 'ok'], delivered: ['已送達', 'ok'], cancelled: ['已取消', 'off'], refunded: ['已退款', 'off'],
  },
  VEHICLE: { scooter: '🛵 機車', bicycle: '🚲 腳踏車', car: '🚗 汽車', walk: '🚶 步行' },
  DEFAULT_CENTER: [25.0418, 121.5436], // 台北

  badge(s) { const [t, c] = this.STATUS[s] || [s, '']; return `<span class="badge ${c}">${t}</span>`; },
  km(m) { return m < 1000 ? `${m} 公尺` : `${(m / 1000).toFixed(1)} 公里`; },
  img(kind, item, fallback = '🍱') {
    return item.has_image ? `<img src="/api/food/images/${kind}/${item.id}?v=${encodeURIComponent(item.updated_at || '')}" alt="" loading="lazy">` : fallback;
  },

  /** 取得目前位置（Promise<{lat,lng,accuracy}>） */
  locate(opts = {}) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('此裝置不支援定位'));
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
        (e) => reject(new Error(e.code === 1 ? '請允許存取位置' : '無法取得位置')),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000, ...opts });
    });
  },

  map(el, center = this.DEFAULT_CENTER, zoom = 15) {
    const m = L.map(el, { zoomControl: true, attributionControl: true }).setView(center, zoom);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    return m;
  },

  marker(map, latlng, emoji, cls = '') {
    return L.marker(latlng, { icon: L.divIcon({ className: '', html: `<div class="emoji-marker ${cls}">${emoji}</div>`, iconSize: [32, 32], iconAnchor: [16, 28] }) }).addTo(map);
  },

  /**
   * 位置選擇器：地圖中央有固定的圖釘，拖動地圖決定位置。
   * 回傳 { get(): {lat,lng}, set(lat,lng), map }
   */
  picker(el, initial) {
    el.classList.add('pin');
    const map = this.map(el, initial ? [initial.lat, initial.lng] : this.DEFAULT_CENTER, initial ? 17 : 13);
    const api = {
      map,
      get: () => { const c = map.getCenter(); return { lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6) }; },
      set: (lat, lng) => map.setView([lat, lng], 17),
      async locateMe() {
        try { const p = await Food.locate(); api.set(p.lat, p.lng); } catch (e) { App.toast(e.message); }
      },
    };
    return api;
  },

  /** 手機照片縮小成 JPEG data URL（約 30~150KB） */
  async resizeImage(file, max = 640) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('無法讀取圖片')); i.src = url; });
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.82, 0.7, 0.55, 0.4]) {
        const d = c.toDataURL('image/jpeg', q);
        if (d.length < 280 * 1024) return d;
      }
      throw new Error('圖片太大');
    } finally { URL.revokeObjectURL(url); }
  },

  ago(ms) {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    return s < 60 ? `${s} 秒前` : `${Math.round(s / 60)} 分鐘前`;
  },
};
