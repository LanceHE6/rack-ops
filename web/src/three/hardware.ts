import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * 设备与机柜的三维建模。
 *
 * 设计要点：
 * - 设备由「机箱（可拾取，独立材质便于高亮）」+「面板细节（合并成单个几何体，顶点色）」组成，
 *   每台设备只有 2 个 draw call，65 台设备也不会拖慢场景。
 * - 前面板与后面板都做了差异化建模：服务器硬盘位/耳朵/指示灯、交换机的端口阵列与上联笼、
 *   存储的硬盘托架阵列；后面板区分电源、风扇、IO 挡板等。
 * - 所有尺寸都相对设备自身的宽高比生成，1U 与 4U 设备比例协调。
 */

export interface DeviceModelSpec {
  type: string;
  /** 设备宽度（场景单位） */
  w: number;
  /** 设备高度（1U 对应机柜高度的 1/42） */
  h: number;
  /** 设备进深 */
  d: number;
  /** 类型强调色（底部类型条，十六进制） */
  accent: number;
  /** 背面是否留空（有网卡端口建模时不再画电源/风扇等装饰模块，避免网口与其重叠） */
  rearBare?: boolean;
  /** 状态指示灯颜色（健康状态：红=严重 黄=告警 灰=离线 绿=正常） */
  statusColor: number;
  light: boolean;
}

export interface DeviceModel {
  group: THREE.Group;
  /** 拾取用网格（机箱本体） */
  pick: THREE.Mesh;
  /** 机箱材质（用于高亮呼吸） */
  chassisMat: THREE.MeshStandardMaterial;
  /** 状态指示灯材质（自发光，用于告警闪烁） */
  ledMat: THREE.MeshBasicMaterial;
}

interface Palette {
  bezel: number;
  bay: number;
  bayEdge: number;
  slot: number;
  psu: number;
  fan: number;
  ear: number;
  label: number;
}

function palette(light: boolean, accent: number): Palette {
  if (light) {
    return {
      bezel: 0x8b9ab0,
      bay: 0x64748b,
      bayEdge: 0xe8eef5,
      slot: 0x3b4a5f,
      psu: 0x93a2b6,
      fan: 0x6b7b90,
      ear: 0xa7b4c5,
      label: accent,
    };
  }
  return {
    bezel: 0x161f2c,
    bay: 0x2b3a4d,
    bayEdge: 0x7d8ea6,
    slot: 0x04070c,
    psu: 0x37455c,
    fan: 0x1b2636,
    ear: 0x1e2a3a,
    label: accent,
  };
}

const detailMatCache = new Map<string, THREE.MeshStandardMaterial>();
function detailMaterial(light: boolean): THREE.MeshStandardMaterial {
  const key = light ? 'light' : 'dark';
  let m = detailMatCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.35, roughness: 0.55 });
    detailMatCache.set(key, m);
  }
  return m;
}

/** 生成一个已平移、带顶点色的立方体几何体 */
function box(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(Math.max(w, 0.0008), Math.max(h, 0.0008), Math.max(d, 0.0008));
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const count = g.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** 前面板：服务器（硬盘位 + 耳朵 + 指示灯）。
 *  尺寸全部按设备自身宽高比例推导，换任何尺寸都不会失真。 */
function serverFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const earW = W * 0.037;
  const earD = W * 0.019;
  const dz = W * 0.007;
  const gapX = W * 0.007;
  const gapY = H * 0.05;
  // 两侧挂耳
  geos.push(box(earW, H * 0.98, earD, -(W / 2 - earW / 2), 0, z - dz, p.ear));
  geos.push(box(earW, H * 0.98, earD, W / 2 - earW / 2, 0, z - dz, p.ear));
  // 硬盘位：左侧 58% 区域，行数随高度
  const effRows = H / W > 0.13 ? 4 : H / W > 0.09 ? 2 : 1;
  const cols = 4;
  const zoneW = W * 0.58;
  const bw = zoneW / cols - gapX;
  const bh = (H * 0.82) / effRows - gapY;
  for (let r = 0; r < effRows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.42 + bw / 2 + c * (bw + gapX);
      const y = -H * 0.41 + bh / 2 + r * (bh + gapY);
      geos.push(box(bw, bh, W * 0.014, x, y, z, p.bay));
      geos.push(box(bw * 0.92, bh * 0.14, W * 0.007, x, y + bh / 2 - bh * 0.12, z + W * 0.009, p.bayEdge));
    }
  }
  // 右侧：散热网格 + 一列状态指示灯
  geos.push(box(W * 0.2, H * 0.66, W * 0.009, W * 0.3, 0, z, p.fan));
  for (let i = 0; i < 4; i++) {
    const y = H * 0.3 - i * (H * 0.2);
    geos.push(box(W * 0.024, H * 0.2, W * 0.012, W * 0.42, y, z + W * 0.012, i < 2 ? 0x22c55e : p.label));
  }
  return geos;
}

/** 前面板：交换机（端口阵列 + 上联笼） */
function switchFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const earW = W * 0.035;
  const earD = W * 0.018;
  const dz = W * 0.007;
  geos.push(box(earW, H * 0.98, earD, -(W / 2 - earW / 2), 0, z - dz, p.ear));
  geos.push(box(earW, H * 0.98, earD, W / 2 - earW / 2, 0, z - dz, p.ear));
  const rows = H / W > 0.08 ? 2 : 1;
  const cols = 8;
  const zoneW = W * 0.7;
  const pw = zoneW / cols - W * 0.005;
  const ph = (H * 0.72) / rows - H * 0.04;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.44 + pw / 2 + c * (pw + W * 0.005);
      const y = -H * 0.32 + ph / 2 + r * (ph + H * 0.04);
      geos.push(box(pw, ph, W * 0.014, x, y, z, p.slot));
      geos.push(box(pw * 0.74, ph * 0.2, W * 0.007, x, y + ph * 0.32, z + W * 0.009, p.bayEdge));
      geos.push(box(pw * 0.5, ph * 0.16, W * 0.006, x, y - ph * 0.3, z + W * 0.009, 0x22c55e));
    }
  }
  // 右侧上联光笼 + 指示灯
  geos.push(box(W * 0.05, H * 0.3, W * 0.012, W * 0.36, H * 0.14, z, p.slot));
  geos.push(box(W * 0.05, H * 0.3, W * 0.012, W * 0.36, -H * 0.24, z, p.slot));
  geos.push(box(W * 0.02, H * 0.25, W * 0.007, W * 0.44, H * 0.3, z + W * 0.009, 0x22c55e));
  return geos;
}

/** 前面板：存储（硬盘托架阵列 + 把手） */
function storageFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const earW = W * 0.035;
  const earD = W * 0.018;
  const dz = W * 0.007;
  geos.push(box(earW, H * 0.98, earD, -(W / 2 - earW / 2), 0, z - dz, p.ear));
  geos.push(box(earW, H * 0.98, earD, W / 2 - earW / 2, 0, z - dz, p.ear));
  const ratio = H / W;
  const rows = ratio > 0.42 ? 3 : ratio > 0.24 ? 2 : 1;
  const cols = 4;
  const cw = (W * 0.9) / cols - W * 0.01;
  const ch = (H * 0.86) / rows - H * 0.05;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.45 + cw / 2 + c * (cw + W * 0.01);
      const y = -H * 0.43 + ch / 2 + r * (ch + H * 0.05);
      geos.push(box(cw, ch, W * 0.014, x, y, z, p.bay));
      geos.push(box(cw * 0.26, ch * 0.6, W * 0.009, x - cw * 0.3, y, z + W * 0.009, p.bayEdge));
      geos.push(box(W * 0.018, H * 0.14, W * 0.007, x + cw * 0.34, y + ch * 0.26, z + W * 0.012, 0x22c55e));
      geos.push(box(cw * 0.5, H * 0.05, W * 0.006, x + cw * 0.2, y - ch * 0.32, z + W * 0.009, p.bayEdge));
    }
  }
  return geos;
}

/** 有网卡的服务器背面：端口在观察者右侧（设备局部 -X），左侧补上电源/风扇等装饰模块（互不重叠） */
function serverRearLeftModules(p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const depth = W * 0.014;
  const dz = W * 0.007;

  // 两块电源模块：横向 0.1125~0.2675W / 0.3025~0.4575W，中间留 3.5% 间隙
  for (const sx of [0.19, 0.38]) {
    geos.push(box(W * 0.155, H * 0.74, W * 0.019, W * sx, 0, z, p.psu));
    geos.push(box(W * 0.125, H * 0.10, dz, W * sx, H * 0.24, z - dz, p.bayEdge));
    geos.push(box(W * 0.155, H * 0.05, dz, W * sx, -H * 0.26, z - dz, p.psu));
  }

  // 风扇格栅：0.01~0.09W，与左侧电源模块留出空隙
  geos.push(box(W * 0.08, H * 0.62, depth, W * 0.05, 0, z, p.fan));
  geos.push(box(W * 0.06, H * 0.40, dz, W * 0.05, 0, z - dz, p.bayEdge));

  // 风扇下方的管理/串口小接口（纵向避开风扇与底部类型条）
  geos.push(box(W * 0.06, H * 0.07, dz, W * 0.05, -H * 0.40, z, p.slot));
  return geos;
}

/** 后面板：按类型区分电源 / 风扇 / IO */
function rearPanel(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const depth = W * 0.014;
  const dz = W * 0.007;
  const kind = spec.type;
  if (kind === 'switch') {
    geos.push(box(W * 0.34, H * 0.7, depth, -W * 0.28, 0, z, p.fan));
    geos.push(box(W * 0.03, H * 0.55, W * 0.016, -W * 0.28, 0, z - dz, p.bayEdge));
    geos.push(box(W * 0.2, H * 0.62, depth, W * 0.3, 0, z, p.psu));
    geos.push(box(W * 0.08, H * 0.3, depth, W * 0.05, 0, z, p.slot));
    return geos;
  }
  if (kind === 'storage') {
    for (const sx of [-0.26, 0.26]) {
      geos.push(box(W * 0.3, H * 0.78, W * 0.016, W * sx, 0, z, p.psu));
      geos.push(box(W * 0.26, H * 0.1, dz, W * sx, H * 0.28, z - dz, p.bayEdge));
      geos.push(box(W * 0.1, H * 0.16, dz, W * sx, -H * 0.2, z - dz, p.slot));
    }
    return geos;
  }
  if (kind === 'server') {
    for (const sx of [-0.36, -0.1]) {
      geos.push(box(W * 0.22, H * 0.66, W * 0.019, W * sx, 0, z, p.psu));
      geos.push(box(W * 0.16, H * 0.16, dz, W * sx, H * 0.2, z - dz, p.bayEdge));
    }
    for (let i = 0; i < 3; i++) {
      const x = W * (0.16 + i * 0.11);
      geos.push(box(W * 0.09, H * 0.72, depth, x, 0, z, p.fan));
      geos.push(box(W * 0.07, H * 0.5, dz, x, 0, z - dz, p.bayEdge));
    }
    geos.push(box(W * 0.16, H * 0.3, dz, W * 0.44, -H * 0.2, z, p.slot));
    return geos;
  }
  geos.push(box(W * 0.5, H * 0.6, depth, -W * 0.2, 0, z, p.fan));
  geos.push(box(W * 0.18, H * 0.5, depth, W * 0.3, 0, z, p.psu));
  return geos;
}

/** 构建单台设备模型（1U~4U 自适应） */
export function buildDeviceModel(spec: DeviceModelSpec): DeviceModel {
  const W = spec.w;
  const H = spec.h;
  const D = spec.d;
  const p = palette(spec.light, spec.accent);

  const group = new THREE.Group();

  // 机箱本体：独立材质，用于拾取与高亮
  // 机箱统一中性金属色：类型靠外形/类型条区分，颜色只留给状态灯
  const chassisMat = new THREE.MeshStandardMaterial({
    color: spec.light ? 0xdde6f0 : 0x27313f,
    metalness: 0.45,
    roughness: 0.5,
    emissive: 0x000000,
    emissiveIntensity: 0,
  });
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), chassisMat);
  chassis.userData.deviceId = 0; // 由调用方填充
  group.add(chassis);

  // 前后盖板与细节：合并为单几何体
  const zFront = D / 2;
  const zRear = -D / 2;
  const plateD = W * 0.012;
  const parts: THREE.BufferGeometry[] = [
    box(W * 0.995, H * 0.97, plateD, 0, 0, zFront, p.bezel),
    box(W * 0.995, H * 0.97, plateD, 0, 0, zRear, p.bezel),
  ];
  const faceZ = zFront + plateD * 0.75;
  if (spec.type === 'switch') parts.push(...switchFront(spec, p, W, H, faceZ));
  else if (spec.type === 'storage') parts.push(...storageFront(spec, p, W, H, faceZ));
  else if (spec.type === 'server') parts.push(...serverFront(spec, p, W, H, faceZ));
  else {
    // 其他：通风栅
    for (let i = 0; i < 6; i++) {
      parts.push(box(W * 0.8, H * 0.06, W * 0.008, 0, -H * 0.3 + i * H * 0.12, faceZ, p.bayEdge));
    }
  }
  // 类型强调条：底部一条类型色，远距离也能一眼区分服务器/交换机/存储
  parts.push(box(W * 0.94, Math.max(H * 0.14, W * 0.01), W * 0.012, 0, -H * 0.42, zFront + plateD, spec.accent));
  // 有网卡的设备背面留给真实端口建模；服务器左侧仍补电源/风扇装饰，避免背面太单调
  if (!spec.rearBare) {
    parts.push(...rearPanel(spec, p, W, H, zRear - plateD * 0.75));
  } else if (spec.type === 'server') {
    parts.push(...serverRearLeftModules(p, W, H, zRear - plateD * 0.75));
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (merged) {
    const details = new THREE.Mesh(merged, detailMaterial(spec.light));
    details.userData.isDetail = true;
    group.add(details);
  }

  // 状态指示灯：正面右侧一条竖灯带（未受光材质，颜色随健康状态变化）
  const ledMat = new THREE.MeshBasicMaterial({ color: spec.statusColor });
  const ledGeo = new THREE.BoxGeometry(Math.max(W * 0.03, W * 0.012), Math.max(H * 0.5, W * 0.02), W * 0.016);
  const led = new THREE.Mesh(ledGeo, ledMat);
  led.position.set(W * 0.455, 0, zFront + plateD);
  led.userData.isStatusLed = true;
  group.add(led);

  return { group, pick: chassis, chassisMat, ledMat };
}

export interface RackShellSpec {
  w: number;
  h: number;
  d: number;
  totalU: number;
  light: boolean;
}

export interface RackShell {
  group: THREE.Group;
  /** 拾取用网格（透明机箱轮廓） */
  pick: THREE.Mesh;
  /** 立体框架材质（用于机柜高亮） */
  frameMat: THREE.MeshStandardMaterial;
}

/**
 * 构建机柜外壳：四角立柱 + 顶底盖 + 侧板 + 前玻璃门 + 后打孔门 + 内部导轨，
 * 让机柜从任意角度都有结构感（旧实现是一个实心方块，后面是平的）。
 */
export function buildRackShell(spec: RackShellSpec): RackShell {
  const { w, h, d, light } = spec;
  const group = new THREE.Group();

  const frameMat = new THREE.MeshStandardMaterial({
    color: light ? 0xc3cddd : 0x62758c,
    metalness: light ? 0.2 : 0.55,
    roughness: light ? 0.75 : 0.4,
    emissive: light ? 0x8fa4c2 : 0x1a2740,
    emissiveIntensity: light ? 0.05 : 0.14,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: light ? 0x8fa0b6 : 0x2a3548,
    metalness: light ? 0.25 : 0.6,
    roughness: light ? 0.7 : 0.4,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: light ? 0xdbe6f4 : 0x9fc4ff,
    metalness: 0.1,
    roughness: 0.1,
    transparent: true,
    opacity: light ? 0.2 : 0.06,
    depthWrite: false,
  });

  const post = 0.035;                       // 立柱 35mm
  // 四角立柱
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(post, h, post), frameMat);
      g.position.set(sx * (w / 2 - post / 2), h / 2, sz * (d / 2 - post / 2));
      group.add(g);
    }
  }
  // 顶盖与底座
  const capGeo = new THREE.BoxGeometry(w + 0.04, 0.05, d + 0.04);   // 顶/底盖 50mm
  const bottomCap = new THREE.Mesh(capGeo, darkMat);
  bottomCap.position.y = 0.025;
  group.add(bottomCap);
  const topCap = new THREE.Mesh(capGeo, darkMat);
  topCap.position.y = h + 0.025;
  group.add(topCap);

  // 侧板（半透明，可透视内部设备）
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.02, h * 0.97, d * 0.97), glassMat);
    side.position.set(sx * (w / 2), h / 2, 0);
    group.add(side);
  }

  // 前玻璃门 + 门框
  const frontDoor = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.94, h * 0.94), glassMat);
  frontDoor.position.set(0, h / 2, d / 2 + 0.012);
  group.add(frontDoor);
  const frontFrame = new THREE.Mesh(new THREE.BoxGeometry(w * 0.96, 0.035, 0.025), frameMat);
  frontFrame.position.set(0, 0.06, d / 2 + 0.014);
  group.add(frontFrame);
  const frontTopFrame = frontFrame.clone();
  frontTopFrame.position.y = h - 0.06;
  group.add(frontTopFrame);
  // 机柜背面保持敞开（不装后罩、走线栏）：可直接看到设备背面

  // 内部安装导轨（左右各一条竖向 + 刻度横档示意）
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.025, h * 0.95, 0.025), darkMat);
    rail.position.set(sx * (w * 0.43), h / 2, d * 0.36);
    group.add(rail);
  }

  // 拾取用透明机箱（不渲染像素但参与射线检测）
  const pickMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const pick = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), pickMat);
  pick.position.y = h / 2;
  group.add(pick);

  return { group, pick, frameMat };
}

export function disposeHardwareCache() {
  detailMatCache.forEach((m) => m.dispose());
  detailMatCache.clear();
}

/** 设备导轨：按设备高度与进深生成左右一对 L 形托轨（立板贴柜柱 + 水平托板垫在设备底部） */
export interface DeviceRailSpec {
  /** 设备高度（米） */
  h: number;
  /** 设备进深（米） */
  d: number;
  /** 机柜内侧半宽（米），即两立柱之间的净宽的一半 */
  innerHalf: number;
  /** 设备半宽（米） */
  devHalf: number;
  light: boolean;
}

export function buildDeviceRails(spec: DeviceRailSpec): THREE.Group {
  const group = new THREE.Group();
  const color = spec.light ? 0x93a2b5 : 0x3c4a5e;
  const mat = new THREE.MeshStandardMaterial({ color, metalness: 0.5, roughness: 0.55 });

  const flangeT = 0.008;          // 立板厚 8mm
  const shelfT = 0.010;           // 托板厚 10mm
  const flangeX = spec.innerHalf - flangeT / 2;
  const shelfX = Math.min(spec.innerHalf, spec.devHalf + 0.022) - 0.0135;
  const shelfW = Math.max(0.018, spec.innerHalf - spec.devHalf + 0.002);

  const geos: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) {
    // 立板：贴着柜柱，高度略低于设备
    geos.push(box(flangeT, spec.h * 0.94, spec.d * 0.96, sx * flangeX, 0, 0, color));
    // 托板：水平垫在设备底部
    geos.push(box(shelfW, shelfT, spec.d, sx * shelfX, -spec.h / 2 - shelfT / 2, 0, color));
    // 前端挂耳挡块：让导轨和设备前部有连接感
    geos.push(box(shelfW * 0.9, spec.h * 0.18, 0.012, sx * shelfX, -spec.h / 4, spec.d / 2 - 0.008, color));
  }
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  mat.dispose();
  if (merged) {
    const mesh = new THREE.Mesh(merged, detailMaterial(spec.light));
    mesh.userData.isRails = true;
    group.add(mesh);
  }
  return group;
}
