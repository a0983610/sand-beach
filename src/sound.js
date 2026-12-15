/* ============================================================
   sound.js — 音效：全部用 Web Audio 現場合成，不用音檔（見 開發筆記 D025）
   classic script，掛在 window.Sound。瀏覽器要等使用者按過一次才肯出聲，所以第一次按滑鼠、按鍵盤才開 AudioContext。
   一次性的聲音：Sound.play('dig')；按住一直響的（倒水、耙沙、搖篩子）：每幀 Sound.loop('water'／'rake'／'sift'／null）。
   每個聲音是一支 voice(ac, dest, t0, opt)：給離線的 OfflineAudioContext 也能畫（e2e 用來驗真的有聲音）。
   ============================================================ */
(function () {
'use strict';

const MUTE_KEY = 'sand-beach.mute';
const VOLUME = 0.55;

/* 白噪音：每個 AudioContext 做一份，沙沙、水聲、浪都從它濾出來 */
const noiseOf = new WeakMap();
function noise(ac) {
  let b = noiseOf.get(ac);
  if (!b) {
    b = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
    const d = b.getChannelData(0);
    let s = 7;
    for (let i = 0; i < d.length; i++) { s = (s * 16807) % 2147483647; d[i] = s / 1073741823.5 - 1; }
    noiseOf.set(ac, b);
  }
  return b;
}
/* 一段濾過的噪音：attack 秒爬上去、decay 秒掉下來 */
function burst(ac, dest, t0, o) {
  const src = ac.createBufferSource();
  src.buffer = noise(ac); src.loop = true;
  const f = ac.createBiquadFilter();
  f.type = o.type || 'bandpass'; f.Q.value = o.q != null ? o.q : 0.9;
  f.frequency.setValueAtTime(o.f0, t0);
  if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t0 + o.attack + o.decay);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(o.gain, t0 + o.attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.attack + o.decay);
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(t0, Math.random() * 1.5); src.stop(t0 + o.attack + o.decay + 0.05);
}
/* 一個音：頻率從 f0 滑到 f1 */
function tone(ac, dest, t0, o) {
  const osc = ac.createOscillator();
  osc.type = o.wave || 'sine';
  osc.frequency.setValueAtTime(o.f0, t0);
  if (o.f1) osc.frequency.exponentialRampToValueAtTime(o.f1, t0 + (o.slide || o.attack + o.decay));
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(o.gain, t0 + o.attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.attack + o.decay);
  osc.connect(g); g.connect(dest);
  osc.start(t0); osc.stop(t0 + o.attack + o.decay + 0.05);
}

/* ---------- 一次性的聲音 ---------- */
const VOICES = {
  // 挖一鏟：沙沙兩下（濕沙比較悶）
  dig(ac, d, t, o) {
    const f = o && o.wet ? 900 : 1700;
    burst(ac, d, t, { f0: f, f1: f * 0.7, q: 0.8, gain: 0.5, attack: 0.01, decay: 0.16 });
    burst(ac, d, t + 0.07, { f0: f * 1.2, q: 0.8, gain: 0.3, attack: 0.01, decay: 0.12 });
  },
  scoop(ac, d, t) { burst(ac, d, t, { f0: 2200, f1: 1400, q: 0.7, gain: 0.35, attack: 0.01, decay: 0.14 }); },
  // 倒出來：嘩～往下沉
  dump(ac, d, t) { burst(ac, d, t, { type: 'lowpass', f0: 1400, f1: 300, q: 0.5, gain: 0.55, attack: 0.03, decay: 0.38 }); },
  // 小手拍：低低的噗
  pat(ac, d, t) {
    tone(ac, d, t, { f0: 150, f1: 60, gain: 0.55, attack: 0.005, decay: 0.12 });
    burst(ac, d, t, { type: 'lowpass', f0: 700, q: 0.4, gain: 0.25, attack: 0.004, decay: 0.07 });
  },
  // 裝水：嘩啦＋咕嚕咕嚕
  fill(ac, d, t) {
    burst(ac, d, t, { f0: 1300, f1: 700, q: 0.6, gain: 0.45, attack: 0.02, decay: 0.4 });
    for (let k = 0; k < 4; k++) tone(ac, d, t + 0.08 + k * 0.07, { f0: 350 + k * 90, f1: 900 + k * 150, gain: 0.18, attack: 0.005, decay: 0.06 });
  },
  // 模具脫模：啵＋叮叮叮
  stamp(ac, d, t) {
    tone(ac, d, t, { f0: 260, f1: 820, slide: 0.07, gain: 0.5, attack: 0.005, decay: 0.12 });
    [1047, 1319, 1568].forEach((f, k) => tone(ac, d, t + 0.12 + k * 0.08, { wave: 'triangle', f0: f, gain: 0.16, attack: 0.005, decay: 0.35 }));
  },
  // 放小東西：叮
  deco(ac, d, t) {
    tone(ac, d, t, { wave: 'triangle', f0: 880, gain: 0.25, attack: 0.004, decay: 0.25 });
    tone(ac, d, t + 0.05, { wave: 'triangle', f0: 1320, gain: 0.15, attack: 0.004, decay: 0.3 });
  },
  // 拿起小東西：啵（往下）
  pick(ac, d, t) { tone(ac, d, t, { f0: 900, f1: 320, slide: 0.09, gain: 0.35, attack: 0.004, decay: 0.12 }); },
  // 小手抓起來：啵（往上）（D034）
  grab(ac, d, t) { tone(ac, d, t, { f0: 320, f1: 880, slide: 0.08, gain: 0.32, attack: 0.004, decay: 0.12 }); },
  // 放下去：輕輕的咚
  drop(ac, d, t) {
    tone(ac, d, t, { f0: 420, f1: 180, slide: 0.08, gain: 0.3, attack: 0.004, decay: 0.12 });
    burst(ac, d, t, { type: 'lowpass', f0: 900, q: 0.4, gain: 0.15, attack: 0.004, decay: 0.08 });
  },
  // 小螃蟹被抓：吱吱吱（三聲很高很短的）
  crab(ac, d, t) {
    for (let k = 0; k < 3; k++) tone(ac, d, t + k * 0.08, { wave: 'square', f0: 2100 + k * 250, f1: 1500, slide: 0.05, gain: 0.07, attack: 0.003, decay: 0.05 });
  },
  // 上一步：咻（倒著）
  undo(ac, d, t) {
    tone(ac, d, t, { wave: 'triangle', f0: 1100, f1: 330, slide: 0.22, gain: 0.25, attack: 0.01, decay: 0.24 });
    burst(ac, d, t, { f0: 3000, f1: 900, q: 0.6, gain: 0.12, attack: 0.02, decay: 0.2 });
  },
  // 拍照：喀嚓
  photo(ac, d, t) {
    burst(ac, d, t, { type: 'highpass', f0: 2500, q: 0.5, gain: 0.45, attack: 0.002, decay: 0.03 });
    burst(ac, d, t + 0.09, { type: 'highpass', f0: 1800, q: 0.5, gain: 0.4, attack: 0.002, decay: 0.05 });
  },
  // 浪來了：轟～嘩～（約 4 秒，跟 sim 的浪一樣長）
  wave(ac, d, t) {
    burst(ac, d, t, { type: 'lowpass', f0: 250, f1: 1600, q: 0.6, gain: 0.5, attack: 1.2, decay: 0.05 });
    burst(ac, d, t + 1.2, { type: 'lowpass', f0: 1600, f1: 250, q: 0.6, gain: 0.5, attack: 0.05, decay: 2.8 });
    burst(ac, d, t + 1.1, { f0: 3500, f1: 1200, q: 0.5, gain: 0.18, attack: 0.15, decay: 1.6 });
  },
  // 小東西被浪帶走：咕嚕（越來越低）（D039）
  plop(ac, d, t) { for (let k = 0; k < 3; k++) tone(ac, d, t + k * 0.09, { f0: 520 - k * 110, f1: 760 - k * 150, slide: 0.05, gain: 0.22, attack: 0.004, decay: 0.07 }); },
  // 小按鈕：輕輕的啵
  click(ac, d, t) { tone(ac, d, t, { f0: 520, f1: 760, slide: 0.04, gain: 0.18, attack: 0.003, decay: 0.07 }); },
};

/* ---------- 按住一直響的：一條噪音一直開著，不用的時候音量 0 ---------- */
const LOOPS = {
  water: { f: 1100, q: 0.7, gain: 0.32, lfo: 3.5, depth: 500 },     // 嘩啦啦（濾波器一直晃，像水在冒泡）
  rake:  { f: 2600, q: 1.2, gain: 0.22, lfo: 11, depth: 900 },      // 刷刷刷
  sift:  { f: 5200, q: 0.6, gain: 0.16, lfo: 8, depth: 1500 },      // 細細的沙沙
  trench: { f: 1300, q: 0.8, gain: 0.3, lfo: 6, depth: 500 },       // 水道鏟：低一點、厚一點的刮沙聲（D035）
};

let ac = null, master = null, broken = false;
let muted = false;
try { muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (e) { /* 不能存就算了 */ }
const played = {};               // 每種聲音叫過幾次（測試看接線用）
const loopNodes = {};
let loopNow = null;

function ensure() {
  if (ac || broken) { if (ac && ac.state === 'suspended') ac.resume(); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    ac = new AC();
    master = ac.createGain();
    master.gain.value = muted ? 0 : VOLUME;
    master.connect(ac.destination);
    startSea();
  } catch (e) { broken = true; ac = null; }
}
/* 背景的海浪聲：很小聲，慢慢一起一伏 */
function startSea() {
  const src = ac.createBufferSource(); src.buffer = noise(ac); src.loop = true;
  const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; f.Q.value = 0.3;
  const g = ac.createGain(); g.gain.value = 0.05;
  const lfo = ac.createOscillator(); lfo.frequency.value = 0.11;
  const lg = ac.createGain(); lg.gain.value = 0.04;
  lfo.connect(lg); lg.connect(g.gain);
  src.connect(f); f.connect(g); g.connect(master);
  src.start(); lfo.start();
}
function loopNode(kind) {
  let n = loopNodes[kind];
  if (n) return n;
  const L = LOOPS[kind];
  const src = ac.createBufferSource(); src.buffer = noise(ac); src.loop = true;
  const f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = L.f; f.Q.value = L.q;
  const lfo = ac.createOscillator(); lfo.frequency.value = L.lfo;
  const lg = ac.createGain(); lg.gain.value = L.depth;
  lfo.connect(lg); lg.connect(f.frequency);
  const g = ac.createGain(); g.gain.value = 0;
  src.connect(f); f.connect(g); g.connect(master);
  src.start(0, Math.random() * 1.5); lfo.start();
  n = loopNodes[kind] = { g, level: L.gain };
  return n;
}

const Sound = {
  /* 第一次按滑鼠、按鍵盤時叫（瀏覽器規定要有使用者動作才能出聲） */
  unlock: ensure,
  play(name, opt) {
    played[name] = (played[name] || 0) + 1;
    if (!ac || !VOICES[name]) return;
    try { VOICES[name](ac, master, ac.currentTime + 0.005, opt); } catch (e) { /* 一個聲音壞掉不影響玩 */ }
  },
  /* 每幀叫一次：現在該響哪一種（null＝都不響）；換的時候淡入淡出，不會喀一聲 */
  loop(kind) {
    if (kind) played['loop:' + kind] = (played['loop:' + kind] || 0) + (kind === loopNow ? 0 : 1);
    if (kind === loopNow) return;
    if (ac) {
      const t = ac.currentTime;
      if (loopNow && loopNodes[loopNow]) { const g = loopNodes[loopNow].g.gain; g.cancelScheduledValues(t); g.setTargetAtTime(0, t, 0.06); }
      if (kind && LOOPS[kind]) { const n = loopNode(kind); n.g.gain.cancelScheduledValues(t); n.g.gain.setTargetAtTime(n.level, t, 0.04); }
    }
    loopNow = kind;
  },
  get muted() { return muted; },
  setMuted(m) {
    muted = !!m;
    try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { /* 不能存就算了 */ }
    if (master) master.gain.setTargetAtTime(muted ? 0 : VOLUME, ac.currentTime, 0.03);
  },
  /* 給測試用：每種聲音叫過幾次、現在是不是開著、master 的音量 */
  get played() { return played; },
  get state() { return ac ? ac.state : (broken ? 'broken' : 'off'); },
  get level() { return master ? master.gain.value : 0; },
  voice: (name, ctx, dest, t0, opt) => VOICES[name](ctx, dest, t0, opt),
  names: Object.keys(VOICES),
};

window.Sound = Sound;
})();
