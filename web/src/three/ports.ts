import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/**
 * 端口与跳线接头的几何建模。
 *
 * 坐标约定（全部为设备局部坐标，1 单位 = 1 米）：
 * - 设备正面朝 +Z、背面朝 -Z；
 * - 端口模型的「口部平面」在 z = 0，笼子/腔体沿 +Z（机箱内侧）延伸，
 *   因此从设备背面（-Z 方向）看过去，口部、金手指、卡扣、模块都正对观察者；
 * - 跳线接头几何在自身局部坐标里也以 +Z 为「朝外」，由调用方旋转到端口外法线方向；
 *   接头原点 z = 0 即端口口部平面，正 z 外侧是线缆方向。
 *
 * 尺寸按真实接口（毫米）建模并统一放大 1.2 倍，兼顾比例与可见性。
 */

const S = 1.2;
const mm = (v: number) => (v / 1000) * S;

export interface PortMetrics {
  /** 笼子外形宽 */
  w: number;
  /** 笼子外形高 */
  h: number;
  /** 笼子向机箱内的延伸深度 */
  d: number;
  /** 口部开口宽（内孔） */
  openW: number;
  /** 口部开口高 */
  openH: number;
  /** 口部圆角 */
  radius: number;
  /** 是否光口金属笼 */
  metal: boolean;
}

/** 端口外形尺寸：RJ45 / SFP 系 / QSFP 系 */
export function portMetrics(kind: string): PortMetrics {
  switch (kind) {
    case 'qsfp':
    case 'qsfp28':
      return {
        w: mm(19.0), h: mm(9.2), d: mm(16.0),
        openW: mm(17.9), openH: mm(8.0), radius: mm(0.45),
        metal: true,
      };
    case 'sfp':
    case 'sfp_plus':
    case 'sfp28':
    case 'lc':
      // FC 交换机等设备上的 lc 只代表光纤接口/接头形态，物理上仍是 SFP 金属笼
      return {
        w: mm(14.0), h: mm(8.6), d: mm(13.0),
        openW: mm(13.2), openH: mm(7.4), radius: mm(0.38),
        metal: true,
      };
    case 'rj45':
    case 'unknown':
    default:
      return {
        w: mm(13.0), h: mm(9.6), d: mm(10.0),
        openW: mm(11.3), openH: mm(7.0), radius: mm(0.5),
        metal: false,
      };
  }
}

/** 端口支架（网卡挡板）厚度 */
export const PORT_BRACKET_T = 0.0012;
/**
 * 可见的端口浅腔深度。
 * 设备机箱是实心盒体、后盖挡板也是实心板，真正"凹陷"进面板的腔体会被挡板完全遮住，
 * 因此端口模型整体凸出面板 2mm 左右：口部在最外侧，暗腔/金手指/卡扣都落在这段可视深度内。
 */
export const PORT_VISIBLE_DEPTH = 0.0022;

function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const rr = Math.max(0.00005, Math.min(r, w / 2, h / 2));
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + rr, -h / 2);
  s.lineTo(w / 2 - rr, -h / 2);
  s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + rr);
  s.lineTo(w / 2, h / 2 - rr);
  s.quadraticCurveTo(w / 2, h / 2, w / 2 - rr, h / 2);
  s.lineTo(-w / 2 + rr, h / 2);
  s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - rr);
  s.lineTo(-w / 2, -h / 2 + rr);
  s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + rr, -h / 2);
  return s;
}

function roundedRectPath(w: number, h: number, r: number, cx = 0, cy = 0): THREE.Path {
  const pts = roundedRectShape(w, h, r)
    .getPoints(8)
    .map((p) => new THREE.Vector2(p.x + cx, p.y + cy));
  return new THREE.Path(pts);
}

/** 单开口端口笼子，口部在 z=0，向 +Z 延伸浅腔深度 */
export function cageGeometry(m: PortMetrics, depth = PORT_VISIBLE_DEPTH): THREE.BufferGeometry {
  const outer = roundedRectShape(m.w, m.h, m.radius);
  outer.holes.push(roundedRectPath(m.openW, m.openH, m.radius));
  const g = new THREE.ExtrudeGeometry(outer, {
    depth,
    bevelEnabled: false,
    curveSegments: 4,
  });
  g.computeVertexNormals();
  return g;
}

/** 口部内侧的暗腔：暗色底面略在面板之前，保证从开口能看见"深腔"而不是被后盖挡住 */
export function cavityGeometry(m: PortMetrics, offsetX = 0): THREE.BufferGeometry {
  const depth = Math.max(PORT_VISIBLE_DEPTH * 2.5, m.d * 0.62);
  const g = new THREE.BoxGeometry(
    Math.max(m.openW - 0.0006, 0.0006),
    Math.max(m.openH - 0.0006, 0.0006),
    depth,
  );
  // 暗腔正面停在面板前 0.2mm，向机箱内延伸（更深处被面板挡住不可见）
  g.translate(offsetX, 0, PORT_VISIBLE_DEPTH - 0.0002 + depth / 2);
  return g;
}

/** RJ45 口内 8 条镀金触点：位于暗腔正面前方，从开口看得到 */
export function rj45ContactGeometry(m: PortMetrics): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const pitch = m.openW / 9.2;
  const pw = pitch * 0.56;
  const y = -m.openH / 2 + 0.0011;
  const z0 = 0.00025;
  const len = Math.max(0.0008, PORT_VISIBLE_DEPTH * 0.72);
  for (let i = 0; i < 8; i++) {
    const g = new THREE.BoxGeometry(pw, 0.00075, len);
    g.translate((i - 3.5) * pitch, y, z0 + len / 2);
    parts.push(g);
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged ?? new THREE.BufferGeometry();
}

/** RJ45 口上方的防呆卡扣槽（深色凹槽） */
export function rj45NotchGeometry(m: PortMetrics): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(m.openW * 0.34, 0.0016, 0.0017);
  g.translate(0, m.openH / 2 - 0.0009, 0.00085);
  return g;
}

/** 光口笼子底部的卡扣横杆 */
export function cageLatchGeometry(m: PortMetrics): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(m.openW * 0.995, 0.0006, 0.0008);
  g.translate(0, -m.openH / 2 + 0.0004, 0.0009);
  return g;
}

/**
 * 已安装的 SFP/QSFP 光模块：略凸出口部，带前端拉手环。
 * 模块正面再区分接口形态：SFP/LC 是两个 LC 孔（"猪鼻孔"应在这里），QSFP 是一个 MPO 窗口。
 */
export function opticalModuleGeometries(m: PortMetrics, kind: string): {
  module: THREE.BufferGeometry;
  bail: THREE.BufferGeometry;
  face: THREE.BufferGeometry;
} {
  const body = new RoundedBoxGeometry(
    Math.max(m.openW - 0.0010, 0.001),
    Math.max(m.openH - 0.0008, 0.001),
    Math.min(0.010, m.d * 0.8),
    2,
    0.0006,
  );
  body.translate(0, 0, 0.0022);
  const frontZ = 0.0022 - Math.min(0.010, m.d * 0.8) / 2;

  // 模块正面的接口孔（深色，略微凸出模块端面，避免与端面共面闪烁）
  const faceParts: THREE.BufferGeometry[] = [];
  if (kind === 'qsfp' || kind === 'qsfp28') {
    const g = new THREE.BoxGeometry(m.openW * 0.56, m.openH * 0.52, 0.00035);
    g.translate(0, 0, frontZ - 0.00018);
    faceParts.push(g);
  } else {
    const w = Math.min(m.openW * 0.26, 0.0030);
    const h = Math.min(m.openH * 0.50, 0.0030);
    for (const sx of [-1, 1]) {
      const g = new THREE.BoxGeometry(w, h, 0.00035);
      g.translate(sx * m.openW * 0.18, 0, frontZ - 0.00018);
      faceParts.push(g);
    }
  }
  const face = mergeGeometries(faceParts.map((g) => g.toNonIndexed()), false) ?? new THREE.BufferGeometry();
  faceParts.forEach((p) => p.dispose());

  const halfW = m.openW * 0.30;
  const halfH = m.openH * 0.36;
  const z = -0.0030;
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-halfW, -halfH, z),
    new THREE.Vector3(-halfW, halfH * 0.72, z),
    new THREE.Vector3(halfW, halfH * 0.72, z),
    new THREE.Vector3(halfW, -halfH, z),
  ]);
  const bail = new THREE.TubeGeometry(curve, 16, 0.00032, 6, false);
  return { module: body, bail, face };
}

/** 网卡/端口组的挡板外框（中间镂空，端口从中穿出） */
export function bracketGeometry(outerW: number, outerH: number, innerW: number, innerH: number): THREE.BufferGeometry {
  const outer = roundedRectShape(outerW, outerH, 0.0018);
  outer.holes.push(roundedRectPath(Math.max(innerW, 0.001), Math.max(innerH, 0.001), 0.0012));
  const g = new THREE.ExtrudeGeometry(outer, {
    depth: PORT_BRACKET_T,
    bevelEnabled: false,
    curveSegments: 3,
  });
  g.computeVertexNormals();
  return g;
}

/* ------------------------------------------------------------------ *
 * 跳线接头
 * ------------------------------------------------------------------ */

export type ConnectorShape = 'rj45' | 'sfp' | 'qsfp' | 'lc' | 'mpo';

export interface ConnectorGeometry {
  /** 插头 + 护套（单一金属/塑料材质），原点在口部平面、+Z 朝外 */
  body: THREE.BufferGeometry;
  /** LC 双芯的两根细光纤，线缆颜色；其它接头没有 */
  strands?: THREE.BufferGeometry;
  /** 线身（整根跳线）从这个 z 处开始 */
  anchor: number;
  shape: ConnectorShape;
}

export function connectorShape(portKind: string, cableKind: string): ConnectorShape {
  if (portKind === 'lc') return 'lc';
  if (portKind === 'qsfp' || portKind === 'qsfp28') {
    if (cableKind === 'dac') return 'qsfp';
    if (cableKind === 'mpo') return 'mpo';
    return 'lc';
  }
  if (portKind === 'sfp' || portKind === 'sfp_plus' || portKind === 'sfp28') {
    return cableKind === 'dac' ? 'sfp' : 'lc';
  }
  if (cableKind === 'mpo') return 'mpo';
  return 'rj45';
}

function cylinderZ(rTop: number, rBottom: number, len: number, z: number): THREE.BufferGeometry {
  // CylinderGeometry 的 +Y 是 radiusTop；绕 X 转 90° 后 +Y → +Z（朝外）
  const g = new THREE.CylinderGeometry(rTop, rBottom, len, 14, 1, false);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, z);
  return g;
}

function mergeBody(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((p) => p.toNonIndexed());
  const merged = mergeGeometries(nonIndexed, false);
  parts.forEach((p) => p.dispose());
  nonIndexed.forEach((p) => p.dispose());
  return merged ?? new THREE.BufferGeometry();
}

/** 构建某类端口 + 某类线缆的接头几何 */
export function buildConnector(portKind: string, cableKind: string): ConnectorGeometry {
  const shape = connectorShape(portKind, cableKind);
  if (shape === 'lc') {
    // LC 双芯：双联外壳 + 两根 1.25mm 光纤尾纤（尾纤颜色跟随线缆）
    const housing = new RoundedBoxGeometry(0.0078, 0.0066, 0.0080, 2, 0.0008);
    housing.translate(0, 0, 0.0002);
    const boot = cylinderZ(0.0026, 0.0033, 0.0060, 0.0072);
    const body = mergeBody([housing, boot]);

    const strandsParts: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) {
      const s = new THREE.CylinderGeometry(0.00085, 0.00085, 0.0080, 8);
      s.rotateX(Math.PI / 2);
      s.translate(sx * 0.0013, 0, 0.0105);
      strandsParts.push(s);
    }
    const strands = mergeGeometries(strandsParts.map((g) => g.toNonIndexed()), false) ?? undefined;
    strandsParts.forEach((p) => p.dispose());
    if (strands) strands.computeVertexNormals();
    return { body, strands, anchor: 0.0145, shape };
  }

  if (shape === 'mpo') {
    const plug = new RoundedBoxGeometry(0.0120, 0.0066, 0.0100, 2, 0.0008);
    plug.translate(0, 0, 0.0006);
    const collar = cylinderZ(0.0044, 0.0049, 0.0020, 0.0066);
    const boot = cylinderZ(0.0030, 0.0042, 0.0060, 0.0106);
    return { body: mergeBody([plug, collar, boot]), anchor: 0.0140, shape };
  }

  if (shape === 'qsfp') {
    const plug = new RoundedBoxGeometry(0.0172, 0.0076, 0.0130, 2, 0.0008);
    plug.translate(0, 0, 0.0005);
    const collar = cylinderZ(0.0048, 0.0056, 0.0022, 0.0080);
    const boot = cylinderZ(0.0034, 0.0048, 0.0060, 0.0121);
    return { body: mergeBody([plug, collar, boot]), anchor: 0.0155, shape };
  }

  if (shape === 'sfp') {
    // DAC/光模块直连：金属插头本体，前端带卡扣
    const plug = new RoundedBoxGeometry(0.0128, 0.0066, 0.0115, 2, 0.0007);
    plug.translate(0, 0, 0.0004);
    const latch = new THREE.BoxGeometry(0.0034, 0.0011, 0.0020);
    latch.translate(0, 0.0039, 0.0069);
    const collar = cylinderZ(0.0040, 0.0046, 0.0019, 0.0069);
    const boot = cylinderZ(0.0030, 0.0041, 0.0062, 0.0110);
    return { body: mergeBody([plug, latch, collar, boot]), anchor: 0.0145, shape };
  }

  // RJ45：插头一半插入口内，外面留出插头 + 注塑护套
  const plug = new RoundedBoxGeometry(0.0112, 0.0072, 0.0094, 2, 0.0007);
  plug.translate(0, 0, 0.0007);
  // 水晶头卡扣（朝上的一小片，插进口内）
  const tab = new THREE.BoxGeometry(0.0036, 0.0007, 0.0042);
  tab.translate(0, 0.0040, -0.0012);
  const collar = cylinderZ(0.0043, 0.0049, 0.0022, 0.0068);
  const boot = cylinderZ(0.0034, 0.0043, 0.0080, 0.0118);
  return { body: mergeBody([plug, tab, collar, boot]), anchor: 0.0160, shape };
}

/** 线缆线径（半径，米）：光纤明显比铜缆细 */
export function mediaRadius(kind: string): number {
  switch (kind) {
    case 'dac': return 0.0034;
    case 'cat6a': return 0.0031;
    case 'cat6': return 0.0028;
    case 'mpo': return 0.0022;
    case 'om3':
    case 'om4': return 0.0014;
    default: return 0.0027;
  }
}
