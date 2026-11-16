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
  /** 类型强调色（十六进制） */
  accent: number;
  light: boolean;
}

export interface DeviceModel {
  group: THREE.Group;
  /** 拾取用网格（机箱本体） */
  pick: THREE.Mesh;
  /** 机箱材质（用于高亮呼吸） */
  chassisMat: THREE.MeshStandardMaterial;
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
      bezel: 0x5b6b82,
      bay: 0x334155,
      bayEdge: 0xdbe3ec,
      slot: 0x1e293b,
      psu: 0x64748b,
      fan: 0x475569,
      ear: 0x94a3b8,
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

/** 前面板：服务器（硬盘位 + 耳朵 + 指示灯） */
function serverFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  // 两侧耳朵（挂耳）
  geos.push(box(0.032, H * 0.98, 0.016, -(W / 2 - 0.016), 0, z - 0.004, p.ear));
  geos.push(box(0.032, H * 0.98, 0.016, W / 2 - 0.016, 0, z - 0.004, p.ear));
  // 硬盘位：左侧 60% 区域，按高度决定行数
  const rows = H > 0.11 ? 4 : H > 0.075 ? 2 : 1;
  const cols = 4;
  const zoneW = W * 0.58;
  const bw = zoneW / cols - 0.006;
  const bh = (H * 0.82) / rows - 0.004;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.42 + bw / 2 + c * (bw + 0.006);
      const y = -H * 0.41 + bh / 2 + r * (bh + 0.004);
      geos.push(box(bw, bh, 0.012, x, y, z, p.bay));
      geos.push(box(bw * 0.92, bh * 0.14, 0.006, x, y + bh / 2 - bh * 0.12, z + 0.008, p.bayEdge));
    }
  }
  // 右侧：散热网格 + 一列状态指示灯（绿=正常 橙=告警）
  geos.push(box(W * 0.2, H * 0.66, 0.008, W * 0.3, 0, z, p.fan));
  for (let i = 0; i < 4; i++) {
    const y = H * 0.3 - i * (H * 0.2);
    geos.push(box(0.02, 0.016, 0.01, W * 0.42, y, z + 0.01, i === 0 ? 0x22c55e : i === 1 ? 0x22c55e : i === 2 ? p.label : 0x22c55e));
  }
  return geos;
}

/** 前面板：交换机（端口阵列 + 上联笼） */
function switchFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  geos.push(box(0.03, H * 0.98, 0.014, -(W / 2 - 0.015), 0, z - 0.004, p.ear));
  geos.push(box(0.03, H * 0.98, 0.014, W / 2 - 0.015, 0, z - 0.004, p.ear));
  const rows = H > 0.075 ? 2 : 1;
  const cols = 8;
  const zoneW = W * 0.7;
  const pw = zoneW / cols - 0.004;
  const ph = (H * 0.72) / rows - 0.004;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.44 + pw / 2 + c * (pw + 0.004);
      const y = -H * 0.32 + ph / 2 + r * (ph + 0.004);
      geos.push(box(pw, ph, 0.012, x, y, z, p.slot));
      geos.push(box(pw * 0.74, ph * 0.2, 0.006, x, y + ph * 0.32, z + 0.008, p.bayEdge)); // 端口卡扣
      geos.push(box(pw * 0.5, ph * 0.16, 0.005, x, y - ph * 0.3, z + 0.008, 0x22c55e)); // 链路灯
    }
  }
  // 右侧两个上联光笼 + 指示灯
  geos.push(box(W * 0.05, H * 0.3, 0.01, W * 0.36, H * 0.14, z, p.slot));
  geos.push(box(W * 0.05, H * 0.3, 0.01, W * 0.36, -H * 0.24, z, p.slot));
  geos.push(box(0.016, 0.01, 0.006, W * 0.44, H * 0.3, z + 0.004, 0x22c55e));
  return geos;
}

/** 前面板：存储（硬盘托架阵列 + 把手） */
function storageFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  geos.push(box(0.03, H * 0.98, 0.014, -(W / 2 - 0.015), 0, z - 0.004, p.ear));
  geos.push(box(0.03, H * 0.98, 0.014, W / 2 - 0.015, 0, z - 0.004, p.ear));
  const rows = H > 0.11 ? 3 : H > 0.07 ? 2 : 1;
  const cols = 4;
  const cw = (W * 0.9) / cols - 0.008;
  const ch = (H * 0.86) / rows - 0.006;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.45 + cw / 2 + c * (cw + 0.008);
      const y = -H * 0.43 + ch / 2 + r * (ch + 0.006);
      geos.push(box(cw, ch, 0.012, x, y, z, p.bay));
      geos.push(box(cw * 0.26, ch * 0.6, 0.008, x - cw * 0.3, y, z + 0.008, p.bayEdge)); // 把手
      geos.push(box(0.014, 0.012, 0.006, x + cw * 0.34, y + ch * 0.26, z + 0.01, 0x22c55e)); // 单盘状态灯
      geos.push(box(cw * 0.5, 0.006, 0.005, x + cw * 0.2, y - ch * 0.32, z + 0.008, p.bayEdge));
    }
  }
  return geos;
}

/** 后面板：按类型区分电源 / 风扇 / IO */
function rearPanel(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const kind = spec.type;
  if (kind === 'switch') {
    // 交换机后部：风扇阵列 + 电源
    geos.push(box(W * 0.34, H * 0.7, 0.008, -W * 0.28, 0, z, p.fan));
    geos.push(box(W * 0.03, H * 0.55, 0.012, -W * 0.28, 0, z - 0.004, p.bayEdge));
    geos.push(box(W * 0.2, H * 0.62, 0.008, W * 0.3, 0, z, p.psu));
    geos.push(box(W * 0.08, H * 0.3, 0.008, W * 0.05, 0, z, p.slot));
    return geos;
  }
  if (kind === 'storage') {
    // 存储后部：双控制器 + 双电源
    for (const sx of [-0.26, 0.26]) {
      geos.push(box(W * 0.3, H * 0.78, 0.01, W * sx, 0, z, p.psu));
      geos.push(box(W * 0.26, H * 0.1, 0.006, W * sx, H * 0.28, z - 0.004, p.bayEdge));
      geos.push(box(W * 0.1, H * 0.16, 0.006, W * sx, -H * 0.2, z - 0.004, p.slot));
    }
    return geos;
  }
  if (kind === 'server') {
    // 服务器后部：双电源 + 风扇墙 + PCIe 挡板
    for (const sx of [-0.36, -0.1]) {
      geos.push(box(W * 0.22, H * 0.66, 0.012, W * sx, 0, z, p.psu));
      geos.push(box(W * 0.16, H * 0.16, 0.006, W * sx, H * 0.2, z - 0.004, p.bayEdge));
    }
    // 风扇墙（三格）
    for (let i = 0; i < 3; i++) {
      const x = W * (0.16 + i * 0.11);
      geos.push(box(W * 0.09, H * 0.72, 0.008, x, 0, z, p.fan));
      geos.push(box(W * 0.07, H * 0.5, 0.004, x, 0, z - 0.004, p.bayEdge));
    }
    // PCIe 挡板
    geos.push(box(W * 0.16, H * 0.3, 0.006, W * 0.44, -H * 0.2, z, p.slot));
    return geos;
  }
  // 其他设备：通用散热孔 + 电源接口
  geos.push(box(W * 0.5, H * 0.6, 0.008, -W * 0.2, 0, z, p.fan));
  geos.push(box(W * 0.18, H * 0.5, 0.008, W * 0.3, 0, z, p.psu));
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
  const chassisMat = new THREE.MeshStandardMaterial({
    color: spec.light ? 0xdfe7f1 : 0x222c3b,
    metalness: 0.45,
    roughness: 0.5,
    emissive: spec.accent,
    emissiveIntensity: spec.light ? 0.12 : 0.2,
  });
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), chassisMat);
  chassis.userData.deviceId = 0; // 由调用方填充
  group.add(chassis);

  // 前后盖板与细节：合并为单几何体
  const zFront = D / 2;
  const zRear = -D / 2;
  const parts: THREE.BufferGeometry[] = [
    box(W * 0.995, H * 0.97, 0.006, 0, 0, zFront, p.bezel),
    box(W * 0.995, H * 0.97, 0.006, 0, 0, zRear, p.bezel),
  ];
  if (spec.type === 'switch') parts.push(...switchFront(spec, p, W, H, zFront + 0.004));
  else if (spec.type === 'storage') parts.push(...storageFront(spec, p, W, H, zFront + 0.004));
  else if (spec.type === 'server') parts.push(...serverFront(spec, p, W, H, zFront + 0.004));
  else {
    // 其他：通风栅
    for (let i = 0; i < 6; i++) {
      parts.push(box(W * 0.8, H * 0.06, 0.006, 0, -H * 0.3 + i * H * 0.12, zFront + 0.004, p.bayEdge));
    }
  }
  // 类型强调条：底部一条类型色，远距离也能一眼区分服务器/交换机/存储
  parts.push(box(W * 0.94, Math.max(H * 0.14, 0.006), 0.008, 0, -H * 0.42, zFront + 0.009, spec.accent));
  parts.push(...rearPanel(spec, p, W, H, zRear - 0.004));

  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (merged) {
    const details = new THREE.Mesh(merged, detailMaterial(spec.light));
    details.userData.isDetail = true;
    group.add(details);
  }

  return { group, pick: chassis, chassisMat };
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

/** 机柜后门：打孔钢板的程序化贴图 */
function makeRearDoorTexture(light: boolean): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = light ? '#aebccd' : '#16202f';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = light ? '#6b7a8d' : '#0d1624';
  for (let y = 4; y < size; y += 8) {
    for (let x = 4; x < size; x += 8) {
      ctx.beginPath();
      ctx.arc(x, y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 4);
  return tex;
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
    opacity: light ? 0.07 : 0.06,
    depthWrite: false,
  });

  const post = 0.045;
  // 四角立柱
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(post, h, post), frameMat);
      g.position.set(sx * (w / 2 - post / 2), h / 2, sz * (d / 2 - post / 2));
      group.add(g);
    }
  }
  // 顶盖与底座
  const capGeo = new THREE.BoxGeometry(w + 0.06, 0.06, d + 0.06);
  const bottomCap = new THREE.Mesh(capGeo, darkMat);
  bottomCap.position.y = 0.03;
  group.add(bottomCap);
  const topCap = new THREE.Mesh(capGeo, darkMat);
  topCap.position.y = h + 0.03;
  group.add(topCap);

  // 侧板（半透明，可透视内部设备）
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.012, h * 0.97, d * 0.97), glassMat);
    side.position.set(sx * (w / 2), h / 2, 0);
    group.add(side);
  }

  // 前玻璃门 + 门框
  const frontDoor = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.94, h * 0.94), glassMat);
  frontDoor.position.set(0, h / 2, d / 2 + 0.01);
  group.add(frontDoor);
  const frontFrame = new THREE.Mesh(new THREE.BoxGeometry(w * 0.96, 0.03, 0.02), frameMat);
  frontFrame.position.set(0, h * 0.03 + 0.03, d / 2 + 0.012);
  group.add(frontFrame);
  const frontTopFrame = frontFrame.clone();
  frontTopFrame.position.y = h - 0.03;
  group.add(frontTopFrame);
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.22, 0.02), darkMat);
  handle.position.set(w * 0.42, h * 0.55, d / 2 + 0.02);
  group.add(handle);

  // 后打孔门（半透明，可透视看到设备背面）+ 完整门框 + 大把手 + 走线束
  const rearTex = makeRearDoorTexture(light);
  const rearMat = new THREE.MeshStandardMaterial({
    map: rearTex,
    metalness: light ? 0.15 : 0.5,
    roughness: light ? 0.8 : 0.45,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const rearDoor = new THREE.Mesh(new THREE.PlaneGeometry(w * 0.92, h * 0.92), rearMat);
  rearDoor.position.set(0, h / 2, -d / 2 - 0.01);
  rearDoor.rotation.y = Math.PI;
  group.add(rearDoor);

  // 后门门框：上下横梁 + 左右立柱
  const barH = new THREE.BoxGeometry(w * 0.96, 0.035, 0.03);
  const barV = new THREE.BoxGeometry(0.035, h * 0.96, 0.03);
  const rearTopBar = new THREE.Mesh(barH, frameMat);
  rearTopBar.position.set(0, h - 0.04, -d / 2 - 0.015);
  group.add(rearTopBar);
  const rearBottomBar = new THREE.Mesh(barH, frameMat);
  rearBottomBar.position.set(0, h * 0.03, -d / 2 - 0.015);
  group.add(rearBottomBar);
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(barV, frameMat);
    post.position.set(sx * (w * 0.46), h / 2, -d / 2 - 0.015);
    group.add(post);
  }
  // 后门把手（竖向长条，明显可见）+ 合页
  const rearHandle = new THREE.Mesh(new THREE.BoxGeometry(0.05, h * 0.32, 0.05), darkMat);
  rearHandle.position.set(-w * 0.4, h * 0.55, -d / 2 - 0.05);
  group.add(rearHandle);
  for (const hy of [h * 0.25, h * 0.75]) {
    const hinge = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.05), darkMat);
    hinge.position.set(w * 0.47, hy, -d / 2 - 0.04);
    group.add(hinge);
  }

  // 后部走线束：底部几束横向线缆 + 竖直束线带
  const cableMat = new THREE.MeshStandardMaterial({ color: light ? 0x64748b : 0x2f3d52, roughness: 0.9 });
  for (let i = 0; i < 4; i++) {
    const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, w * 0.8, 8), cableMat);
    cable.rotation.z = Math.PI / 2;
    cable.position.set(0, h * 0.1 + i * 0.035, -d / 2 + 0.12);
    group.add(cable);
  }
  for (const sx of [-1, 1]) {
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.02, h * 0.2, 0.02), darkMat);
    strap.position.set(sx * (w * 0.3), h * 0.16, -d / 2 + 0.12);
    group.add(strap);
  }

  // 内部安装导轨（左右各一条竖向 + 刻度横档示意）
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.02, h * 0.95, 0.02), darkMat);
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
