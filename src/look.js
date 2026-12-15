/* ============================================================
   look.js — 場景的樣子：光、天空、雲、海、場外的沙灘、裝飾（見 開發筆記 D019；浪來時海面漲 D029）
   classic script，掛在 window.Look。座標：網格 (gx, gy, gz) → 世界 (gx - NX/2, gy, gz - NZ/2)
   ============================================================ */
(function () {
'use strict';

/* ---------- 沙的材質：頂點顏色（mesher 算的）＋細沙顆粒＋濕的地方比較亮滑＋偶爾一點閃光 ---------- */
function sandMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWet;\nvarying float vWet;\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWet = aWet;\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWet;\nvarying vec3 vWPos;\n' +
        'float sbHash(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }')
      .replace('#include <color_fragment>', '#include <color_fragment>\n' +
        'float sbG = sbHash(floor(vWPos * 2.7));\nfloat sbG2 = sbHash(floor(vWPos * 0.9) + 7.0);\n' +
        'diffuseColor.rgb *= 0.935 + 0.1 * sbG + 0.05 * sbG2;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.45, vWet * vWet);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' +
        'float sbS = step(0.9993, sbHash(floor(vWPos * 4.0) + 3.0)) * (1.0 - vWet);\n' +
        'totalEmissiveRadiance += vec3(1.0, 0.95, 0.8) * sbS * 0.3;');
  };
  return m;
}

/* ---------- 水窪的材質：半透明、亮亮的、表面有小波紋 ---------- */
function waterMaterial(uTime, sea) {
  const m = new THREE.MeshStandardMaterial({
    color: 0x2aa9f0, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.82,
    emissive: 0x0a3d6e, emissiveIntensity: 0.45, depthWrite: false,
  });
  /* aWet：附近有多少水（mesher 算的，見 D017）。0 的地方是乾沙，丟掉不畫；岸邊慢慢變透明 */
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime;
    sh.uniforms.uMask = sea.uMask; sh.uniforms.uOff = sea.uOff; sh.uniforms.uGrid = sea.uGrid;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWet;\nvarying float vWf;\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWf = aWet;\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWf;\nvarying vec3 vWPos;\nuniform float uTime;\nuniform sampler2D uMask;\nuniform vec2 uOff;\nuniform vec2 uGrid;')
      // 浪來時，水到海面高的那幾柱交給海的 shader 畫（跟網格外的海連成一片，見 D032）
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vWf < 0.08) discard;\n' +
        'if (texture2D(uMask, (vWPos.xz + uOff + 0.5) / uGrid).r >= 0.5) discard;')
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' +
        'normal = normalize(normal + vec3(sin(vWPos.x * 1.1 + uTime * 2.3) * 0.07 + sin(vWPos.z * 0.7 - uTime * 1.3) * 0.05, 0.0,' +
        ' cos(vWPos.z * 1.3 + uTime * 1.9) * 0.07 + cos(vWPos.x * 0.6 + uTime * 1.1) * 0.05));')
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n' +
        'float wf = pow(1.0 - abs(dot(normalize(vViewPosition), normal)), 3.0);\n' +
        'gl_FragColor.rgb += vec3(0.6, 0.85, 1.0) * wf * 0.22;\ngl_FragColor.a = min(1.0, gl_FragColor.a + wf * 0.2) * smoothstep(0.08, 0.55, vWf);');
  };
  return m;
}

/* 地形公式寫成 GLSL（跟 sim.js 的 baseH 一樣，海的深淺、浪花要用）；座標一樣先換成原本 128×128 網格的座標（D038） */
function baseHGlsl(w) {
  const f = (v) => v.toFixed(4);
  return 'float baseH(vec2 g){ g -= vec2(' + f((w.NX - 128) / 2) + ', ' + f(w.NZ - 128) + '); float h = ' + f(w.base) + '; float zz = g.y - ' + f(128 - 34) + '; if (zz > 0.0) h -= zz * 0.2;' +
    ' h += 0.9 * sin(g.x * 0.061 + 1.3) * sin(g.y * 0.047 + 0.4) + 0.5 * sin(g.x * 0.13 + g.y * 0.09);' +
    ' return max(h, ' + f(w.seaY - 14) + '); }';
}

function build(renderer, scene, world, sim) {
  const NX = world.NX, NZ = world.NZ;
  const uTime = { value: 0 };
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;      // r185 的 PCFSoftShadowMap 已棄用，會自動退回這個

  const HORIZON = new THREE.Color(0xdff3fb);
  scene.fog = new THREE.Fog(HORIZON, 320, 900);

  /* 光：天空藍＋沙子反光的半球光、暖暖的太陽（影子打在玩的範圍內） */
  scene.add(new THREE.HemisphereLight(0xd4ecff, 0xf6dcae, 1.25));
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.7);
  sun.position.set(-75, 130, -45);
  sun.target.position.set(0, 15, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  // 影子的範圍蓋住整個玩的範圍再多 30 格（原本 128 格時 ±95；網格放大之後跟著放大，見 D038）。
  // near 1：範圍角落蓋高的城堡離太陽比較近，20 會被切掉
  const shR = Math.max(world.NX, world.NZ) / 2 + 31;
  sc.left = -shR; sc.right = shR; sc.top = shR; sc.bottom = -shR; sc.near = 1; sc.far = 400;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.5; sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  /* 天空：上面藍、地平線淡、太陽那邊暖暖的一團 */
  const sunDir = sun.position.clone().normalize();
  /* 顏色都用 THREE.Color 傳（會轉成線性），shader 最後再轉回 sRGB 輸出 */
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1400, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    uniforms: { uSun: { value: sunDir }, uHor: { value: HORIZON },
                uMid: { value: new THREE.Color(0x8fd2f6) }, uTop: { value: new THREE.Color(0x4aa6ec) },
                uGlow: { value: new THREE.Color(0xffe2b0) } },
    vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'varying vec3 vD; uniform vec3 uSun; uniform vec3 uHor; uniform vec3 uMid; uniform vec3 uTop; uniform vec3 uGlow;\n' +
      'void main(){ float h = max(vD.y, 0.0);\n' +
      ' vec3 c = mix(uHor, uMid, smoothstep(0.0, 0.22, h));\n' +
      ' c = mix(c, uTop, smoothstep(0.22, 0.85, h));\n' +
      ' float s = max(dot(normalize(vD), uSun), 0.0);\n' +
      ' c += uGlow * pow(s, 20.0) * 0.35 + vec3(1.0, 0.97, 0.9) * pow(s, 700.0) * 1.5;\n' +
      ' if (vD.y < 0.0) c = uHor; gl_FragColor = vec4(c, 1.0);\n' +
      ' #include <colorspace_fragment>\n }',
  }));
  sky.renderOrder = -10;
  scene.add(sky);

  /* 雲：一團一團圓圓的（Q 版） */
  const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xdde9f5, emissiveIntensity: 0.55, fog: false });
  const ball = new THREE.SphereGeometry(1, 18, 12);
  const clouds = [];
  const rnd = mulberry(7);
  for (let k = 0; k < 9; k++) {
    const g = new THREE.Group();
    const n = 4 + Math.floor(rnd() * 4);
    for (let j = 0; j < n; j++) {
      const m = new THREE.Mesh(ball, cloudMat);
      const s = 14 + rnd() * 16;
      m.scale.set(s, s * 0.78, s);
      m.position.set((j - n / 2) * 17 + rnd() * 6, (1 - Math.abs(j - n / 2) / n) * 10 + rnd() * 4, rnd() * 10);
      g.add(m);
    }
    const a = (k / 9) * Math.PI * 1.2 + 0.4 + rnd() * 0.3;
    const d = 620 + rnd() * 220;
    g.position.set(Math.cos(a) * d, 140 + rnd() * 110, Math.sin(a) * d);
    g.lookAt(0, g.position.y, 0);
    clouds.push({ g, speed: 0.5 + rnd() * 0.6, a, d });
    scene.add(g);
  }

  /* 場外的沙灘：同一支地形公式，網格範圍裡壓低一點藏在可玩的沙面底下 */
  const sandMat = sandMaterial();
  const coast = [];               // 浪打得到的那些點（靠海的斜坡上、地形低於海平面＋10）：浪來過就跟網格裡一樣變濕（見 D029）
  let groundGeo = null;
  {
    const SP = 4, EXT = 640, n = EXT * 2 / SP + 1;
    const pos = new Float32Array(n * n * 3), nrm = new Float32Array(n * n * 3), col = new Float32Array(n * n * 3), wet = new Float32Array(n * n);
    const tmp = new Float32Array(3);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = -EXT + i * SP, z = -EXT + j * SP;
      const gx = x + NX / 2, gz = z + NZ / 2;
      let h = sim.baseH(world, gx, gz);
      const inside = gx > 0 && gx < NX && gz > 0 && gz < NZ;
      const deep = gx >= 8 && gx <= NX - 8 && gz >= 8 && gz <= NZ - 8;
      const o = (j * n + i) * 3;
      const hx = sim.baseH(world, gx + 1, gz) - sim.baseH(world, gx - 1, gz);
      const hz = sim.baseH(world, gx, gz + 1) - sim.baseH(world, gx, gz - 1);
      const l = Math.hypot(hx, 2, hz);
      nrm[o] = -hx / l; nrm[o + 1] = 2 / l; nrm[o + 2] = -hz / l;
      const wt = sim.wetAt(world, Math.ceil(h), h) / 255;
      const under = h < world.seaY ? Math.min(1, (world.seaY - h) / 3) : 0;
      SandMesher.sandColor(tmp, 0, Math.min(1, wt + under), 0.5, 1 - under * 0.12, i, 0, j);
      col[o] = tmp[0]; col[o + 1] = tmp[1]; col[o + 2] = tmp[2];
      wet[j * n + i] = Math.min(1, wt + under);
      if (gz > NZ - 40 && h < world.seaY + 10 && h >= world.seaY) coast.push({ k: j * n + i, i, j, h, wet: Math.min(1, wt + under) });
      // 網格裡由格子的沙畫，這張地面要藏在底下。離邊 8 格以上直接壓到網格底下（原本只降 3 格：坑挖得比 3 格深，
      // 這張地面就像一片蓋子蓋住坑底和坑裡的水，連通管的另一個坑漲上來的水看不到，見 開發筆記 D037）
      if (deep) h = -4; else if (inside) h -= 0.3;
      pos[o] = x; pos[o + 1] = h; pos[o + 2] = z;
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let q = 0;
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aWet', new THREE.BufferAttribute(wet, 1));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    const ground = new THREE.Mesh(g, sandMat);
    ground.receiveShadow = true;
    scene.add(ground);
    groundGeo = g;
  }
  /* 網格外的沙：地形低於 level 的點都變濕（level 很低＝回到一開始的樣子）。網格裡的沙由格子的濕度決定，這裡補網格外的 */
  const tmpC = new Float32Array(3);
  let wetUpTo = -1e9;
  function setWetUpTo(level) {
    if (level === wetUpTo) return;
    wetUpTo = level;
    const col = groundGeo.attributes.color.array, wet = groundGeo.attributes.aWet.array;
    for (const p of coast) {
      // 網格裡的沙面顏色是表面上下 2×2×2 取平均的濕度（上面一半是空氣），濕透的沙看起來沒有全濕那麼深；
      // 這裡用 0.65 跟網格裡濕透的沙顏色最接近（D032 讀畫面的像素比過 0.5、0.65）
      const v = p.h < level ? Math.max(p.wet, 0.65) : p.wet;
      SandMesher.sandColor(tmpC, 0, v, 0.5, 1, p.i, 0, p.j);
      col[p.k * 3] = tmpC[0]; col[p.k * 3 + 1] = tmpC[1]; col[p.k * 3 + 2] = tmpC[2];
      wet[p.k] = v;
    }
    groundGeo.attributes.color.needsUpdate = true;
    groundGeo.attributes.aWet.needsUpdate = true;
  }

  /* 海的遮罩（見 D032）：網格每一柱一格，浪來的時候「水到海面高」的柱子是 255。
     海的 shader 只在這些柱子畫進網格裡，水窪的材質在這些柱子讓開——浪水跟網格外的海用同一支 shader 畫，接得起來。
     平常（沒浪）全是 0：網格裡的水照舊用水窪的材質。 */
  const maskData = new Uint8Array(NX * NZ);
  const maskTex = new THREE.DataTexture(maskData, NX, NZ, THREE.RedFormat, THREE.UnsignedByteType);
  maskTex.magFilter = maskTex.minFilter = THREE.LinearFilter;
  maskTex.needsUpdate = true;
  const colBase = new Float32Array(NX * NZ);
  for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) colBase[z * NX + x] = sim.baseH(world, x, z);
  let maskOn = false;
  function setSeaMask(active, lv) {
    if (!active) {
      if (maskOn) { maskData.fill(0); maskTex.needsUpdate = true; maskOn = false; }
      return;
    }
    maskOn = true;
    const y = Math.floor(lv + 0.25);             // 海面往下 0.25 格那一點在哪一層
    const ok = y >= 0 && y < world.NY;
    for (let z = 0; z < NZ; z++) for (let x = 0; x < NX; x++) {
      const c = z * NX + x;
      // 海的 shader 本身在地形高過海面 0.4 的地方不畫，這裡也不交給它（不然兩邊都不畫）
      maskData[c] = ok && lv - colBase[c] > -0.3 && world.A[(y * NZ + z) * NX + x] >= 40 ? 255 : 0;
    }
    maskTex.needsUpdate = true;
  }
  const seaShared = { uMask: { value: maskTex }, uOff: { value: new THREE.Vector2(NX / 2, NZ / 2) }, uGrid: { value: new THREE.Vector2(NX, NZ) } };

  /* 海：顏色、透明度、浪花都看地形的深淺（GLSL 裡重算 baseH） */
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(1800, 1800, 180, 180), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uTime, uSun: { value: sunDir }, uHor: { value: HORIZON }, uSea: { value: world.seaY }, uSea0: { value: world.seaY },
                uPool: { value: new THREE.Color(0x4fb8ee) },
                uOff: seaShared.uOff, uGrid: seaShared.uGrid, uMask: seaShared.uMask,
                uShallow: { value: new THREE.Color(0x7fe6dc) }, uMid: { value: new THREE.Color(0x35c0d8) },
                uDeep: { value: new THREE.Color(0x1f86c8) }, uSky: { value: new THREE.Color(0xc8ecff) } },
    vertexShader: 'uniform float uTime; varying vec3 vW; varying vec3 vN;\n' +
      'void main(){ vec4 wp = modelMatrix * vec4(position, 1.0);\n' +
      ' float a = 0.22 * sin(wp.x * 0.05 + uTime * 1.1) + 0.16 * sin(wp.z * 0.07 - uTime * 1.4) + 0.08 * sin((wp.x + wp.z) * 0.15 + uTime * 2.2);\n' +
      ' wp.y += a;\n' +
      ' vN = normalize(vec3(-(0.011 * cos(wp.x * 0.05 + uTime * 1.1) + 0.012 * cos((wp.x + wp.z) * 0.15 + uTime * 2.2)), 1.0,' +
      ' -(0.0112 * cos(wp.z * 0.07 - uTime * 1.4) + 0.012 * cos((wp.x + wp.z) * 0.15 + uTime * 2.2))));\n' +
      ' vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }',
    fragmentShader: 'uniform float uTime; uniform vec3 uSun; uniform vec3 uHor; uniform float uSea; uniform float uSea0; uniform vec3 uPool; uniform vec2 uOff; uniform vec2 uGrid; uniform sampler2D uMask;\n' +
      'uniform vec3 uShallow; uniform vec3 uMid; uniform vec3 uDeep; uniform vec3 uSky;\n' +
      'varying vec3 vW; varying vec3 vN;\n' + baseHGlsl(world) + '\n' +
      'float hsh(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n' +
      'float nse(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);' +
      ' return mix(mix(hsh(i), hsh(i + vec2(1, 0)), f.x), mix(hsh(i + vec2(0, 1)), hsh(i + vec2(1, 1)), f.x), f.y); }\n' +
      'void main(){ float d = uSea - baseH(vW.xz + uOff);\n' +
      ' if (d < -0.4) discard;\n' +
      // 網格裡面：只畫「水到海面高」的那幾柱（遮罩），其他的由格子自己畫——被城牆擋住的地方才不會有海（見 D029、D032）
      ' vec2 gg = vW.xz + uOff; if (gg.x > 0.0 && gg.x < uGrid.x - 1.0 && gg.y > 0.0 && gg.y < uGrid.y - 1.0 && texture2D(uMask, (gg + 0.5) / uGrid).r < 0.5) discard;\n' +
      ' vec3 c = mix(uShallow, uMid, smoothstep(0.0, 3.0, d)); c = mix(c, uDeep, smoothstep(3.0, 14.0, d));\n' +
      ' vec3 V = normalize(cameraPosition - vW); vec3 N = normalize(vN + vec3(nse(vW.xz * 0.25 + uTime * 0.3) - 0.5, 0.0, nse(vW.zx * 0.25 - uTime * 0.25) - 0.5) * 0.12);\n' +
      ' float fr = pow(1.0 - max(dot(V, N), 0.0), 4.0);\n' +
      ' c = mix(c, uSky, fr * 0.5);\n' +
      ' float sp = pow(max(dot(reflect(-uSun, N), V), 0.0), 120.0); c += vec3(1.0, 0.95, 0.85) * sp * 1.4;\n' +
      ' float wave = 0.45 * sin(uTime * 0.9 + vW.x * 0.035) + 0.25 * sin(uTime * 1.7 + vW.x * 0.11);\n' +
      ' float foam = smoothstep(0.9 + wave * 0.5, 0.15, d) * (0.55 + 0.45 * nse(vW.xz * 0.6 + uTime * 0.5));\n' +
      ' float ring = smoothstep(0.08, 0.0, abs(d - (1.6 + wave))) * 0.7 * nse(vW.xz * 0.9 - uTime * 0.4);\n' +
      ' c = mix(c, vec3(1.0), clamp(foam + ring, 0.0, 1.0));\n' +
      ' float a = mix(0.42, 0.93, smoothstep(0.0, 5.0, d)); a = max(a, clamp(foam + ring, 0.0, 1.0)); a *= smoothstep(-0.4, 0.05, d);\n' +
      // 浪漲上來的時候，淺淺的那片海藍一點、不透明一點，看得出水衝上沙灘（見 D029）
      ' float rise = smoothstep(0.3, 2.0, uSea - uSea0) * smoothstep(0.0, 0.5, d); c = mix(c, uPool, rise * 0.55); a = max(a, 0.8 * rise);\n' +
      ' float fogF = smoothstep(320.0, 900.0, length(cameraPosition - vW)); c = mix(c, uHor, fogF);\n' +
      ' gl_FragColor = vec4(c, a);\n' +
      ' #include <tonemapping_fragment>\n #include <colorspace_fragment>\n }',
  }));
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = world.seaY;
  sea.renderOrder = 2;
  scene.add(sea);

  addProps(scene, world, sim, rnd);

  return {
    uTime, sandMat, sun,
    waterMat: waterMaterial(uTime, seaShared),
    /* 浪來的時候海面跟著漲（見 D029）：網格外的海用這個高度畫，岸邊的浪花跟著往上走 */
    setSeaLevel(h) { sea.position.y = h; sea.material.uniforms.uSea.value = h; },
    setSeaMask, get maskData() { return maskData; },
    get seaLevel() { return sea.position.y; },
    setWetUpTo, get wetUpTo() { return wetUpTo; },
    update(t) {
      uTime.value = t;
      for (const c of clouds) {
        c.a += c.speed * 0.00004;
        c.g.position.x = Math.cos(c.a) * c.d; c.g.position.z = Math.sin(c.a) * c.d;
        c.g.lookAt(0, c.g.position.y, 0);
      }
    },
  };
}

function mulberry(a) {
  return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
function plastic(color, rough) { return new THREE.MeshStandardMaterial({ color, roughness: rough != null ? rough : 0.38, metalness: 0 }); }
function shadowed(o) { o.traverse(m => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } }); return o; }

/* ---------- 裝飾：陽傘、毛巾、海灘球、椰子樹、海星、貝殼（都放在玩的範圍外） ---------- */
function addProps(scene, w, sim, rnd) {
  const NX = w.NX, NZ = w.NZ;
  const groundY = (x, z) => sim.baseH(w, x + NX / 2, z + NZ / 2);
  // 下面的位置是照原本 128×128 的網格（世界座標 ±64、靠海那邊 z = 64）擺在外面的。網格放大之後（D038），
  // 先移到同一塊地形上，在原本範圍左右、內陸那邊外面的，再往外推放大的那一段，才不會擺進玩的範圍裡
  const ex = (NX - 128) / 2, ez = NZ - 128;
  const out = (x, z) => [x < -64 ? x - ex : x > 64 ? x + ex : x, z + NZ / 2 - 64 - (z < -64 ? ez : 0)];

  // 陽傘
  {
    const g = new THREE.Group();
    const cone = new THREE.ConeGeometry(17, 6, 16, 1, true);
    const cc = new Float32Array(cone.attributes.position.count * 3);
    const red = new THREE.Color(0xff5d6c), white = new THREE.Color(0xfff7ec);
    for (let i = 0; i < cone.attributes.position.count; i++) {
      const x = cone.attributes.position.getX(i), z = cone.attributes.position.getZ(i);
      const seg = Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 16 + 0.5) % 2;
      const c = seg ? red : white; cc[i * 3] = c.r; cc[i * 3 + 1] = c.g; cc[i * 3 + 2] = c.b;
    }
    cone.setAttribute('color', new THREE.BufferAttribute(cc, 3));
    const canopy = new THREE.Mesh(cone.toNonIndexed(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide, flatShading: true }));
    canopy.position.y = 25;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 26, 10), plastic(0xfafafa, 0.5));
    pole.position.y = 13;
    const knob = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 8), plastic(0xff5d6c));
    knob.position.y = 28.3;
    g.add(canopy, pole, knob);
    g.rotation.z = 0.12;
    const [ux, uz] = out(-92, -26);
    g.position.set(ux, groundY(ux, uz) - 1, uz);
    scene.add(shadowed(g));
    // 毛巾
    const towel = new THREE.BoxGeometry(16, 0.5, 30, 1, 1, 10);
    const tc = new Float32Array(towel.attributes.position.count * 3);
    const blue = new THREE.Color(0x58b9ff), yel = new THREE.Color(0xffe066);
    for (let i = 0; i < towel.attributes.position.count; i++) {
      const c = Math.floor((towel.attributes.position.getZ(i) + 15) / 3.01) % 2 ? blue : yel;
      tc[i * 3] = c.r; tc[i * 3 + 1] = c.g; tc[i * 3 + 2] = c.b;
    }
    towel.setAttribute('color', new THREE.BufferAttribute(tc, 3));
    const tw = new THREE.Mesh(towel.toNonIndexed(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    const [wx, wz] = out(-84, -14);
    tw.position.set(wx, groundY(wx, wz) + 0.1, wz);
    tw.rotation.y = 0.25;
    tw.receiveShadow = true;
    scene.add(tw);
  }
  // 海灘球
  {
    const geo = new THREE.SphereGeometry(4.5, 32, 20);
    const cols = [0xff5d6c, 0xffffff, 0xffd23f, 0xffffff, 0x45b7ff, 0xffffff].map(c => new THREE.Color(c));
    const cc = new Float32Array(geo.attributes.position.count * 3);
    for (let i = 0; i < geo.attributes.position.count; i++) {
      const x = geo.attributes.position.getX(i), y = geo.attributes.position.getY(i), z = geo.attributes.position.getZ(i);
      const c = Math.abs(y) > 4.2 ? cols[1] : cols[Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 6) % 6];
      cc[i * 3] = c.r; cc[i * 3 + 1] = c.g; cc[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cc, 3));
    const b = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3 }));
    const [bx, bz] = out(86, 8);
    b.position.set(bx, groundY(bx, bz) + 4.2, bz);
    b.rotation.set(0.4, 0.3, 0.2);
    scene.add(shadowed(b));
  }
  // 椰子樹
  for (const [x0, z0, s, r] of [[-150, -120, 1, 0.3], [165, -105, 0.9, -0.4], [-210, 30, 1.1, 0.1]]) {
    const [x, z] = out(x0, z0);
    const g = new THREE.Group();
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0xb98552, roughness: 0.9 });
    let px = 0, py = 0;
    for (let k = 0; k < 9; k++) {
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(2.0 - k * 0.1, 2.4 - k * 0.1, 5.2, 10), trunkMat);
      px += k * 0.18; py += 4.9;
      seg.position.set(px, py, 0); seg.rotation.z = -0.05 - k * 0.02;
      g.add(seg);
    }
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4cc46a, roughness: 0.6 });
    for (let k = 0; k < 7; k++) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 8), leafMat);
      leaf.scale.set(13, 1.1, 3.6);
      const a = (k / 7) * Math.PI * 2;
      leaf.position.set(px + Math.cos(a) * 10, py + 1.5 - 2.5, Math.sin(a) * 10);
      leaf.rotation.set(0, -a, -0.45);
      g.add(leaf);
    }
    for (let k = 0; k < 3; k++) {
      const nut = new THREE.Mesh(new THREE.SphereGeometry(1.6, 12, 8), new THREE.MeshStandardMaterial({ color: 0x7a4b2a, roughness: 0.7 }));
      nut.position.set(px + Math.cos(k * 2.1) * 2, py - 1.5, Math.sin(k * 2.1) * 2);
      g.add(nut);
    }
    g.scale.setScalar(s);
    g.rotation.y = r;
    g.position.set(x, groundY(x, z) - 0.5, z);
    scene.add(shadowed(g));
  }
  // 海星、貝殼
  const starShape = new THREE.Shape();
  for (let k = 0; k < 10; k++) {
    const a = k / 10 * Math.PI * 2 + Math.PI / 2, r = k % 2 ? 1.2 : 3;
    if (k === 0) starShape.moveTo(Math.cos(a) * r, Math.sin(a) * r); else starShape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  const starGeo = new THREE.ExtrudeGeometry(starShape, { depth: 0.5, bevelEnabled: true, bevelThickness: 0.5, bevelSize: 0.5, bevelSegments: 3 });
  starGeo.rotateX(-Math.PI / 2);
  const shellGeo = new THREE.SphereGeometry(1.8, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2);
  shellGeo.scale(1, 0.55, 0.9);
  const spots = [[-78, 40, 0xff8a5c], [-74, -58, 0xff6f91], [80, 46, 0xffa94d], [72, -74, 0xff8a5c], [-100, 70, 0xffc6d9], [96, -40, 0xfff0e0],
                 [-30, -84, 0xffc6d9], [36, -88, 0xfff0e0], [-110, -70, 0xff8a5c]];
  spots.forEach(([x0, z0, c], k) => {
    const [x, z] = out(x0, z0);
    const isStar = k % 2 === 0;
    const m = new THREE.Mesh(isStar ? starGeo : shellGeo, plastic(c, 0.55));
    m.position.set(x, groundY(x, z) + (isStar ? 0.6 : 0), z);
    m.rotation.y = rnd() * 6.28;
    m.scale.setScalar(isStar ? 1.2 : 1.4);
    scene.add(shadowed(m));
  });
}

window.Look = { build };
})();
