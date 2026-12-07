import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ServerRearLayout } from './serverLayouts';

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
  /** 2U 服务器背面版型布局（含电源 / BMC IO / PCIe & OCP 槽位） */
  rearLayout?: ServerRearLayout;
  /** 已被真实端口占用的槽位 ID（未占用槽位将绘制空白挡板） */
  occupiedSlots?: Set<string>;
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

/** 前面板：存储（2U 12 盘 / 4U 24 盘水平托架阵列 + 指示灯） */
function storageFront(spec: DeviceModelSpec, p: Palette, W: number, H: number, z: number) {
  const geos: THREE.BufferGeometry[] = [];
  const earW = W * 0.035;
  const earD = W * 0.018;
  const dz = W * 0.007;
  geos.push(box(earW, H * 0.98, earD, -(W / 2 - earW / 2), 0, z - dz, p.ear));
  geos.push(box(earW, H * 0.98, earD, W / 2 - earW / 2, 0, z - dz, p.ear));
  const ratio = H / W;
  const rows = ratio > 0.32 ? 6 : ratio > 0.16 ? 3 : 1;
  const cols = 4;
  const gx = W * 0.01;
  const gy = H * (rows >= 6 ? 0.025 : 0.05);
  const cw = (W * 0.9) / cols - gx;
  const ch = (H * 0.88) / rows - gy;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = -W * 0.45 + cw / 2 + c * (cw + gx);
      const y = -H * 0.44 + ch / 2 + r * (ch + gy);
      geos.push(box(cw, ch, W * 0.014, x, y, z, p.bay));
      geos.push(box(cw * 0.22, ch * 0.62, W * 0.009, x - cw * 0.33, y, z + W * 0.009, p.bayEdge));
      geos.push(box(cw * 0.08, ch * 0.28, W * 0.007, x + cw * 0.36, y + ch * 0.22, z + W * 0.012, 0x22c55e));
      geos.push(box(cw * 0.54, ch * 0.14, W * 0.006, x + cw * 0.14, y - ch * 0.24, z + W * 0.009, p.bayEdge));
    }
  }
  return geos;
}

function renderRearPsu(
  geos: THREE.BufferGeometry[],
  p: Palette,
  psu: { x: number; y: number; w: number; h: number; variant?: string },
  W: number,
  H: number,
  rearFace: number
) {
  const cx = -psu.x * W;
  const cy = psu.y * H;
  const pw = psu.w * W;
  const ph = psu.h * H;
  geos.push(box(pw, ph, 0.0024, cx, cy, rearFace - 0.0012, p.psu));

  if (!psu.variant) {
    geos.push(box(pw * 0.72, ph * 0.14, 0.0008, cx, cy + ph * 0.25, rearFace - 0.0026, p.bayEdge));
    geos.push(box(pw * 0.14, ph * 0.14, 0.0008, cx - pw * 0.28, cy - ph * 0.22, rearFace - 0.0026, 0x22c55e));
    geos.push(box(pw * 0.36, ph * 0.34, 0.0006, cx + pw * 0.1, cy - ph * 0.1, rearFace - 0.0025, p.slot));
    return;
  }

  // 宏杉存储电源模块：psu_fan_top / psu_grid_top -> 风扇/电网在上(+y)；psu_fan_bottom / psu_grid_bottom -> 风扇/电网在下(-y)
  const coolSign = psu.variant.endsWith('_top') ? 1 : -1;
  const acSign = -coolSign;
  const hasRoundFan = psu.variant.startsWith('psu_fan');

  const coolY = cy + coolSign * ph * 0.22;
  const acY = cy + acSign * ph * 0.22;

  if (hasRoundFan) {
    // 圆形风扇护网轮廓（深色风道底盘 + 上下左右外圈护栏 + 中央竖向拉手梁）
    const fanSize = Math.min(pw * 0.78, ph * 0.40);
    geos.push(box(fanSize, fanSize, 0.0007, cx, coolY, rearFace - 0.0025, p.slot));
    geos.push(box(fanSize * 0.72, fanSize * 0.72, 0.0008, cx, coolY, rearFace - 0.0028, 0x1e293b));
    // 竖向拉手杆
    geos.push(box(fanSize * 0.20, fanSize * 0.92, 0.0011, cx, coolY, rearFace - 0.0032, p.bayEdge));
  } else {
    // 金属网格通风区（3×3 深色通风窗 + 角落绿色电源 LED）
    const gw = pw * 0.76;
    const gh = ph * 0.32;
    geos.push(box(gw, gh, 0.0007, cx, coolY, rearFace - 0.0025, 0x1f2937));
    for (let r = -1; r <= 1; r++) {
      for (let c = -1; c <= 1; c++) {
        geos.push(box(gw * 0.24, gh * 0.22, 0.0008, cx + c * gw * 0.30, coolY + r * gh * 0.28, rearFace - 0.0028, p.slot));
      }
    }
    geos.push(box(pw * 0.14, ph * 0.07, 0.0009, cx + coolSign * pw * 0.26, coolY - coolSign * gh * 0.32, rearFace - 0.0031, 0x22c55e));
  }

  // AC 品字供电插座 + 绿色解锁拨片 + 电源 LED
  const acBoxY = acY - acSign * ph * 0.03;
  geos.push(box(pw * 0.56, ph * 0.22, 0.0008, cx, acBoxY, rearFace - 0.0026, p.slot));
  geos.push(box(pw * 0.10, ph * 0.06, 0.0009, cx, acBoxY + ph * 0.03, rearFace - 0.0030, p.bayEdge));
  geos.push(box(pw * 0.08, ph * 0.05, 0.0009, cx - pw * 0.14, acBoxY - ph * 0.03, rearFace - 0.0030, p.bayEdge));
  geos.push(box(pw * 0.08, ph * 0.05, 0.0009, cx + pw * 0.14, acBoxY - ph * 0.03, rearFace - 0.0030, p.bayEdge));
  // 绿色锁定拨片（与物理镜像方向一致）
  const latchY = acY + acSign * ph * 0.16;
  geos.push(box(pw * 0.48, ph * 0.09, 0.0010, cx - acSign * pw * 0.12, latchY, rearFace - 0.0031, 0x10b981));
  geos.push(box(pw * 0.13, ph * 0.065, 0.0010, cx + acSign * pw * 0.28, latchY, rearFace - 0.0031, 0x22c55e));
}

function renderRearFanModules(
  geos: THREE.BufferGeometry[],
  p: Palette,
  fanModules: { x: number; y: number; w: number; h: number; variant?: string }[],
  W: number,
  H: number,
  rearFace: number
) {
  for (const fan of fanModules) {
    const cx = -fan.x * W;
    const cy = fan.y * H;
    const fw = fan.w * W;
    const fh = fan.h * H;
    const v = fan.variant || '';
    geos.push(box(fw, fh, 0.0022, cx, cy, rearFace - 0.0011, p.fan));

    if (v.startsWith('fan_h_bbu')) {
      // 4U 横置 BBU/风扇抽屉：左右双蜂窝散热点阵 + 拉手 + 绿/灰双状态灯
      const isV2 = v.includes('_v2_');
      const ledOnLeft = v.endsWith('_left');
      // 两块蜂窝点阵
      for (const offsetX of [-fw * 0.16, fw * 0.16]) {
        const gw = fw * 0.22;
        const gh = fh * 0.68;
        geos.push(box(gw, gh, 0.0005, cx + offsetX, cy, rearFace - 0.0023, 0x111827));
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 6; c++) {
            const hx = cx + offsetX - gw * 0.38 + c * (gw * 0.15);
            const hy = cy - gh * 0.30 + r * (gh * 0.30);
            geos.push(box(gw * 0.10, gh * 0.18, 0.0006, hx, hy, rearFace - 0.0026, p.slot));
          }
        }
      }
      if (isV2) {
        // MS5520G2/MSBK55D：两侧竖向拉手 + 绿色锁扣
        for (const side of [-1, 1]) {
          geos.push(box(fw * 0.018, fh * 0.70, 0.0012, cx + side * fw * 0.478, cy, rearFace - 0.0028, 0x10b981));
          geos.push(box(fw * 0.016, fh * 0.62, 0.0012, cx + side * fw * 0.435, cy, rearFace - 0.0028, p.bayEdge));
        }
      } else {
        // MS2500G2-16A：居中横向拉手
        geos.push(box(fw * 0.16, fh * 0.16, 0.0013, cx, cy, rearFace - 0.0029, 0x0f172a));
        geos.push(box(fw * 0.15, fh * 0.06, 0.0014, cx, cy, rearFace - 0.0031, p.bayEdge));
      }
      // 物理左侧在局部坐标是 +X，所以 ledOnLeft 时放在 cx + fw*0.36
      const ledSign = ledOnLeft ? 1 : -1;
      const lx = cx + ledSign * fw * 0.35;
      geos.push(box(fh * 0.18, fh * 0.18, 0.0008, lx, cy - ledSign * fh * 0.18, rearFace - 0.0027, 0x22c55e));
      geos.push(box(fh * 0.18, fh * 0.18, 0.0008, lx, cy + ledSign * fh * 0.18, rearFace - 0.0027, 0x64748b));
    } else if (v.startsWith('fan_v_')) {
      // 2U 竖向风扇模块（MS5520G3 窄款 / MS2500G2-12E 宽款）
      const isLeft = v.endsWith('_left');
      const isWide = v.includes('_wide_');
      const gw = fw * (isWide ? 0.68 : 0.46);
      const gh = fh * 0.72;
      geos.push(box(gw, gh, 0.0005, cx, cy, rearFace - 0.0023, 0x111827));
      const dotCols = isWide ? 4 : 2;
      const dotRows = 6;
      for (let r = 0; r < dotRows; r++) {
        for (let c = 0; c < dotCols; c++) {
          const hx = cx - gw * 0.34 + c * ((gw * 0.68) / Math.max(1, dotCols - 1));
          const hy = cy - gh * 0.40 + r * ((gh * 0.80) / (dotRows - 1));
          geos.push(box(gw * 0.16, gh * 0.08, 0.0006, hx, hy, rearFace - 0.0026, p.slot));
        }
      }
      // 竖向拉手 + 绿色锁扣
      const handleX = cx + (isLeft ? -fw * 0.12 : fw * 0.12);
      geos.push(box(fw * 0.16, fh * 0.74, 0.0012, handleX, cy, rearFace - 0.0029, 0x0f172a));
      const tabX = cx + (isLeft ? -fw * 0.34 : fw * 0.34);
      geos.push(box(fw * 0.14, fh * 0.13, 0.0012, tabX, cy, rearFace - 0.0029, 0x10b981));
      // 状态 LED
      const ledY = isLeft ? cy - fh * 0.32 : cy + fh * 0.32;
      geos.push(box(fw * 0.16, fw * 0.16, 0.0009, cx + (isLeft ? fw * 0.20 : -fw * 0.20), ledY, rearFace - 0.0028, 0x22c55e));
      geos.push(box(fw * 0.16, fw * 0.16, 0.0009, cx + (isLeft ? fw * 0.20 : -fw * 0.20), ledY + (isLeft ? fh * 0.09 : -fh * 0.09), rearFace - 0.0028, 0xfacc15));
    }
  }
}

function renderRearIoBlock(
  geos: THREE.BufferGeometry[],
  p: Palette,
  io: { x: number; y: number; w: number; h: number; variant?: string },
  W: number,
  H: number,
  rearFace: number
) {
  const cx = -io.x * W;
  const cy = io.y * H;
  const iw = io.w * W;
  const ih = io.h * H;
  const v = io.variant || '';

  if (v.startsWith('san_usb')) {
    geos.push(box(iw, ih, 0.0012, cx, cy, rearFace - 0.0006, p.fan));
    geos.push(box(iw * 0.68, ih * 0.78, 0.0008, cx, cy, rearFace - 0.0013, p.bayEdge));
    geos.push(box(iw * 0.42, ih * 0.60, 0.0009, cx, cy, rearFace - 0.0017, p.slot));
    return;
  }
  if (v.startsWith('san_ctrl_leds')) {
    geos.push(box(iw, ih, 0.0012, cx, cy, rearFace - 0.0006, p.fan));
    const isB = v.endsWith('_b');
    const sy = isB ? -1 : 1;
    // 绿 / 黄 / 灰 状态灯与手拧螺丝点缀
    const dotSize = Math.min(iw * 0.14, ih * 0.12);
    geos.push(box(dotSize, dotSize, 0.0008, cx + iw * 0.18, cy - sy * ih * 0.22, rearFace - 0.0016, 0x22c55e));
    geos.push(box(dotSize, dotSize, 0.0008, cx, cy - sy * ih * 0.22, rearFace - 0.0016, 0xf59e0b));
    geos.push(box(dotSize, dotSize, 0.0008, cx - iw * 0.18, cy - sy * ih * 0.22, rearFace - 0.0016, 0x64748b));
    geos.push(box(dotSize * 1.4, dotSize * 1.4, 0.0009, cx - iw * 0.24, cy + sy * ih * 0.16, rearFace - 0.0016, p.bayEdge));
    return;
  }
  if (v.startsWith('san_ctrl_blank')) {
    geos.push(box(iw, ih, 0.0012, cx, cy, rearFace - 0.0006, p.fan));
    geos.push(box(iw * 0.16, ih * 0.22, 0.0010, cx + iw * 0.28, cy, rearFace - 0.0016, p.bayEdge));
    geos.push(box(iw * 0.72, ih * 0.08, 0.0009, cx, cy + (v.endsWith('_b') ? -ih * 0.38 : ih * 0.38), rearFace - 0.0015, p.bayEdge));
    return;
  }

  geos.push(box(iw, ih, 0.0014, cx, cy, rearFace - 0.0007, p.fan));
  // 双 USB 蓝舌接口 + VGA 接口
  geos.push(box(iw * 0.24, ih * 0.24, 0.0007, cx + iw * 0.22, cy + ih * 0.18, rearFace - 0.0016, 0x2563eb));
  geos.push(box(iw * 0.24, ih * 0.24, 0.0007, cx + iw * 0.22, cy - ih * 0.18, rearFace - 0.0016, 0x2563eb));
  geos.push(box(iw * 0.3, ih * 0.56, 0.0007, cx - iw * 0.2, cy, rearFace - 0.0016, 0x1d4ed8));
}

/** 按真实服务器或宏杉 SAN 背面版型绘制：电源、风扇/BBU抽屉、管理口、槽位框与空槽挡板 */
function serverRearFromLayout(
  p: Palette,
  W: number,
  H: number,
  rearFace: number,
  layout: ServerRearLayout,
  occupiedSlots?: Set<string>
) {
  const geos: THREE.BufferGeometry[] = [];
  const isStorage = layout.deviceType === 'storage';

  // 1. 背面系统盘（服务器右上 2×2）
  for (const disk of layout.diskBays) {
    const cx = -disk.x * W;
    const cy = disk.y * H;
    const dw = disk.w * W;
    const dh = disk.h * H;
    geos.push(box(dw, dh, 0.0022, cx, cy, rearFace - 0.0011, p.bay));
    geos.push(box(dw * 0.62, dh * 0.66, 0.0006, cx - dw * 0.04, cy, rearFace - 0.0022, p.slot));
    geos.push(box(dw * 0.14, dh * 0.74, 0.0008, cx + dw * 0.34, cy, rearFace - 0.0025, 0x0ea5e9));
    geos.push(box(dw * 0.07, dh * 0.24, 0.0007, cx - dw * 0.39, cy + dh * 0.2, rearFace - 0.0025, 0x22c55e));
  }

  // 2. 电源模块
  for (const psu of layout.psus) {
    renderRearPsu(geos, p, psu, W, H, rearFace);
  }

  // 3. 风扇 / BBU 抽屉模块（宏杉 SAN）
  if (layout.fanModules?.length) {
    renderRearFanModules(geos, p, layout.fanModules, W, H, rearFace);
  }

  // 4. 固定 IO / 指示灯区
  for (const io of layout.ioBlocks) {
    renderRearIoBlock(geos, p, io, W, H, rearFace);
  }

  // 5. 物理卡槽（空槽画挡板；BMC/MGMT 未占时画 RJ45 轮廓；已占槽位让出 rearFace 给真实网口）
  for (const slot of layout.slots) {
    if (occupiedSlots?.has(slot.id)) {
      continue;
    }
    const cx = -slot.x * W;
    const cy = slot.y * H;
    const sw = slot.w * W;
    const sh = slot.h * H;
    if (slot.kind === 'bmc') {
      geos.push(box(sw * 0.94, sh * 0.9, 0.0012, cx, cy, rearFace - 0.0006, p.fan));
      geos.push(box(0.0156, 0.0115, 0.001, cx, cy, rearFace - 0.0014, p.bayEdge));
      geos.push(box(0.0118, 0.0076, 0.0008, cx, cy, rearFace - 0.0019, p.slot));
      continue;
    }
    if (isStorage) {
      // 存储未配卡槽位使用深色盲板覆盖（对应 MSBK55D / MS2500G2-12E 实拍空槽黑挡板）
      geos.push(box(sw * 0.96, sh * 0.92, 0.0008, cx, cy, rearFace - 0.0004, p.fan));
      geos.push(box(sw * 0.88, sh * 0.78, 0.0010, cx, cy, rearFace - 0.0009, 0x0b111b));
      geos.push(box(sw * 0.05, sh * 0.14, 0.0008, cx + sw * 0.39, cy, rearFace - 0.0015, p.bayEdge));
      geos.push(box(sw * 0.05, sh * 0.14, 0.0008, cx - sw * 0.39, cy, rearFace - 0.0015, p.bayEdge));
      continue;
    }
    geos.push(box(sw * 0.96, sh * 0.9, 0.0006, cx, cy, rearFace - 0.0003, p.slot));
    geos.push(box(sw * 0.88, sh * 0.76, 0.0009, cx, cy, rearFace - 0.0008, p.ear));
    if (slot.orientation === 'vertical') {
      geos.push(box(sw * 0.68, sh * 0.08, 0.0006, cx, cy + sh * 0.36, rearFace - 0.0014, p.bayEdge));
    } else {
      geos.push(box(sw * 0.06, sh * 0.6, 0.0006, cx + sw * 0.41, cy, rearFace - 0.0014, p.bayEdge));
    }
  }

  return geos;
}

/** 1U 交换机左侧带外管理区装饰：Console 蓝框串口 + MGMT 分隔条（保留 MGMT 槽位正中给真实可交互 RJ45） */
function switchRearMgmtBezel(p: Palette, W: number, H: number, rearFace: number) {
  const geos: THREE.BufferGeometry[] = [];
  // 左侧 Console RJ45 口（x = +0.222m ≈ +0.460W）
  const consoleX = W * 0.460;
  geos.push(box(0.020, Math.min(H * 0.64, 0.024), 0.0012, consoleX, 0, rearFace - 0.0006, p.fan));
  geos.push(box(0.0156, 0.0115, 0.001, consoleX, 0, rearFace - 0.0014, 0x0ea5e9));
  geos.push(box(0.0118, 0.0076, 0.0008, consoleX, 0, rearFace - 0.0019, p.slot));

  // Console + MGMT 顶部蓝色标识条与右侧隔离细筋
  geos.push(box(0.056, 0.0022, 0.001, W * 0.428, Math.min(H * 0.36, 0.015), rearFace - 0.0005, 0x0ea5e9));
  geos.push(box(0.0022, Math.min(H * 0.72, 0.030), 0.0012, W * 0.356, 0, rearFace - 0.0006, p.bayEdge));
  return geos;
}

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
  // 服务器与 SAN 存储优先按真实版型绘制背面结构（电源/风扇BBU/BMC/空槽挡板）；其余设备沿用原逻辑
  if ((spec.type === 'server' || spec.type === 'storage') && spec.rearLayout) {
    parts.push(...serverRearFromLayout(p, W, H, zRear - plateD / 2, spec.rearLayout, spec.occupiedSlots));
  } else if (!spec.rearBare) {
    parts.push(...rearPanel(spec, p, W, H, zRear - plateD * 0.75));
  } else if (spec.type === 'server') {
    parts.push(...serverRearLeftModules(p, W, H, zRear - plateD * 0.75));
  } else if (spec.type === 'switch') {
    parts.push(...switchRearMgmtBezel(p, W, H, zRear - plateD / 2));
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
