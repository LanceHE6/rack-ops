import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomRow, Rack, Device, CablingLinkRow, PortGeom } from '../types';
import { Chip } from '@heroui/react';
import { Search } from 'lucide-react';
import { useTheme } from '../useTheme';
import { buildRackShell, buildDeviceModel, buildDeviceRails, disposeHardwareCache } from '../three/hardware';
import {
  buildConnector,
  bracketGeometry,
  cageGeometry,
  cageLatchGeometry,
  cavityGeometry,
  mediaRadius,
  opticalModuleGeometries,
  portMetrics,
  rj45ContactGeometry,
  rj45NotchGeometry,
  PORT_VISIBLE_DEPTH,
} from '../three/ports';
import { typeColor, statusLedColor, statusKindColor, hexColor } from '../three/colors';
import { getPaletteTokens, hexToNumber } from '../styles/tokens';
import { ServerRearLayout, assignServerPortsToSlots, findRearSlot, resolveServerRearLayout } from '../three/serverLayouts';
import { layoutSwitchPorts } from '../three/switchLayout';

interface Props {
  rows: RoomRow[];
  devicesByRack: Record<number, Device[]>;
  highlightRackId?: number | null;
  highlightDeviceId?: number | null;
  /** 外部要求聚焦到某机柜所在的机排（从网口对端跳转时用） */
  autoFocusRackId?: number | null;
  /** 端口跳线清单（含两端端口几何信息），按关注对象在 3D 里画线 */
  cables?: CablingLinkRow[];
  /** 是否显示全部跳线（默认只看与当前关注对象相关的） */
  showAllCables?: boolean;
  /** 全部端口（含设备/机柜几何），用于按网卡在设备背板建模端口 */
  ports?: PortGeom[];
  /** 当前聚焦选中的跳线 ID（点击线缆或从详情页跳转时激活） */
  selectedLinkId?: number | null;
  onSelectLinkId?: (id: number | null) => void;
  /** 外部请求将视角聚焦到 selectedLinkId 两端设备时递增 */
  focusLinkNonce?: number;
  onSelectRack: (rack: Rack) => void;
  onSelectDevice: (rack: Rack, device: Device, portId?: number) => void;
}

interface PanelPortInfo {
  portName: string;
  portKind: string;
  speedMbps: number;
  cableKind: string;
  cableLabel?: string;
  lengthM?: number;
  note?: string;
}

interface PanelDevice {
  device: Device;
  rackCode: string;
  kind: 'hover' | 'highlight';
  portInfo?: PanelPortInfo;
}

const PORT_KIND_TEXT: Record<string, string> = {
  rj45: 'RJ45 电口',
  sfp: 'SFP',
  sfp_plus: 'SFP+',
  sfp28: 'SFP28',
  qsfp: 'QSFP',
  qsfp28: 'QSFP28',
  lc: 'LC 光口',
};

const formatSpeed = (mbps: number) => (mbps >= 1000 ? `${mbps / 1000}G` : mbps > 0 ? `${mbps}M` : '');

/** 机柜正面朝向（平面图方向）→ 绕 Y 轴旋转角；模型自身正面朝 +Z */
const FRONT_DIR_ANGLE: Record<string, number> = {
  down: 0,
  up: Math.PI,
  right: Math.PI / 2,
  left: -Math.PI / 2,
};

/** 根据机排朝向与观察侧算出相机方向单位向量 */
function cameraDir(frontDir: string, side: 'back' | 'front'): THREE.Vector3 {
  const a = FRONT_DIR_ANGLE[frontDir] ?? Math.PI;
  const front = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)); // 正面朝向
  const lateral = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)); // 排宽方向
  const s = side === 'front' ? 1 : -1;
  return front.clone().multiplyScalar(0.86 * s).add(lateral.multiplyScalar(0.3)).setY(0.52).normalize();
}

function makeLabelTexture(code: string, name: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 100;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(18, 22, 31, 0.92)';
  ctx.beginPath();
  ctx.roundRect(4, 4, 248, 92, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(59, 130, 246, 0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#E6EDF3';
  ctx.font = 'bold 38px Menlo, monospace';
  ctx.fillText(code, 18, 46);
  ctx.fillStyle = '#8B949E';
  ctx.font = '20px sans-serif';
  const short = name.length > 12 ? name.slice(0, 12) + '…' : name;
  ctx.fillText(short, 18, 78);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 4;
  return tex;
}

export function Room3DView({
  rows,
  devicesByRack,
  highlightRackId,
  highlightDeviceId,
  autoFocusRackId,
  cables,
  showAllCables,
  ports,
  selectedLinkId,
  onSelectLinkId,
  focusLinkNonce,
  onSelectRack,
  onSelectDevice,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const leaderSvgRef = useRef<SVGSVGElement>(null);
  const theme = useTheme();
  const light = theme === 'light';
  const [hoveredRack, setHoveredRack] = useState<Rack | null>(null);
  const [hoveredDevice, setHoveredDevice] = useState<PanelDevice | null>(null);
  const [hoveredCable, setHoveredCable] = useState<{ link: CablingLinkRow; x: number; y: number } | null>(null);
  const [hoveredPort, setHoveredPort] = useState<{ port: PortGeom; x: number; y: number } | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  /** 3D 里右键点击设备 → 只显示该设备的接线；与左键打开详情互不干扰 */
  const [cableFocusDeviceId, setCableFocusDeviceId] = useState<number | null>(null);

  const findPanelDevice = (id: number, kind: 'hover' | 'highlight', portInfo?: PanelPortInfo): PanelDevice | null => {
    for (const row of rows) {
      for (const rk of row.racks || []) {
        const dev = (devicesByRack[rk.id] || []).find((d) => d.id === id);
        if (dev) return { device: dev, rackCode: rk.code, kind, portInfo };
      }
    }
    return null;
  };

  const selectedLink = useMemo(
    () => (selectedLinkId != null ? (cables || []).find((l) => l.id === selectedLinkId) ?? null : null),
    [selectedLinkId, cables]
  );
  const selectedEndpointIds = useMemo<[number, number] | null>(() => {
    if (!selectedLink || selectedLink.b_device_id == null) return null;
    return [selectedLink.a_device_id, selectedLink.b_device_id];
  }, [selectedLink]);

  // 搜索命中的设备：即使没有悬停，也显示一份信息面板（跟随设备块位置）
  const highlightDevice: PanelDevice | null = highlightDeviceId != null ? findPanelDevice(highlightDeviceId, 'highlight') : null;
  // 选中线缆时同时显示两端设备的信息气泡（附带两端端口、线缆标签与备注）；否则悬停网口/跳线时不弹设备面板
  const panelDevices: PanelDevice[] = useMemo(() => {
    if (selectedLink && selectedEndpointIds) {
      const portA: PanelPortInfo = {
        portName: selectedLink.a_port_name,
        portKind: selectedLink.a_port_kind,
        speedMbps: selectedLink.a_port_speed_mbps,
        cableKind: selectedLink.cable_kind,
        cableLabel: selectedLink.cable_label,
        lengthM: selectedLink.length_m,
        note: selectedLink.note,
      };
      const portB: PanelPortInfo = {
        portName: selectedLink.b_port_name,
        portKind: selectedLink.b_port_kind,
        speedMbps: selectedLink.b_port_speed_mbps,
        cableKind: selectedLink.cable_kind,
        cableLabel: selectedLink.cable_label,
        lengthM: selectedLink.length_m,
        note: selectedLink.note,
      };
      const devA = findPanelDevice(selectedEndpointIds[0], 'highlight', portA);
      if (selectedEndpointIds[0] === selectedEndpointIds[1]) return devA ? [devA] : [];
      const devB = findPanelDevice(selectedEndpointIds[1], 'highlight', portB);
      return [devA, devB].filter((x): x is PanelDevice => x != null);
    }
    const single = hoveredPort || hoveredCable ? null : hoveredDevice || highlightDevice;
    return single ? [single] : [];
  }, [selectedLink, selectedEndpointIds, hoveredPort, hoveredCable, hoveredDevice, highlightDevice, rows, devicesByRack]);

  // 有网口建模的设备 + 每台服务器已被占用的物理卡槽（含自动顺延分配的旧端口，确保空槽挡板不遮挡端口）
  const { portDeviceIds, occupiedSlotsByDev } = useMemo(() => {
    const devSet = new Set<number>();
    const byDev = new Map<number, PortGeom[]>();
    for (const pt of ports || []) {
      devSet.add(pt.device_id);
      let arr = byDev.get(pt.device_id);
      if (!arr) {
        arr = [];
        byDev.set(pt.device_id, arr);
      }
      arr.push(pt);
    }
    const devMeta = new Map<number, Device>();
    for (const row of rows) {
      for (const rk of row.racks || []) {
        for (const d of devicesByRack[rk.id] || []) {
          devMeta.set(d.id, d);
        }
      }
    }
    const slotMap = new Map<number, Set<string>>();
    for (const [devId, devPorts] of byDev) {
      const dev = devMeta.get(devId);
      if (dev?.type === 'server' || dev?.type === 'storage') {
        const layout = resolveServerRearLayout(dev);
        const { occupiedSlots } = assignServerPortsToSlots(layout, devPorts);
        slotMap.set(devId, occupiedSlots);
      }
    }
    return { portDeviceIds: devSet, occupiedSlotsByDev: slotMap };
  }, [ports, rows, devicesByRack]);

  // 场景重建需要稳定依据：用设备 U 位/类型/在线态/背面版型与占槽签名，避免父组件普通重渲染就重建 WebGL 场景
  const dataKey = useMemo(() => {
    const parts: string[] = [];
    for (const row of rows) {
      for (const rk of row.racks || []) {
        parts.push(`r${rk.id}:${rk.total_u}:${rk.rel_x}:${rk.rel_y}`);
        for (const d of devicesByRack[rk.id] || []) {
          const occ = [...(occupiedSlotsByDev.get(d.id) || [])].sort().join(',');
          parts.push(
            `d${d.id}:${d.start_u}:${d.u_height}:${d.type}:${d.model || ''}:${d.sub_brand || ''}:${d.rear_layout || ''}:${d.telemetry?.online_status || '-'}:${d.telemetry?.health_status || '-'}:${occ}`
          );
        }
      }
    }
    return parts.join('|') + `#ports:${[...portDeviceIds].sort((a, b) => a - b).join(',')}`;
  }, [rows, devicesByRack, portDeviceIds, occupiedSlotsByDev]);

  const viewRef = useRef<{ pos: [number, number, number]; target: [number, number, number] } | null>(null);
  const [focusRowId, setFocusRowId] = useState<number | null>(null);
  const renderApiRef = useRef<{
    positionPanel: () => void;
    applyFocus: (rowId: number | null) => void;
    setCables: (list: CablingLinkRow[]) => void;
    setPorts: (list: PortGeom[]) => void;
    applySelectedLink: (linkId: number | null) => void;
    focusLink: (linkId: number) => void;
  } | null>(null);
  const cablesRef = useRef<CablingLinkRow[]>([]);
  /** 全量链路（不受"只看相关跳线"过滤），用于判断端口是否已插模块 */
  const allCablesRef = useRef<CablingLinkRow[]>([]);
  const linkedSigRef = useRef<string>('');
  const portsRef = useRef<PortGeom[]>([]);
  const focusRef = useRef<number | null>(null);
  focusRef.current = focusRowId;
  const highlightRef = useRef<number | null | undefined>(null);
  highlightRef.current = highlightRackId;
  const highlightDevRef = useRef<number | null | undefined>(null);
  highlightDevRef.current = highlightDeviceId;
  const hoveredDevIdRef = useRef<number | null>(null);
  const selectedLinkRef = useRef<number | null>(null);
  selectedLinkRef.current = selectedLinkId ?? null;
  const selectedEndpointRef = useRef<[number, number] | null>(null);
  selectedEndpointRef.current = selectedEndpointIds;
  const onSelectLinkRef = useRef(onSelectLinkId);
  onSelectLinkRef.current = onSelectLinkId;

  // 切换「只看某排」时无需重建场景，只调整可见性并贴合相机
  useEffect(() => {
    renderApiRef.current?.applyFocus(focusRowId);
  }, [focusRowId]);

  useEffect(() => {
    renderApiRef.current?.applySelectedLink(selectedLinkId ?? null);
  }, [selectedLinkId]);

  // 外部跳转（如详情页点击网口对端）：确保两端所在机排可见并调整视角框选两端设备
  useEffect(() => {
    if (!focusLinkNonce || selectedLinkId == null || rows.length === 0) return;
    const link = (cables || []).find((l) => l.id === selectedLinkId);
    if (!link) return;
    if (focusRowId != null) {
      const rowHasDev = (devId: number | null | undefined) => {
        if (devId == null) return true;
        const row = rows.find((r) => r.id === focusRowId);
        return (row?.racks || []).some((rk) => (devicesByRack[rk.id] || []).some((d) => d.id === devId));
      };
      if (!rowHasDev(link.a_device_id) || !rowHasDev(link.b_device_id)) {
        setFocusRowId(null);
      }
    }
    const targetLinkId = selectedLinkId;
    const raf = requestAnimationFrame(() => renderApiRef.current?.focusLink(targetLinkId));
    return () => cancelAnimationFrame(raf);
  }, [focusLinkNonce, selectedLinkId, cables, rows, devicesByRack, focusRowId]);

  // 记录全量链路：端口是否“已装光模块”用有线和链路状态共同判断，
  // 不能再只看 link_status（采集状态为 unknown 但已经接了跳线的口也要长出模块）。
  useEffect(() => {
    allCablesRef.current = cables || [];
    const ids: number[] = [];
    for (const l of allCablesRef.current) {
      ids.push(l.a_port_id);
      if (l.b_port_id != null) ids.push(l.b_port_id);
    }
    ids.sort((a, b) => a - b);
    const sig = ids.join(',');
    if (sig === linkedSigRef.current) return;
    linkedSigRef.current = sig;
    // 只有“已插线端口集合”变化时才重建端口；纯高亮/只看相关跳线不会触发
    renderApiRef.current?.setPorts(portsRef.current);
  }, [cables]);

  // 端口建模：按网卡在设备背板生成端口网格
  useEffect(() => {
    portsRef.current = ports || [];
    renderApiRef.current?.setPorts(portsRef.current);
    // 端口坐标是跳线的锚点，端口重建后要重画一次线
    renderApiRef.current?.setCables(cablesRef.current);
  }, [ports]);

  // 跳线可见性：默认不画线；右键点击设备后才画该设备的连线。
  // “全部跳线”开关可强制全画（仍有 300 条上限）。
  useEffect(() => {
    const focusDev = cableFocusDeviceId;
    const selId = selectedLinkId ?? null;
    let list = [...(cables || [])];
    if (!showAllCables) {
      list = list.filter(
        (l) =>
          (focusDev != null && (l.a_device_id === focusDev || l.b_device_id === focusDev)) ||
          (selId != null && l.id === selId)
      );
    }
    const MAX_CABLES = 300;
    if (list.length > MAX_CABLES) {
      const selItem = selId != null ? list.find((l) => l.id === selId) : undefined;
      list = list.slice(0, MAX_CABLES);
      if (selItem && !list.some((l) => l.id === selItem.id)) {
        list[list.length - 1] = selItem;
      }
    }
    cablesRef.current = list;
    renderApiRef.current?.setCables(list);
  }, [cables, showAllCables, cableFocusDeviceId, selectedLinkId]);

  // 外部跳转（如点击网口对端）时，自动切换到该机柜所在的机排视角
  useEffect(() => {
    if (autoFocusRackId == null) return;
    const row = rows.find((r) => (r.racks || []).some((rk) => rk.id === autoFocusRackId));
    if (row) setFocusRowId(row.id);
  }, [autoFocusRackId, rows]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const width = container.clientWidth || 800;
    const height = container.clientHeight || 650;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setWebglFailed(true);
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const palette = getPaletteTokens(light ? 'light' : 'dark');
    const hlHex = hexToNumber(palette.three.highlight);
    const hlHoverHex = hexToNumber(palette.three.highlightHover);
    const scene = new THREE.Scene();
    const bgColor = hexToNumber(palette.three.sceneBg);
    scene.background = new THREE.Color(bgColor);
    scene.fog = new THREE.Fog(bgColor, light ? 60 : 40, light ? 150 : 110);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.005, 300);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 0.01;   // 允许贴近到 1cm 看清交换机单个端口细节
    controls.maxDistance = 90;
    controls.zoomSpeed = 1.5;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.zoomToCursor = true;

    // 灯光
    scene.add(new THREE.AmbientLight(light ? 0xffffff : 0xc8d8f0, light ? 1.05 : 0.8));
    scene.add(new THREE.HemisphereLight(0xb2ccff, 0x243046, 0.85));
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.45;
    pmrem.dispose();

    const key = new THREE.DirectionalLight(0xfff0d6, 1.45);
    key.position.set(10, 18, 12);
    scene.add(key);
    const rim = new THREE.DirectionalLight(hexToNumber(palette.three.rimLight), 0.85);
    rim.position.set(-12, 8, -10);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0x8899ff, 0.4);
    fill.position.set(0, 6, -16);
    scene.add(fill);

    // 真实尺寸（1 场景单位 = 1 米）：42U 机柜面板 600 × 2000，进深按最深设备（SAN 800mm）取 850mm
    const rackW = 0.6;
    const rackH = 2.0;
    const rackD = 0.85;
    // 平面图坐标以「机柜位」为单位，1 格 = 600mm
    const CELL_M = 0.6;

    let minGX = Infinity, maxGX = -Infinity, minGZ = Infinity, maxGZ = -Infinity;
    rows.forEach((r) => (r.racks || []).forEach((k) => {
      minGX = Math.min(minGX, r.pos_x + k.rel_x);
      maxGX = Math.max(maxGX, r.pos_x + k.rel_x + rackW);
      minGZ = Math.min(minGZ, r.pos_y + k.rel_y);
      maxGZ = Math.max(maxGZ, r.pos_y + k.rel_y + rackD);
    }));
    if (!isFinite(minGX)) { minGX = 0; maxGX = 4; minGZ = 0; maxGZ = 3; }
    const centerGX = (minGX + maxGX) / 2;
    const centerGZ = (minGZ + maxGZ) / 2;
    const spanX = maxGX - minGX;   // 单位：机柜位
    const spanZ = maxGZ - minGZ;
    const spanXM = spanX * CELL_M; // 单位：米
    const spanZM = spanZ * CELL_M;

    // 内容投影尺寸：横向按机柜排宽度、纵向按“进深 + 机柜高度”估算
    const tanHalf = Math.tan((45 * Math.PI) / 180 / 2);
    const elevRad = (30 * Math.PI) / 180;
    const projH = Math.abs(spanZM * Math.sin(elevRad)) + Math.abs(rackH * Math.cos(elevRad)) + 0.4;
    const projW = Math.max(spanXM, 1.4) + 0.35;
    // 视口宽高比决定可见宽度，因此视距按当前画布比例实时计算
    const fitDistance = (aspect: number) => {
      const a = Math.max(0.9, aspect);
      const distH = (projH / 2) / tanHalf;
      const distW = (projW / 2) / (tanHalf * a);
      return Math.max(distH, distW) * 1.08;
    };

    controls.target.set(0, 1.0, 0);
    if (viewRef.current) {
      camera.position.set(...viewRef.current.pos);
      controls.target.set(...viewRef.current.target);
    } else {
    const fitDist = fitDistance(width / height);
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      (window as any).__rackops3dFit = { width, height, aspect: width / height, spanXM: +spanXM.toFixed(3), spanZM: +spanZM.toFixed(3), projW: +projW.toFixed(3), projH: +projH.toFixed(3), fitDist: +fitDist.toFixed(3) };
    }
    const dir = new THREE.Vector3(0.42, 0.52, 0.86).normalize();
    camera.position.set(dir.x * fitDist, rackH * 0.55 + dir.y * fitDist, dir.z * fitDist);
    controls.maxDistance = Math.max(12, fitDist * 3);
    }
    controls.update();

    const disposables: Array<{ dispose: () => void }> = [{ dispose: () => controls.dispose() }];

    // 地板：超大网格，铺满视野
    const floorSize = Math.max(spanXM + 8, spanZM + 8, 16);
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(floorSize, floorSize),
      new THREE.MeshStandardMaterial({
        color: light ? 0xe4eaf3 : 0x121c30,
        metalness: light ? 0.05 : 0.4,
        roughness: light ? 0.9 : 0.65,
      })
    );
    floor.rotation.x = -Math.PI / 2;
    scene.add(floor);
    disposables.push(floor.geometry, floor.material as THREE.Material);
    const grid = new THREE.GridHelper(
      floorSize,
      Math.round(floorSize * 2),   // 0.5m 一格
      hexToNumber(palette.three.rackGridMajor),
      hexToNumber(palette.three.rackGridMinor)
    );
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = light ? 0.6 : 0.45;
    grid.position.y = 0.006;
    scene.add(grid);

    // 机柜外壳与设备模型由 three/hardware.ts 构建（立柱/顶底盖/侧板/前后门/导轨 + 面板细节）

    interface RackEntry {
      rack: Rack;
      rowId: number;
      frontDir: string;
      body: THREE.Mesh;
      mat: THREE.MeshStandardMaterial;
      group: THREE.Group;
    }
    interface DevEntry {
      device: Device;
      mesh: THREE.Mesh;
      mat: THREE.MeshStandardMaterial;
      base: number;
      rackCode: string;
      rack: Rack;
      obj: THREE.Group;
      led: THREE.MeshBasicMaterial;
      ledBase: number;
      offline: boolean;
      alert: boolean;
      faded?: boolean;
    }
    const entries: RackEntry[] = [];
    const devEntries: DevEntry[] = [];
    // 设备模型组 + 局部几何：端口要挂到设备组上，跟随悬停缩放，且不会被放大的机箱包住
    const devGroups = new Map<number, { obj: THREE.Group; h: number; d: number; u: number; type: string; rearLayout?: ServerRearLayout }>();

    rows.forEach((row) => {
      (row.racks || []).forEach((rk) => {
        const x = (row.pos_x + rk.rel_x - centerGX) * CELL_M + rackW / 2;
        const zBase = (row.pos_y + rk.rel_y - centerGZ) * CELL_M + rackD / 2;
        const group = new THREE.Group();
        group.position.set(x, 0, zBase);
        // 机柜正面朝向由机排设置决定（front_dir）：up/down/left/right 对应平面图方向
        group.rotation.y = FRONT_DIR_ANGLE[row.front_dir || 'up'] ?? Math.PI;

        const totalU = rk.total_u || 42;
        const shell = buildRackShell({ w: rackW, h: rackH, d: rackD, totalU, light });
        group.add(shell.group);
        const body = shell.pick;
        const mat = shell.frameMat;
        disposables.push(mat, body.geometry, body.material as THREE.Material);

        const devs = devicesByRack[rk.id] || [];
        const uBase = 0.05;                              // 底座到 U1 的距离
        const uH = (rackH - uBase - 0.04) / totalU;       // 单 U 高度（42U ≈ 45.5mm）
        devs.forEach((dev) => {
          const dh = Math.max(dev.u_height * uH - 0.003, uH * 0.9);
          const color = typeColor(dev.type, light);
          // 设备进深按类型：交换机短、存储深
          const devD =
            dev.type === 'switch' ? 0.45 : dev.type === 'storage' ? Math.min(rackD - 0.05, 0.8) : dev.type === 'server' ? 0.72 : 0.6;
          const rearLayout =
            dev.type === 'server' || dev.type === 'storage' ? resolveServerRearLayout(dev) : undefined;
          const model = buildDeviceModel({
            type: dev.type,
            rearBare: portDeviceIds.has(dev.id),
            rearLayout,
            occupiedSlots: occupiedSlotsByDev.get(dev.id),
            w: 0.4826,          // 19 英寸标准面板宽度
            h: dh,
            d: devD,
            accent: color,
            statusColor: statusLedColor(dev, light),
            light,
          });
          // 设备正面贴近机柜前门（按自身进深靠前放置），而不是浮在中间
          const devY = uBase + (dev.start_u - 1 + dev.u_height / 2) * uH;
          const devZ = rackD / 2 - devD / 2 - 0.05;
          model.group.position.set(0, devY, devZ);
          // 有设备的 U 位配一对托轨，视觉上把设备"托住"（无设备的 U 位保持空轨）
          const rails = buildDeviceRails({
            h: dh,
            d: devD,
            innerHalf: rackW / 2 - 0.035,
            devHalf: 0.4826 / 2,
            light,
          });
          rails.position.set(0, devY, devZ);
          group.add(rails);
          model.pick.userData.deviceId = dev.id;
          group.add(model.group);
          devEntries.push({
            device: dev,
            mesh: model.pick,
            mat: model.chassisMat,
            base: color,
            rackCode: rk.code,
            rack: rk,
            obj: model.group,
            led: model.ledMat,
            ledBase: statusLedColor(dev, light),
            offline: dev.telemetry?.online_status === 'offline',
            alert: dev.telemetry?.health_status === 'critical',
          });
          disposables.push(model.chassisMat, model.pick.geometry);
          devGroups.set(dev.id, { obj: model.group, h: dh, d: devD, u: dev.u_height || 1, type: dev.type, rearLayout });
        });

        const labelTex = makeLabelTexture(rk.code, rk.name);
        const labelMat = new THREE.SpriteMaterial({ map: labelTex, transparent: true, depthWrite: false });
        const label = new THREE.Sprite(labelMat);
        label.scale.set(0.62, 0.24, 1);
        label.position.set(0, rackH + 0.18, 0);
        group.add(label);
        disposables.push(labelTex, labelMat);

        scene.add(group);
        entries.push({ rack: rk, rowId: row.id, frontDir: row.front_dir || 'up', body, mat, group });
      });
    });

    // 多排遮挡：可只看某一排——其余排整体隐藏（含设备与编号标签），相机自动贴合该排范围
    const fitRow = (rowId: number | null) => {
      const sel = rowId ? entries.filter((e) => e.rowId === rowId) : entries;
      if (!sel.length) return;
      const xs = sel.map((e) => e.group.position.x);
      const zs = sel.map((e) => e.group.position.z);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
      const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const wSpan = Math.max(...xs) - Math.min(...xs) + rackW;
      const dSpan = Math.max(...zs) - Math.min(...zs) + rackD;
      const aspect = Math.max(0.9, camera.aspect);
      const distH = (Math.abs(dSpan * Math.sin(elevRad)) + rackH * Math.cos(elevRad) + 0.5) / 2 / tanHalf;
      const distW = (Math.max(wSpan, 1.2) + 0.3) / 2 / (tanHalf * aspect);
      const dist = Math.max(distH, distW) * 1.08;
      const fd = sel[0].frontDir;
      const dir = cameraDir(fd, 'back');
      controls.target.set(cx, 1.0, cz);
      camera.position.set(cx + dir.x * dist, 1.0 + dir.y * dist, cz + dir.z * dist);
      controls.update();
    };

    const applyFocus = (rowId: number | null) => {
      entries.forEach((e) => {
        e.group.visible = !rowId || e.rowId === rowId;
      });
      fitRow(rowId);
    };
    applyFocus(focusRef.current);

    const ringGeo = new THREE.RingGeometry(0.42, 0.5, 48);
    const ringMat = new THREE.MeshBasicMaterial({ color: hlHex, transparent: true, opacity: 0.6, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.01;
    ring.visible = false;
    scene.add(ring);
    disposables.push(ringGeo, ringMat);

    // 本地调试钩子：仅在 localhost 暴露，便于自动化测试计算设备块投影坐标
    if (['localhost', '127.0.0.1'].includes(window.location.hostname)) {
      (window as any).__rackops3d = { camera, devEntries, renderer, entries, controls, scene };
    }

    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hovered: RackEntry | null = null;
    let hoveredDevId: number | null = null;

    const castFrom = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      return rect;
    };

    // Three.js 的射线检测不会自动跳过 visible=false 的父对象；
    // “只看某一排”时，必须显式排除被隐藏机排里的机柜/设备/端口，否则会点到隐藏排的空机柜。
    const isWorldVisible = (start: THREE.Object3D | null): boolean => {
      let o = start;
      while (o) {
        if (!o.visible) return false;
        o = o.parent;
      }
      return true;
    };

    const pick = (e: MouseEvent): RackEntry | null => {
      castFrom(e);
      const visible = entries.filter((en) => en.group.visible);
      const hits = raycaster.intersectObjects(visible.map((en) => en.body));
      if (hits.length > 0) return visible.find((en) => en.body === hits[0].object) || null;
      return null;
    };

    // 只拾取机柜正面的设备块（用于悬停信息与搜索高亮提示）
    const pickDevice = (e: MouseEvent): DevEntry | null => {
      castFrom(e);
      const visible = devEntries.filter((d) => isWorldVisible(d.obj));
      const hits = raycaster.intersectObjects(visible.map((d) => d.mesh));
      if (hits.length > 0) return visible.find((d) => d.mesh === hits[0].object) || null;
      return null;
    };

    // 带距离的设备/跳线拾取：跳线常常横在设备前面，取更近的那个
    const pickDeviceDist = (e: MouseEvent): { entry: DevEntry; dist: number } | null => {
      castFrom(e);
      const visible = devEntries.filter((d) => isWorldVisible(d.obj));
      const hits = raycaster.intersectObjects(visible.map((d) => d.mesh));
      if (!hits.length) return null;
      const entry = visible.find((d) => d.mesh === hits[0].object);
      return entry ? { entry, dist: hits[0].distance } : null;
    };

    const pickPortDist = (e: MouseEvent): { id: number; dist: number } | null => {
      if (!portPicks.length) return null;
      castFrom(e);
      const visible = portPicks.filter((p) => isWorldVisible(p));
      const hits = raycaster.intersectObjects(visible, false);
      return hits.length ? { id: hits[0].object.userData.portId as number, dist: hits[0].distance } : null;
    };

    const pickCableDist = (e: MouseEvent): { id: number; dist: number } | null => {
      if (!pickTubes.length) return null;
      castFrom(e);
      const hits = raycaster.intersectObjects(pickTubes, false);
      return hits.length ? { id: hits[0].object.userData.linkId as number, dist: hits[0].distance } : null;
    };

    const onMove = (e: MouseEvent) => {
      const devHit = pickDeviceDist(e);
      const cableHit = pickCableDist(e);
      const portHit = pickPortDist(e);
      const rect0 = renderer.domElement.getBoundingClientRect();

      // 端口最优先：端口是实体的建模口，命中就高亮外框并给端口信息
      if (portHit && (!cableHit || portHit.dist <= cableHit.dist) && (!devHit || portHit.dist <= devHit.dist)) {
        const info = portInfo.get(portHit.id);
        const pm = portMeshes.get(portHit.id);
        if (info && pm) {
          pm.updateWorldMatrix(true, false);
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          const scl = new THREE.Vector3();
          pm.matrixWorld.decompose(pos, quat, scl);
          const dims = pm.userData.portDims as { w: number; h: number; d: number } | undefined;
          portHoverGroup.position.copy(pos);
          portHoverGroup.quaternion.copy(quat);
          if (dims) {
            portHoverGroup.scale.set(dims.w, dims.h, dims.d);
          } else {
            portHoverGroup.scale.copy(scl);
          }
          portHoverGroup.visible = true;
          setHoveredPort({ port: info, x: e.clientX - rect0.left, y: e.clientY - rect0.top });
          setCableHover(null);
          hoveredDevId = null;
          hoveredDevIdRef.current = null;
          setHoveredDevice(null);
          setHoveredRack(null);
          hovered = null;
          renderer.domElement.style.cursor = 'pointer';
          return;
        }
      }
      portHoverGroup.visible = false;
      setHoveredPort(null);
      // 跳线明显更靠前（差 3cm 以上）时优先响应跳线，否则设备优先
      const preferCable = cableHit != null && (!devHit || cableHit.dist < devHit.dist - 0.03);

      if (preferCable) {
        const rect = renderer.domElement.getBoundingClientRect();
        setCableHover(cableHit!.id, { x: e.clientX - rect.left, y: e.clientY - rect.top });
        hoveredDevId = null;
        hoveredDevIdRef.current = null;
        setHoveredDevice(null);
        setHoveredRack(null);
        hovered = null;
        renderer.domElement.style.cursor = 'pointer';
        return;
      }
      setCableHover(null);
      if (devHit) {
        if (hoveredDevId !== devHit.entry.device.id) {
          hoveredDevId = devHit.entry.device.id;
          hoveredDevIdRef.current = devHit.entry.device.id;
          setHoveredDevice({ device: devHit.entry.device, rackCode: devHit.entry.rackCode, kind: 'hover' });
          setHoveredRack(null);
          hovered = null;
        }
        renderer.domElement.style.cursor = 'pointer';
        return;
      }
      hoveredDevId = null;
      hoveredDevIdRef.current = null;
      setHoveredDevice(null);
      const hit = pick(e);
      if (hit !== hovered) {
        hovered = hit;
        setHoveredRack(hit ? hit.rack : null);
        renderer.domElement.style.cursor = hit ? 'pointer' : 'default';
      }
    };
    let downPos = { x: 0, y: 0 };
    let rightDownPos = { x: 0, y: 0 };
    const onDown = (e: MouseEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
      if (e.button === 2) rightDownPos = { x: e.clientX, y: e.clientY };
    };
    // 左键：线缆 → 聚焦/取消聚焦；设备 → 详情；机柜 → 机柜视图（同时收起右键显示的跳线）
    const onClick = (e: MouseEvent) => {
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
      const portHit = pickPortDist(e);
      const cableHit = pickCableDist(e);
      const devHitDist = pickDeviceDist(e);
      if (portHit && (!cableHit || portHit.dist <= cableHit.dist) && (!devHitDist || portHit.dist <= devHitDist.dist)) {
        const info = portInfo.get(portHit.id);
        const devEn = info ? devEntries.find((d) => d.device.id === info.device_id) : null;
        if (devEn) {
          onSelectDevice(devEn.rack, devEn.device, portHit.id);
          return;
        }
      }
      if (cableHit != null && (!devHitDist || cableHit.dist < devHitDist.dist - 0.03)) {
        const nextId = selectedLinkRef.current === cableHit.id ? null : cableHit.id;
        onSelectLinkRef.current?.(nextId);
        return;
      }
      setCableFocusDeviceId(null);
      if (devHitDist) {
        onSelectDevice(devHitDist.entry.rack, devHitDist.entry.device);
        return;
      }
      const hit = pick(e);
      if (hit) onSelectRack(hit.rack);
    };
    // 右键：在 pointerup 判断“未拖动的右键点击”，避免右键起手平移时误触发；
    // 右键拖动仍然交给 OrbitControls 平移。
    const onRightUp = (e: MouseEvent) => {
      if (e.button !== 2) return;
      if (Math.hypot(e.clientX - rightDownPos.x, e.clientY - rightDownPos.y) > 6) return;
      const devHit = pickDevice(e);
      setCableFocusDeviceId(devHit ? devHit.device.id : null);
    };
    const onContextMenu = (e: MouseEvent) => e.preventDefault();
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointerup', onRightUp);
    renderer.domElement.addEventListener('click', onClick);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    const onLeave = () => {
      hovered = null;
      hoveredDevId = null;
      hoveredDevIdRef.current = null;
      setHoveredRack(null);
      setHoveredDevice(null);
      setCableHover(null);
      portHoverGroup.visible = false;
      setHoveredPort(null);
    };
    renderer.domElement.addEventListener('pointerleave', onLeave);

    // 键盘 WASD / 方向键平滑平移视角（与屏幕上下左右一致，步长随缩放距离自适应）
    const pressedKeys = new Set<string>();
    const isTextInputFocused = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTextInputFocused()) return;
      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
        pressedKeys.add(k);
        if (k.startsWith('arrow')) e.preventDefault();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      pressedKeys.delete(e.key.toLowerCase());
    };
    const onWindowBlur = () => pressedKeys.clear();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);

    // 滚轮继续放大且接近旋转中心时，顺着视线前推 controls.target，防止被旋转中心卡住无法继续贴近端口
    const onWheelForward = (e: WheelEvent) => {
      if (e.deltaY >= 0) return;
      const dist = camera.position.distanceTo(controls.target);
      if (dist <= 0.18) {
        const fwd = new THREE.Vector3();
        camera.getWorldDirection(fwd);
        const step = Math.max(0.04, dist * 0.45);
        controls.target.addScaledVector(fwd, step);
        camera.position.addScaledVector(fwd, step * 0.25);
      }
    };
    renderer.domElement.addEventListener('wheel', onWheelForward, { passive: true });

    // 面板锚定：把设备块中心投影成屏幕坐标，随旋转/缩放实时移动
    const clampVal = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
    const rectOverlap = (
      ax: number, ay: number, aw: number, ah: number,
      bx: number, by: number, bw: number, bh: number
    ) => {
      const ox = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
      const oy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
      return ox * oy;
    };
    const projectScreenBox = (obj: THREE.Object3D, w: number, h: number) => {
      const b = new THREE.Box3().setFromObject(obj);
      if (b.isEmpty()) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const pt = new THREE.Vector3();
      for (const x of [b.min.x, b.max.x]) {
        for (const y of [b.min.y, b.max.y]) {
          for (const z of [b.min.z, b.max.z]) {
            pt.set(x, y, z).project(camera);
            const sx = (pt.x + 1) / 2 * w;
            const sy = (1 - pt.y) / 2 * h;
            if (sx < minX) minX = sx;
            if (sx > maxX) maxX = sx;
            if (sy < minY) minY = sy;
            if (sy > maxY) maxY = sy;
          }
        }
      }
      const c = new THREE.Vector3();
      b.getCenter(c).project(camera);
      return {
        minX, minY, maxX, maxY,
        cx: (c.x + 1) / 2 * w,
        cy: (1 - c.y) / 2 * h,
      };
    };

    // 全局防遮挡：投影设备 3D 包围盒，自然弹出在设备外侧不遮挡机身与机柜的位置，并用细引导线连接
    const positionPanel = () => {
      const ep = selectedEndpointRef.current;
      const anchorIds: number[] = ep
        ? (ep[0] === ep[1] ? [ep[0]] : [ep[0], ep[1]])
        : (() => {
            const single = hoveredDevIdRef.current ?? highlightDevRef.current ?? null;
            return single != null ? [single] : [];
          })();
      const w = container.clientWidth;
      const h = container.clientHeight;
      const projected = anchorIds.map((id) => {
        const entry = devEntries.find((d) => d.device.id === id);
        if (!entry) return null;
        const box = projectScreenBox(entry.obj, w, h);
        if (!box) return null;
        return { id, box };
      });
      const valid = projected.filter((p): p is { id: number; box: NonNullable<ReturnType<typeof projectScreenBox>> } => p != null);
      const svgEl = leaderSvgRef.current;
      const leaderParts: string[] = [];
      const placedCards: { x: number; y: number; w: number; h: number }[] = [];
      const allBoxes = valid.map((v) => v.box);
      const leftMostId = valid.length === 2 ? (valid[0].box.cx <= valid[1].box.cx ? valid[0].id : valid[1].id) : null;

      for (const p of valid) {
        const panelEl = panelRefs.current[p.id];
        if (!panelEl) continue;
        const cardW = panelEl.offsetWidth || 256;
        const cardH = panelEl.offsetHeight || 180;
        const gap = 18;
        const pad = 12;
        const b = p.box;

        const prefer = valid.length === 2
          ? (p.id === leftMostId ? 'left' : 'right')
          : (b.cx > w * 0.5 ? 'left' : 'right');

        const candidates: { side: string; x: number; y: number }[] = [
          { side: 'right', x: b.maxX + gap, y: clampVal(b.cy - cardH / 2, pad, h - cardH - pad) },
          { side: 'left', x: b.minX - cardW - gap, y: clampVal(b.cy - cardH / 2, pad, h - cardH - pad) },
          { side: 'top', x: clampVal(b.cx - cardW / 2, pad, w - cardW - pad), y: b.minY - cardH - gap },
          { side: 'bottom', x: clampVal(b.cx - cardW / 2, pad, w - cardW - pad), y: b.maxY + gap },
        ];

        let best = candidates[0];
        let bestScore = Infinity;
        for (const cand of candidates) {
          const cx = clampVal(cand.x, pad, w - cardW - pad);
          const cy = clampVal(cand.y, pad, h - cardH - pad);
          const clipPenalty = (Math.abs(cx - cand.x) + Math.abs(cy - cand.y)) * 120;
          let overlap = 0;
          for (const ob of allBoxes) {
            overlap += rectOverlap(cx, cy, cardW, cardH, ob.minX - 6, ob.minY - 6, ob.maxX - ob.minX + 12, ob.maxY - ob.minY + 12);
          }
          for (const pc of placedCards) {
            overlap += rectOverlap(cx, cy, cardW, cardH, pc.x - 8, pc.y - 8, pc.w + 16, pc.h + 16) * 2;
          }
          const sideBonus = cand.side === prefer ? -400 : 0;
          const score = overlap * 10 + clipPenalty + sideBonus;
          if (score < bestScore) {
            bestScore = score;
            best = { side: cand.side, x: cx, y: cy };
          }
        }

        placedCards.push({ x: best.x, y: best.y, w: cardW, h: cardH });
        panelEl.style.left = `${Math.round(best.x)}px`;
        panelEl.style.top = `${Math.round(best.y)}px`;
        panelEl.style.opacity = '1';

        const ax = clampVal(b.cx, best.x, best.x + cardW);
        const ay = clampVal(b.cy, best.y, best.y + cardH);
        const tx = clampVal(b.cx, 4, w - 4);
        const ty = clampVal(b.cy, 4, h - 4);
        leaderParts.push(
          `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${tx.toFixed(1)}" y2="${ty.toFixed(1)}" stroke="${palette.primary}" stroke-opacity="0.72" stroke-width="1.5" stroke-dasharray="4 3" />` +
          `<circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="3.5" fill="${palette.primary}" stroke="${palette.surface}" stroke-width="1.5" />`
        );
      }
      if (svgEl) svgEl.innerHTML = leaderParts.join('');
    };
    // ---------- 网口建模 + 跳线：按网卡在设备背板生成端口，端口之间直接连线 ----------
    const portGroup = new THREE.Group();
    portGroup.name = 'ports';
    scene.add(portGroup);
    const portHoverGroup = new THREE.Group();
    const portHoverBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    const portHoverEdgesGeo = new THREE.EdgesGeometry(portHoverBoxGeo);
    const portHoverFillMat = new THREE.MeshBasicMaterial({ color: hlHex, transparent: true, opacity: 0.22, depthWrite: false });
    const portHoverLineMat = new THREE.LineBasicMaterial({ color: hlHex, transparent: true, opacity: 0.98 });
    const portHoverFill = new THREE.Mesh(portHoverBoxGeo, portHoverFillMat);
    portHoverFill.renderOrder = 7;
    const portHoverLine = new THREE.LineSegments(portHoverEdgesGeo, portHoverLineMat);
    portHoverLine.renderOrder = 8;
    portHoverGroup.add(portHoverFill, portHoverLine);
    portHoverGroup.visible = false;
    scene.add(portHoverGroup);
    disposables.push(portHoverBoxGeo, portHoverEdgesGeo, portHoverFillMat, portHoverLineMat);

    // 选中/悬停跳线时：本端（青蓝）与对端（翠绿）网口同步框选高亮 + 外圈脉冲定位环 + 端口标签
    const epTagCache = new Map<string, THREE.CanvasTexture>();
    const epTagTexture = (text: string, hexStr: string): THREE.CanvasTexture | null => {
      const key = `${text}|${hexStr}`;
      const hit = epTagCache.get(key);
      if (hit) return hit;
      const cv = document.createElement('canvas');
      cv.width = 360;
      cv.height = 84;
      const ctx = cv.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = 'rgba(18, 22, 31, 0.92)';
      ctx.beginPath();
      ctx.roundRect(4, 4, cv.width - 8, cv.height - 8, 18);
      ctx.fill();
      ctx.strokeStyle = hexStr;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.fillStyle = hexStr;
      ctx.beginPath();
      ctx.arc(28, cv.height / 2, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 30px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 48, cv.height / 2 + 1, cv.width - 64);
      const tex = new THREE.CanvasTexture(cv);
      tex.anisotropy = 4;
      epTagCache.set(key, tex);
      disposables.push(tex);
      return tex;
    };

    const epRingGeo = new THREE.RingGeometry(0.015, 0.022, 28);
    disposables.push(epRingGeo);
    const createEndpointRig = (hexColor: number, hexCss: string, roleLabel: string) => {
      const grp = new THREE.Group();
      const boxMesh = new THREE.Mesh(
        portHoverBoxGeo,
        new THREE.MeshBasicMaterial({ color: hexColor, transparent: true, opacity: 0.42, depthWrite: false })
      );
      boxMesh.renderOrder = 11;
      const lineMesh = new THREE.LineSegments(
        portHoverEdgesGeo,
        new THREE.LineBasicMaterial({ color: hexColor, transparent: true, opacity: 1 })
      );
      lineMesh.renderOrder = 12;
      const ringMesh = new THREE.Mesh(
        epRingGeo,
        new THREE.MeshBasicMaterial({
          color: hexColor,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.92,
          depthTest: false,
          depthWrite: false,
        })
      );
      ringMesh.renderOrder = 14;
      const spriteMat = new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false });
      const sprite = new THREE.Sprite(spriteMat);
      sprite.scale.set(0.145, 0.034, 1);
      sprite.renderOrder = 15;
      grp.visible = false;
      scene.add(grp);
      grp.add(ringMesh, sprite);
      const boxGrp = new THREE.Group();
      boxGrp.add(boxMesh, lineMesh);
      boxGrp.visible = false;
      scene.add(boxGrp);
      disposables.push(
        boxMesh.material as THREE.Material,
        lineMesh.material as THREE.Material,
        ringMesh.material as THREE.Material,
        spriteMat
      );
      return { grp, boxGrp, boxMesh, ringMesh, sprite, spriteMat, hexCss, roleLabel };
    };
    const epARig = createEndpointRig(hlHex, palette.primary, '本端');
    const epBRig = createEndpointRig(hexToNumber(palette.statusColors.ok), palette.statusColors.ok, '对端');
    const cableGroup = new THREE.Group();
    cableGroup.name = 'cables';
    scene.add(cableGroup);

    const portMeshes = new Map<number, THREE.Mesh>();      // portId -> 拾取用网格
    const portPicks: THREE.Mesh[] = [];
    const portAnchor = new Map<
      number,
      { mouth: THREE.Vector3; n: THREE.Vector3; kind: string; outDist: number; rackPos: THREE.Vector3; rowId: number; rotZ?: number }
    >();
    const portInfo = new Map<number, PortGeom>();
    /** 每条线缆的全部可高亮材质（线身 + 两端接头 + 光纤尾纤） */
    const cableMats = new Map<number, THREE.MeshStandardMaterial[]>();
    /** 每条线缆的描边外壳（含线身、两端接头、尾纤），hover 时显示 */
    const cableHalos = new Map<number, THREE.Object3D[]>();
    const cableTags = new Map<number, THREE.Sprite>();
    const cableById = new Map<number, CablingLinkRow>();
    const pickTubes: THREE.Mesh[] = [];
    let hoveredCableId: number | null = null;

    // 与端口面板一致的网卡分组：enp94s0f3→enp94s0、eth_1_0_7→eth_1_0、NIC1f0→NIC1、GE1→GE
    const cardOf = (name: string) => {
      let m = name.match(/^(.*?)f\d+np\d+$/);
      if (m) return m[1];
      m = name.match(/^(.*?)f\d+$/);
      if (m) return m[1];
      m = name.match(/^(.*)_\d+$/);
      if (m) return m[1];
      m = name.match(/^(.*?)\d+$/);
      if (m) return m[1];
      return name;
    };

    // 端口材质按主题取色：深色主题用亮金属口，浅色主题用深色口，保证与设备面板有对比
    const portCageMat = new THREE.MeshStandardMaterial({
      color: light ? 0x4a5666 : 0xdfe9f7,
      metalness: 0.35,
      roughness: 0.36,
      emissive: light ? 0x000000 : 0x7c8da6,
      emissiveIntensity: light ? 0 : 1,
    });
    const portPlasticMat = new THREE.MeshStandardMaterial({
      color: light ? 0x46525f : 0x8b96a6,
      metalness: 0.2,
      roughness: 0.55,
      emissive: light ? 0x000000 : 0x39424f,
      emissiveIntensity: light ? 0 : 0.35,
    });
    // 笼子侧面/卡扣用的深一档金属
    const portCageDarkMat = new THREE.MeshStandardMaterial({
      color: light ? 0x3f4a58 : 0xa9b8cc,
      metalness: 0.72,
      roughness: 0.42,
      emissive: light ? 0x000000 : 0x5c6b82,
      emissiveIntensity: light ? 0 : 0.5,
    });
    disposables.push(portCageDarkMat);
    const portCavityMat = new THREE.MeshStandardMaterial({
      color: light ? 0x38424f : 0x2b3440,
      metalness: 0.2,
      roughness: 0.75,
      emissive: light ? 0x000000 : 0x1b2430,
      emissiveIntensity: light ? 0 : 1,
    });
    // 网卡挡板：每张网卡一块底板，相邻网卡换颜色，端口按卡分组更好辨认
    const plateColorsDark = [0x63738b, 0x7a6a86, 0x6f7f6a, 0x86756a, 0x6a7f86, 0x86777f];
    const plateColorsLight = [0x8492a4, 0x96869f, 0x8b9c86, 0xa19186, 0x86a0a8, 0xa1949b];
    const cardPlateMats = (light ? plateColorsLight : plateColorsDark).map(
      (c) =>
        new THREE.MeshStandardMaterial({
          color: c,
          metalness: 0.3,
          roughness: 0.5,
          emissive: light ? 0x000000 : c,
          emissiveIntensity: light ? 0 : 0.45,
        })
    );
    // 已插线光模块：比笼子略亮的金属
    const portModuleMat = new THREE.MeshStandardMaterial({
      color: light ? 0x8d9aac : 0xb9c8dc,
      metalness: 0.3,
      roughness: 0.4,
      emissive: light ? 0x000000 : 0x4a5778,
      emissiveIntensity: light ? 0 : 0.55,
    });
    disposables.push(portModuleMat);
    const portPinMat = new THREE.MeshStandardMaterial({
      color: 0xe0bb63,
      metalness: 0.55,
      roughness: 0.38,
      emissive: 0xb08a3c,
      emissiveIntensity: 0.95,
    });
    disposables.push(portPinMat);
    const ledOnMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    const ledAmberMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const ledOffMat = new THREE.MeshBasicMaterial({ color: hexToNumber(palette.three.ledOff) });
    disposables.push(ledOnMat, ledAmberMat, ledOffMat);
    disposables.push(portCageMat, portPlasticMat, portCavityMat, ...cardPlateMats);
    // 端口/跳线拾取网格共用的透明材质
    const portPickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const cablePickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    disposables.push(portPickMat, cablePickMat);

    // 设备背板上按网卡建模端口：每张网卡占一条横向带，带内端口依次排开
    const portParents = new Set<THREE.Object3D>();
    // 端口零件几何缓存（同类端口共用几何，减少内存与 GC）
    const portGeoCache = new Map<string, THREE.BufferGeometry>();
    const geoOf = (key: string, make: () => THREE.BufferGeometry) => {
      const hit = portGeoCache.get(key);
      if (hit) return hit;
      const g = make();
      portGeoCache.set(key, g);
      disposables.push(g);
      return g;
    };
    const portOptCache = new Map<string, ReturnType<typeof opticalModuleGeometries>>();
    const optOf = (kind: string, dims: ReturnType<typeof portMetrics>) => {
      const hit = portOptCache.get(kind);
      if (hit) return hit;
      const made = opticalModuleGeometries(dims, kind);
      disposables.push(made.module, made.bail, made.face);
      portOptCache.set(kind, made);
      return made;
    };

    const setPorts = (list: PortGeom[]) => {
      for (const parent of portParents) {
        for (const child of [...parent.children]) {
          if (child.userData?.isPort) parent.remove(child);
        }
      }
      portParents.clear();
      portPicks.length = 0;
      portMeshes.clear();
      portAnchor.clear();
      portInfo.clear();
      if (!list.length) return;
      // 已记录跳线的端口：即使采集状态是 unknown，也说明口上插了模块/线
      const linkedPortIds = new Set<number>();
      for (const l of allCablesRef.current) {
        linkedPortIds.add(l.a_port_id);
        if (l.b_port_id != null) linkedPortIds.add(l.b_port_id);
      }
      const MAX_PORTS = 1500;
      const capped = list.length > MAX_PORTS ? list.slice(0, MAX_PORTS) : list;

      const byDevice = new Map<number, PortGeom[]>();
      for (const pt of capped) {
        const arr = byDevice.get(pt.device_id);
        if (arr) arr.push(pt);
        else byDevice.set(pt.device_id, [pt]);
      }

      // 端口类型排序：电口在前、光口在后、FC 最后
      const kindOrder = (k: string) => ({ rj45: 0, sfp: 1, sfp_plus: 2, sfp28: 3, qsfp: 4, qsfp28: 5, lc: 6 }[k] ?? 7);

      for (const [devId, ports] of byDevice) {
        const ga = devGroups.get(devId);
        const rackEntry = entries.find((en) => en.rack.id === ports[0].rack_id);
        if (!ga || !rackEntry) continue;
        const parent = ga.obj;
        portParents.add(parent);
        parent.updateWorldMatrix(true, false);

        const devH = ga.h;
        const zRear = -ga.d / 2;
        const panelW = 0.4826;          // 19 寸面板内宽
        const rearFace = zRear - (panelW * 0.012) / 2;
        const mouthZ = rearFace - PORT_VISIBLE_DEPTH;
        const outward = new THREE.Vector3(0, 0, -1)
          .applyQuaternion(rackEntry.group.quaternion)
          .normalize();
        const PITCH_K = 1.12;

        const renderSinglePort = (
          pt: PortGeom,
          px: number,
          py: number,
          fit: number,
          w: number,
          h: number,
          pickW: number,
          pickH: number,
          rotZ = 0
        ) => {
          const pd = portMetrics(pt.kind);
          const isRj45 = pt.kind === 'rj45' || pt.kind === 'unknown';
          const place = (mesh: THREE.Mesh) => {
            mesh.scale.setScalar(fit);
            mesh.position.set(px, py, mouthZ);
            if (rotZ) mesh.rotation.z = rotZ;
            mesh.userData.isPort = true;
            parent.add(mesh);
          };

          const frame = new THREE.Mesh(
            geoOf(`${pt.kind}:cage`, () => cageGeometry(pd)),
            isRj45 ? [portPlasticMat, portCageMat] : [portCageMat, portCageDarkMat]
          );
          place(frame);

          const cavity = new THREE.Mesh(
            geoOf(`${pt.kind}:cav`, () => cavityGeometry(pd, 0)),
            portCavityMat
          );
          place(cavity);

          if (isRj45) {
            const pins = new THREE.Mesh(geoOf('rj45:pins', () => rj45ContactGeometry(pd)), portPinMat);
            place(pins);
            const notch = new THREE.Mesh(geoOf('rj45:notch', () => rj45NotchGeometry(pd)), portCavityMat);
            place(notch);
          } else {
            const latch = new THREE.Mesh(
              geoOf(`${pt.kind}:latch`, () => cageLatchGeometry(pd)),
              portCageDarkMat
            );
            place(latch);
          }

          const equipped = pt.link_status === 'up' || linkedPortIds.has(pt.id);
          if (!isRj45 && equipped) {
            const opt = optOf(pt.kind, pd);
            place(new THREE.Mesh(opt.module, portModuleMat));
            place(new THREE.Mesh(opt.bail, portCageDarkMat));
            place(new THREE.Mesh(opt.face, portCavityMat));
          }

          const ledGeo = geoOf('led:small', () => new THREE.BoxGeometry(0.0011, 0.0011, 0.0009));
          const up = pt.link_status === 'up';
          const cosR = Math.cos(rotZ);
          const sinR = Math.sin(rotZ);
          const leds: Array<[number, THREE.Material]> = [
            [-w * 0.3, up ? ledOnMat : ledOffMat],
            [w * 0.3, up ? ledAmberMat : ledOffMat],
          ];
          const lyBase = h * 0.5 + 0.0012;
          for (const [dx, mat] of leds) {
            const led = new THREE.Mesh(ledGeo, mat);
            led.position.set(
              px + dx * cosR - lyBase * sinR,
              py + dx * sinR + lyBase * cosR,
              rearFace - 0.0007
            );
            if (rotZ) led.rotation.z = rotZ;
            led.userData.isPort = true;
            parent.add(led);
          }

          const pickBox = new THREE.Mesh(
            geoOf('port:pick', () => new THREE.BoxGeometry(1, 1, 1)),
            portPickMat
          );
          pickBox.scale.set(pickW, pickH, 0.032);
          pickBox.position.set(px, py, rearFace - 0.01);
          if (rotZ) pickBox.rotation.z = rotZ;
          pickBox.userData.isPort = true;
          pickBox.userData.portId = pt.id;
          pickBox.userData.portDims = { w: w * 1.04, h: h * 1.04, d: PORT_VISIBLE_DEPTH + 0.004 };
          parent.add(pickBox);
          portPicks.push(pickBox);
          portMeshes.set(pt.id, pickBox);
          portInfo.set(pt.id, pt);

          const outDist = Math.max(0.01, -(ga.obj.position.z + mouthZ));
          portAnchor.set(pt.id, {
            mouth: parent.localToWorld(new THREE.Vector3(px, py, mouthZ)),
            n: outward.clone(),
            kind: pt.kind,
            outDist,
            rackPos: rackEntry.group.position.clone(),
            rowId: rackEntry.rowId,
            rotZ,
          });
        };

        // 1. 服务器端口：已指定槽位按指定槽位，未指定槽位的旧网卡自动顺延落入空闲槽位
        let slottedBySlot = new Map<string, PortGeom[]>();
        let unassigned: PortGeom[] = [];
        if (ga.rearLayout) {
          const assigned = assignServerPortsToSlots(ga.rearLayout, ports);
          slottedBySlot = assigned.bySlot;
          unassigned = assigned.overflow;
        } else {
          unassigned = ports;
        }

        let slotColorIdx = 0;
        for (const [slotId, sPorts] of slottedBySlot) {
          const slotSpec = findRearSlot(ga.rearLayout!, slotId)!;
          sPorts.sort((a, b) => a.seq - b.seq || a.id - b.id);
          const slotCX = -slotSpec.x * panelW;
          const slotCY = slotSpec.y * devH;
          const slotW = slotSpec.w * panelW;
          const slotH = slotSpec.h * devH;
          const isVert = slotSpec.orientation === 'vertical';
          const rotZ = isVert ? Math.PI / 2 : 0;
          const frameW = (isVert ? slotH : slotW) - 0.004;
          const frameH = (isVert ? slotW : slotH) - 0.003;

          let maxNatW = 0;
          let maxNatH = 0;
          for (const sp of sPorts) {
            const m = portMetrics(sp.kind);
            if (m.w > maxNatW) maxNatW = m.w;
            if (m.h > maxNatH) maxNatH = m.h;
          }
          let rows = 1;
          let cols = sPorts.length;
          if (cols * maxNatW * PITCH_K > frameW && maxNatH * 2.5 <= frameH) {
            rows = 2;
            cols = Math.ceil(sPorts.length / 2);
          }
          const natSpanW = cols * maxNatW * PITCH_K;
          const natSpanH = (rows - 1) * maxNatH * 1.38 + maxNatH;
          const fit = Math.min(1, (frameW - 0.004) / natSpanW, (frameH - 0.0028) / (natSpanH + 0.0024));
          const w = maxNatW * fit;
          const h = maxNatH * fit;
          const pitch = w * PITCH_K;
          const vStep = Math.min(h * 1.38, frameH / Math.max(rows, 1));
          const portSpanW = Math.max(w, cols * pitch - (pitch - w));
          const portSpanH = Math.max(h, (rows - 1) * vStep + h);
          const bracketW = Math.min(frameW, Math.max(portSpanW + 0.0048, frameW * 0.94));
          const bracketH = Math.min(frameH + 0.001, Math.max(portSpanH + 0.0032, frameH * 0.88));

          const bracket = new THREE.Mesh(
            geoOf(`bracket:${bracketW.toFixed(4)}:${bracketH.toFixed(4)}:${portSpanW.toFixed(4)}:${portSpanH.toFixed(4)}`, () =>
              bracketGeometry(bracketW, bracketH, portSpanW + 0.0008, portSpanH + 0.0008)
            ),
            cardPlateMats[slotColorIdx % cardPlateMats.length]
          );
          bracket.position.set(slotCX, slotCY, rearFace - 0.0004);
          if (rotZ) bracket.rotation.z = rotZ;
          bracket.userData.isPort = true;
          parent.add(bracket);
          slotColorIdx += 1;

          const cosR = Math.cos(rotZ);
          const sinR = Math.sin(rotZ);
          sPorts.forEach((pt, idx) => {
            const subRow = Math.floor(idx / cols);
            const col = idx % cols;
            // 背面正视左→右对应局部 +X→-X
            const lx = ((cols - 1) / 2 - col) * pitch;
            const ly = ((rows - 1) / 2 - subRow) * vStep;
            const px = slotCX + lx * cosR - ly * sinR;
            const py = slotCY + lx * sinR + ly * cosR;
            const pd = portMetrics(pt.kind);
            const pw = pd.w * fit;
            const ph = pd.h * fit;
            renderSinglePort(
              pt,
              px,
              py,
              fit,
              pw,
              ph,
              pitch * 0.98,
              Math.max(vStep * 0.92, ph * 1.5),
              rotZ
            );
          });
        }

        if (!unassigned.length) continue;

        // 交换机统一使用左侧 Console+MGMT 管理区 + 右侧业务端口左→右分组排布
        if (ga.type === 'switch') {
          const sw = layoutSwitchPorts(unassigned, devH, ga.u || 1);
          if (sw.mgmtPorts.length > 0) {
            const mpt = sw.mgmtPorts[0];
            const pd = portMetrics(mpt.kind);
            renderSinglePort(mpt, sw.mgmtCenterX, 0, 1, pd.w, pd.h, pd.w * 1.25, pd.h * 1.5, 0);
          }
          sw.groups.forEach((g, gi) => {
            const bracket = new THREE.Mesh(
              geoOf(
                `bracket:${g.bracketW.toFixed(4)}:${g.bracketH.toFixed(4)}:${g.portSpanW.toFixed(4)}:${g.portSpanH.toFixed(4)}`,
                () => bracketGeometry(g.bracketW, g.bracketH, g.portSpanW + 0.0008, g.portSpanH + 0.0008)
              ),
              cardPlateMats[gi % cardPlateMats.length]
            );
            bracket.position.set(g.centerX, g.centerY, rearFace - 0.0004);
            bracket.userData.isPort = true;
            parent.add(bracket);

            const groupW = g.pitch * g.cols;
            const leftStart = g.centerX + groupW / 2;
            const baseW = portMetrics(g.ports[0].kind).w;
            g.ports.forEach((pt, idx) => {
              const subRow = idx % g.rows;
              const col = Math.floor(idx / g.rows);
              const px = leftStart - g.pitch * (col + 0.5);
              const py = g.centerY + ((g.rows - 1) / 2 - subRow) * g.vStep;
              renderSinglePort(
                pt,
                px,
                py,
                g.w / baseW,
                g.w,
                g.h,
                g.pitch * 0.98,
                Math.max(g.vStep * 0.92, g.h * 1.5),
                0
              );
            });
          });
          continue;
        }

        // 2. 未绑定卡槽的端口（存储或旧未绑槽位的服务器端口）：走自动横排兜底
        const groups = new Map<string, PortGeom[]>();
        for (const pt of unassigned) {
          const k = `${cardOf(pt.name)}#${pt.kind}#${pt.speed_mbps}`;
          const arr = groups.get(k);
          if (arr) arr.push(pt);
          else groups.set(k, [pt]);
        }
        const groupList = [...groups.entries()]
          .map(([k, g]) => {
            g.sort((a, b) => a.seq - b.seq || a.id - b.id);
            return { key: k, ports: g, size: portMetrics(g[0].kind) };
          })
          .sort((a, b) => a.key.localeCompare(b.key));

        const maxPortRows = (ga.u || 1) >= 4 ? 4 : 2;
        const laneH = devH;
        const padW = ga.rearLayout ? 0.075 : 0.008;
        const usableW = Math.max(0.12, panelW - padW * 2);

        const metrics = groupList.map((g) => {
          const vStep = g.size.h * 1.55;
          const rowsFit = Math.max(1, Math.min(maxPortRows, Math.floor((laneH - g.size.h * 0.3) / vStep)));
          return {
            ...g,
            rows: 1,
            rowsFit,
            cols: g.ports.length,
            vStep,
            pitch: g.size.w * PITCH_K,
            width: g.ports.length * g.size.w * PITCH_K,
          };
        });
        const widthOf = (m: { cols: number; pitch: number }) => m.cols * m.pitch;
        const groupGap = 0.008;
        const totalWidth = () => metrics.reduce((sum, m) => sum + widthOf(m), 0) + groupGap * (metrics.length - 1);
        while (totalWidth() > usableW) {
          const cand = metrics.reduce((a, b) => (b.rows < b.rowsFit && widthOf(b) > widthOf(a) ? b : a), metrics[0]);
          if (!cand || cand.rows >= cand.rowsFit) break;
          cand.rows += 1;
          cand.cols = Math.ceil(cand.ports.length / cand.rows);
        }
        const tightFit = Math.min(1, usableW / totalWidth());
        const totalCols = metrics.reduce((sum, m) => sum + m.cols, 0);
        const lanes = [{ items: metrics, cols: totalCols }];

        lanes.forEach((lane, li) => {
          if (!lane.items.length) return;
          const laneCenterY = ga.rearLayout ? -devH * 0.3 : devH / 2 - laneH * (li + 0.5);
          const laneWidth = lane.items.reduce((sum, m) => sum + widthOf(m) * tightFit, 0) + groupGap * (lane.items.length - 1);
          const rightEdge = panelW / 2 - padW;
          const isServer = ga.type === 'server' || ga.type === 'storage';
          const mirror = isServer ? -1 : 1;
          let cursor = isServer ? (ga.rearLayout ? -laneWidth / 2 : 0) : -laneWidth / 2;
          if (isServer && !ga.rearLayout && cursor + laneWidth > rightEdge) cursor = rightEdge - laneWidth;

          lane.items.forEach((m, gi) => {
            const dims = m.size;
            const fit = tightFit;
            const w = dims.w * fit;
            const h = dims.h * fit;
            const vStep = Math.min(m.vStep * fit, laneH / Math.max(m.rows, 1));
            const pitch = w * PITCH_K;
            const groupW = pitch * m.cols;

            const portSpanW = groupW - (pitch - w);
            const portSpanH = (m.rows - 1) * vStep + h;
            const bracketW = portSpanW + 0.0048;
            const bracketH = portSpanH + 0.0048;
            const bracket = new THREE.Mesh(
              geoOf(`bracket:${bracketW.toFixed(4)}:${bracketH.toFixed(4)}`, () =>
                bracketGeometry(bracketW, bracketH, portSpanW + 0.0008, portSpanH + 0.0008)
              ),
              cardPlateMats[(li * 2 + gi) % cardPlateMats.length]
            );
            bracket.position.set(mirror * (cursor + groupW / 2), laneCenterY, rearFace - 0.0004);
            bracket.userData.isPort = true;
            parent.add(bracket);

            m.ports.forEach((pt, i) => {
              const subRow = Math.floor(i / m.cols);
              const col = i % m.cols;
              const x = mirror * (cursor + pitch * (col + 0.5));
              const y = laneCenterY + ((m.rows - 1) / 2 - subRow) * vStep;
              renderSinglePort(pt, x, y, fit, w, h, pitch * 0.98, Math.max(vStep * 0.92, h * 1.5), 0);
            });

            cursor += groupW + groupGap;
          });
        });
      }
    };

    // 颜色口径与图例及 Industrial Steel 令牌保持一致：网线=翠绿，光纤/MPO=蓝青，DAC=紫灰，预留=琥珀，故障=砖红
    const CABLE_COLOR = {
      copper: hexToNumber(palette.linkColors.copper),
      fiber: hexToNumber(palette.linkColors.fiber),
      dac: hexToNumber(palette.linkColors.dac),
      reserved: hexToNumber(palette.linkColors.reserved),
      fault: hexToNumber(palette.linkColors.fault),
    };
    const cableColor = (kind: string, status: string) => {
      if (status === 'fault') return CABLE_COLOR.fault;
      if (status === 'reserved') return CABLE_COLOR.reserved;
      if (kind === 'om3' || kind === 'om4' || kind === 'mpo') return CABLE_COLOR.fiber;
      if (kind === 'dac') return CABLE_COLOR.dac;
      if (kind === 'cat6' || kind === 'cat6a') return CABLE_COLOR.copper;
      return CABLE_COLOR.copper;
    };

    /** 折线 + 圆角路径：用于机柜后方统一走线，避免自由贝塞尔在中段穿入设备 */
    const roundedPolyline = (points: THREE.Vector3[], radius = 0.035): THREE.Curve<THREE.Vector3> => {
      const pts = points.filter((p, i, arr) => i === 0 || p.distanceToSquared(arr[i - 1]) > 1e-7);
      if (pts.length < 2) {
        return new THREE.LineCurve3(points[0] ?? new THREE.Vector3(), points[1] ?? new THREE.Vector3());
      }
      const path = new THREE.CurvePath<THREE.Vector3>();
      let prev = pts[0];
      for (let i = 1; i < pts.length - 1; i++) {
        const corner = pts[i];
        const next = pts[i + 1];
        const vPrev = new THREE.Vector3().subVectors(prev, corner);
        const vNext = new THREE.Vector3().subVectors(next, corner);
        const lPrev = vPrev.length();
        const lNext = vNext.length();
        if (lPrev < 1e-5 || lNext < 1e-5) continue;
        const r = Math.min(radius, lPrev * 0.45, lNext * 0.45);
        const start = corner.clone().add(vPrev.normalize().multiplyScalar(r));
        const end = corner.clone().add(vNext.normalize().multiplyScalar(r));
        if (prev.distanceToSquared(start) > 1e-10) path.add(new THREE.LineCurve3(prev, start));
        path.add(new THREE.QuadraticBezierCurve3(start, corner.clone(), end));
        prev = end;
      }
      const last = pts[pts.length - 1];
      if (prev.distanceToSquared(last) > 1e-10) path.add(new THREE.LineCurve3(prev, last));
      return path;
    };

    // 接头几何按「端口类型 + 线缆类型」缓存：同一型号的接头只生成一次
    const connectorCache = new Map<string, ReturnType<typeof buildConnector>>();
    const connectorOf = (portKind: string, cableKind: string) => {
      const key = `${portKind}|${cableKind}`;
      let hit = connectorCache.get(key);
      if (!hit) {
        hit = buildConnector(portKind, cableKind);
        disposables.push(hit.body);
        if (hit.strands) disposables.push(hit.strands);
        connectorCache.set(key, hit);
      }
      return hit;
    };
    // 接头/尾纤材质改为“每条线独立”，这样 hover 时可以连同线身一起整根高亮；
    // 几何仍然共享，材质数量只随当前可见线缆数增长，并在 setCables 清理时释放。
    /** hover 高亮时提高饱和度，避免混白后发灰发淡 */
    const vividHoverColor = (color: number, forHalo = false) => {
      const c = new THREE.Color(color);
      const hsl = { h: 0, s: 0, l: 0 };
      c.getHSL(hsl);
      const s = Math.min(1, Math.max(hsl.s, 0.85));
      const l = forHalo ? (light ? 0.46 : 0.6) : light ? 0.48 : 0.56;
      return new THREE.Color().setHSL(hsl.h, s, l);
    };

    const cablePartMat = (color: number, kind: 'metal' | 'plastic' | 'strand') => {
      const base = new THREE.Color(color);
      const glow = vividHoverColor(color);
      const mat =
        kind === 'strand'
          ? new THREE.MeshStandardMaterial({
              color,
              emissive: base.clone().multiplyScalar(0.25),
              emissiveIntensity: 0.6,
              roughness: 0.45,
              metalness: 0.05,
            })
          : new THREE.MeshStandardMaterial({
              color: base.clone().multiplyScalar(kind === 'metal' ? 0.72 : 0.5),
              metalness: kind === 'metal' ? 0.5 : 0.08,
              roughness: kind === 'metal' ? 0.38 : 0.58,
              emissive: new THREE.Color(0x000000),
              emissiveIntensity: 0,
            });
      mat.userData.baseEmissive = mat.emissive.clone();
      mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
      mat.userData.glowColor = glow;
      return mat;
    };

    /**
     * 描边外壳：比线缆略粗的管，用菲涅尔边缘发光（轮廓处最亮），
     * 叠加在线身外侧形成“描边/光晕”，而不是简单把线本身调亮。
     */
    const haloMaterial = (color: number) => {
      const tint = vividHoverColor(color, true);
      return new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: tint },
          uOpacity: { value: light ? 0.82 : 0.95 },
        },
        vertexShader: `
          varying vec3 vN;
          varying vec3 vV;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vN = normalize(normalMatrix * normal);
            vV = -mv.xyz;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          varying vec3 vN;
          varying vec3 vV;
          uniform vec3 uColor;
          uniform float uOpacity;
          void main() {
            float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
            rim = pow(rim, 1.35);
            gl_FragColor = vec4(uColor, (0.08 + 0.92 * rim) * uOpacity);
          }
        `,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        blending: light ? THREE.NormalBlending : THREE.AdditiveBlending,
        side: THREE.FrontSide,
      });
    };

    // 端口到端口直接连线：接头严格沿端口轴线插入，线身从接头末端沿轴线起弧
    const setCables = (list: CablingLinkRow[]) => {
      for (const child of [...cableGroup.children]) {
        cableGroup.remove(child);
        child.traverse((o) => {
          const mesh = o as THREE.Mesh;
          // 共享的接头几何/材质在场景重建时统一释放，这里不要重复 dispose
          if (!o.userData?.sharedGeometry) mesh.geometry?.dispose?.();
          if (o.userData?.sharedMaterial) return;
          const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else if (m) m.dispose();
        });
      }
      pickTubes.length = 0;
      cableMats.clear();
      cableHalos.clear();
      cableById.clear();
      cableTags.clear();
      hoveredCableId = null;
      setHoveredCable(null);
      if (!list.length) return;

      // 按“机柜对”分组，给每组分配平行走线槽位；同组线在走线层里按 y/深度错开，形成线束
      const pairGroups = new Map<string, CablingLinkRow[]>();
      for (const l of list) {
        const a = portAnchor.get(l.a_port_id);
        if (!a) continue;
        const b = l.b_port_id ? portAnchor.get(l.b_port_id) : null;
        if (!b) {
          // 外部端点：在端口上插出接头 + 约 4cm 直线短尾线 + 扁平外向箭头 Sprite 徽章
          const radius = mediaRadius(l.cable_kind);
          const color = cableColor(l.cable_kind, l.status);
          const ca = connectorOf(a.kind, l.cable_kind);
          const pA = a.mouth.clone().addScaledVector(a.n, ca.anchor);
          const pEnd = pA.clone().addScaledVector(a.n, 0.04);
          const stubCurve = new THREE.LineCurve3(pA, pEnd);
          const stubGeo = new THREE.TubeGeometry(stubCurve, 16, radius, 10, false);
          const stubMat = new THREE.MeshStandardMaterial({
            color,
            emissive: new THREE.Color(color).multiplyScalar(0.15),
            emissiveIntensity: 1,
            roughness: 0.55,
            metalness: 0.05,
          });
          stubMat.userData.baseEmissive = stubMat.emissive.clone();
          stubMat.userData.baseEmissiveIntensity = 1;
          stubMat.userData.glowColor = vividHoverColor(color);
          const partMats: THREE.MeshStandardMaterial[] = [stubMat];

          const stubMesh = new THREE.Mesh(stubGeo, stubMat);
          stubMesh.renderOrder = 4;
          stubMesh.userData.linkId = l.id;
          cableGroup.add(stubMesh);
          cableById.set(l.id, l);

          const haloMat = haloMaterial(color);
          const haloGeo = new THREE.TubeGeometry(stubCurve, 16, radius * 1.55 + 0.001, 10, false);
          const halo = new THREE.Mesh(haloGeo, haloMat);
          halo.renderOrder = 3;
          halo.visible = false;
          halo.userData.linkId = l.id;
          cableGroup.add(halo);
          cableHalos.set(l.id, [halo]);

          const metal = ca.shape !== 'rj45';
          const bodyMat = cablePartMat(color, metal ? 'metal' : 'plastic');
          partMats.push(bodyMat);
          const connMesh = new THREE.Mesh(ca.body, bodyMat);
          connMesh.position.copy(a.mouth);
          connMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), a.n);
          if (a.rotZ) {
            connMesh.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), a.rotZ));
          }
          connMesh.renderOrder = 5;
          connMesh.userData.linkId = l.id;
          connMesh.userData.sharedGeometry = true;
          cableGroup.add(connMesh);

          const extTex = extBadgeTexture(l.status);
          if (extTex) {
            const badge = new THREE.Sprite(
              new THREE.SpriteMaterial({ map: extTex, transparent: true, depthWrite: false })
            );
            badge.position.copy(pEnd).addScaledVector(a.n, 0.012);
            badge.scale.set(0.022, 0.022, 1);
            badge.renderOrder = 6;
            badge.userData.linkId = l.id;
            cableGroup.add(badge);
          }

          cableMats.set(l.id, partMats);
          const pick = new THREE.Mesh(
            new THREE.TubeGeometry(stubCurve, 12, Math.max(radius * 3, 0.024), 5, false),
            cablePickMat
          );
          pick.userData.linkId = l.id;
          pick.userData.sharedMaterial = true;
          cableGroup.add(pick);
          pickTubes.push(pick);
          continue;
        }
        const key = [
          a.rackPos.x.toFixed(2), a.rackPos.z.toFixed(2),
          b.rackPos.x.toFixed(2), b.rackPos.z.toFixed(2),
        ].join('|');
        const arr = pairGroups.get(key);
        if (arr) arr.push(l); else pairGroups.set(key, [l]);
      }
      const pairLane = new Map<number, { lane: number; groupDepth: number }>();
      const pairKeys = [...pairGroups.keys()].sort();
      pairKeys.forEach((key, gi) => {
        const group = pairGroups.get(key)!;
        const midYOf = (l: CablingLinkRow) => {
          const a = portAnchor.get(l.a_port_id)!;
          const b = portAnchor.get(l.b_port_id!)!;
          return (a.mouth.y + b.mouth.y) / 2;
        };
        group.sort((x, y) => midYOf(x) - midYOf(y) || x.id - y.id);
        const n = group.length;
        // 不同机柜对之间也做少量深度错开，避免整片走线在同一个面上重叠
        const groupDepth = Math.max(-0.04, Math.min(0.04, (gi - (pairKeys.length - 1) / 2) * 0.008));
        group.forEach((l, i) => pairLane.set(l.id, { lane: i - (n - 1) / 2, groupDepth }));
      });

      for (const l of list) {
        const a = portAnchor.get(l.a_port_id);
        const b = l.b_port_id ? portAnchor.get(l.b_port_id) : null;
        if (!a || !b) continue;
        const radius = mediaRadius(l.cable_kind);
        const color = cableColor(l.cable_kind, l.status);

        const ca = connectorOf(a.kind, l.cable_kind);
        const cb = connectorOf(b.kind, l.cable_kind);
        // 线身起点 = 接头护套末端，和插头/网口严格同轴
        const pA = a.mouth.clone().addScaledVector(a.n, ca.anchor);
        const pB = b.mouth.clone().addScaledVector(b.n, cb.anchor);

        // 统一走线层：所有线先沿端口法线外伸到机柜后方（比机柜背板再外至少 8cm），
        // 避免从浅交换机出来或槽位负偏移时穿过深服务器或机柜箱体。
        const laneInfo = pairLane.get(l.id) ?? { lane: 0, groupDepth: 0 };
        const yOff = laneInfo.lane * 0.010;
        const depthOff = laneInfo.groupDepth + laneInfo.lane * 0.008;
        const trunkDepth = Math.max(rackD / 2 + 0.08, 0.56 + depthOff);
        const exitA = Math.max(0.012, trunkDepth - a.outDist - ca.anchor);
        const exitB = Math.max(0.012, trunkDepth - b.outDist - cb.anchor);
        const trunkA = pA.clone().addScaledVector(a.n, exitA);
        const trunkB = pB.clone().addScaledVector(b.n, exitB);

        // 2D XZ 线段与机柜包围盒相交检测：前后错排（即使同属一个 row_id）或途经其他机柜时走顶部桥架，不穿模
        const hitsAnyRackXZ = (x1: number, z1: number, x2: number, z2: number) => {
          const dx = x2 - x1;
          const dz = z2 - z1;
          for (const rkEn of entries) {
            const rotSide = Math.abs(Math.sin(rkEn.group.rotation.y)) > 0.5;
            const hx = (rotSide ? rackD : rackW) / 2 + 0.03;
            const hz = (rotSide ? rackW : rackD) / 2 + 0.03;
            const rx = rkEn.group.position.x;
            const rz = rkEn.group.position.z;
            let t0 = 0;
            let t1 = 1;
            const clip = (p: number, q: number) => {
              if (Math.abs(p) < 1e-8) return q >= 0;
              const r = q / p;
              if (p < 0) {
                if (r > t1) return false;
                if (r > t0) t0 = r;
              } else {
                if (r < t0) return false;
                if (r < t1) t1 = r;
              }
              return true;
            };
            if (
              clip(-dx, x1 - (rx - hx)) &&
              clip(dx, (rx + hx) - x1) &&
              clip(-dz, z1 - (rz - hz)) &&
              clip(dz, (rz + hz) - z1)
            ) {
              return true;
            }
          }
          return false;
        };

        const sameRearPlane =
          a.rowId === b.rowId &&
          a.n.dot(b.n) > 0.9 &&
          Math.abs(trunkA.clone().sub(trunkB).dot(a.n)) < 0.22 &&
          !hitsAnyRackXZ(trunkA.x, trunkA.z, trunkB.x, trunkB.z);

        const midY = (trunkA.y + trunkB.y) / 2 + yOff;
        let waypoints: THREE.Vector3[];
        if (sameRearPlane) {
          waypoints = [
            pA,
            trunkA,
            new THREE.Vector3(trunkA.x, midY, trunkA.z),
            new THREE.Vector3(trunkB.x, midY, trunkB.z),
            trunkB,
            pB,
          ];
        } else {
          const bridgeY = rackH + 0.12 + yOff;
          waypoints = [
            pA,
            trunkA,
            new THREE.Vector3(trunkA.x, bridgeY, trunkA.z),
            new THREE.Vector3(trunkB.x, bridgeY, trunkB.z),
            trunkB,
            pB,
          ];
        }
        const curve = roundedPolyline(waypoints, 0.035);

        // 线身：偏哑光的 PVC/LSZH 护套质感
        const geo = new THREE.TubeGeometry(curve, 72, radius, 14, false);
        const mat = new THREE.MeshStandardMaterial({
          color,
          emissive: new THREE.Color(color).multiplyScalar(0.08),
          emissiveIntensity: 1,
          roughness: 0.62,
          metalness: 0.02,
        });
        const baseEmissive = mat.emissive.clone();
        mat.userData.baseEmissive = baseEmissive;
        mat.userData.baseEmissiveIntensity = 1;
        mat.userData.glowColor = vividHoverColor(color);
        const partMats: THREE.MeshStandardMaterial[] = [mat];
        const tube = new THREE.Mesh(geo, mat);
        tube.renderOrder = 4;
        tube.userData.linkId = l.id;
        cableGroup.add(tube);
        cableById.set(l.id, l);

        // 线身外侧的紧贴描边外壳，hover 时才显示
        const haloMat = haloMaterial(color);
        const haloGeo = new THREE.TubeGeometry(curve, 72, radius * 1.55 + 0.001, 14, false);
        const halo = new THREE.Mesh(haloGeo, haloMat);
        halo.renderOrder = 3;
        halo.visible = false;
        halo.userData.linkId = l.id;
        cableGroup.add(halo);
        cableHalos.set(l.id, [halo]);

        // 接头：模型自身沿 +Z 设计，这里旋转到端口外法线，位置贴在口部平面
        for (const [anchor, conn] of [[a, ca], [b, cb]] as const) {
          const metal = conn.shape !== 'rj45';
          const bodyMat = cablePartMat(color, metal ? 'metal' : 'plastic');
          partMats.push(bodyMat);
          const connMesh = new THREE.Mesh(conn.body, bodyMat);
          connMesh.position.copy(anchor.mouth);
          connMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), anchor.n);
          if (anchor.rotZ) {
            connMesh.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), anchor.rotZ));
          }
          connMesh.renderOrder = 5;
          connMesh.userData.linkId = l.id;
          connMesh.userData.sharedGeometry = true;
          cableGroup.add(connMesh);

          // 插头/护套的描边外壳（放大一点，共用该线缆的 halo 材质）
          const connHalo = new THREE.Mesh(conn.body, haloMat);
          connHalo.position.copy(connMesh.position);
          connHalo.quaternion.copy(connMesh.quaternion);
          connHalo.scale.setScalar(1.09);
          connHalo.renderOrder = 3;
          connHalo.visible = false;
          connHalo.userData.linkId = l.id;
          connHalo.userData.sharedGeometry = true;
          connHalo.userData.sharedMaterial = true; // 材质由线身 halo 统一释放
          cableGroup.add(connHalo);
          cableHalos.get(l.id)!.push(connHalo);

          if (conn.strands) {
            const strandMat = cablePartMat(color, 'strand');
            partMats.push(strandMat);
            const strands = new THREE.Mesh(conn.strands, strandMat);
            strands.position.copy(anchor.mouth);
            strands.quaternion.copy(connMesh.quaternion);
            strands.renderOrder = 5;
            strands.userData.linkId = l.id;
            strands.userData.sharedGeometry = true;
            cableGroup.add(strands);

            const strandHalo = new THREE.Mesh(conn.strands, haloMat);
            strandHalo.position.copy(strands.position);
            strandHalo.quaternion.copy(strands.quaternion);
            strandHalo.scale.setScalar(1.12);
            strandHalo.renderOrder = 3;
            strandHalo.visible = false;
            strandHalo.userData.linkId = l.id;
            strandHalo.userData.sharedGeometry = true;
            strandHalo.userData.sharedMaterial = true;
            cableGroup.add(strandHalo);
            cableHalos.get(l.id)!.push(strandHalo);
          }
        }
        cableMats.set(l.id, partMats);

        // 线身标签：默认隐藏，只有悬停该线时才显示；位置偏到线的一侧，避免被线身贯穿
        if (l.cable_label) {
          const tex = labelTexture(l.cable_label);
          if (tex) {
            const t = 0.5;
            const mid = curve.getPoint(t);
            const dir = curve.getTangent(t);
            const offsetDir = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0));
            if (offsetDir.lengthSq() < 1e-6) offsetDir.set(1, 0, 0);
            offsetDir.normalize();
            const tag = new THREE.Sprite(
              new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false })
            );
            tag.position.copy(mid).add(offsetDir.multiplyScalar(0.055)).add(new THREE.Vector3(0, 0.018, 0));
            tag.scale.set(0.054, 0.0169, 1);
            tag.renderOrder = 6;
            tag.visible = false;
            cableGroup.add(tag);
            cableTags.set(l.id, tag);
          }
        }

        const pick = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 40, Math.max(radius * 3, 0.025), 5, false),
          cablePickMat
        );
        pick.userData.linkId = l.id;
        pick.userData.sharedMaterial = true;
        cableGroup.add(pick);
        pickTubes.push(pick);
      }
      applySelectedLink(selectedLinkRef.current);
    };

    // 外部端点小徽章贴图（扁平圆底 + 外向箭头），画一次缓存复用
    const extBadgeCache = new Map<string, THREE.CanvasTexture>();
    const extBadgeTexture = (status: string): THREE.CanvasTexture | null => {
      const key = status === 'fault' ? 'fault' : status === 'reserved' ? 'reserved' : 'up';
      const hit = extBadgeCache.get(key);
      if (hit) return hit;
      const cv = document.createElement('canvas');
      cv.width = 64;
      cv.height = 64;
      const ctx = cv.getContext('2d');
      if (!ctx) return null;
      const stroke = key === 'fault' ? palette.linkColors.fault : key === 'reserved' ? palette.linkColors.reserved : palette.primary;
      ctx.fillStyle = 'rgba(18, 22, 31, 0.92)';
      ctx.beginPath();
      ctx.arc(32, 32, 26, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(21, 43);
      ctx.lineTo(42, 22);
      ctx.moveTo(27, 22);
      ctx.lineTo(42, 22);
      ctx.lineTo(42, 37);
      ctx.stroke();
      const tex = new THREE.CanvasTexture(cv);
      tex.anisotropy = 4;
      extBadgeCache.set(key, tex);
      disposables.push(tex);
      return tex;
    };

    // 跳线标签贴图：写线缆编号，画一次缓存复用
    const labelCache = new Map<string, THREE.CanvasTexture>();
    const labelTexture = (text: string): THREE.CanvasTexture | null => {
      const key = `${text}|${light ? 'l' : 'd'}`;
      const hit = labelCache.get(key);
      if (hit) return hit;
      const cv = document.createElement('canvas');
      cv.width = 256;
      cv.height = 80;
      const ctx = cv.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = light ? 'rgba(255,255,255,0.94)' : 'rgba(22,27,38,0.88)';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.strokeStyle = light ? 'rgba(71,85,105,0.65)' : 'rgba(139,148,158,0.5)';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, cv.width - 4, cv.height - 4);
      ctx.fillStyle = palette.textPrimary;
      ctx.font = 'bold 40px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cv.width / 2, cv.height / 2 + 2);
      const tex = new THREE.CanvasTexture(cv);
      tex.anisotropy = 4;
      labelCache.set(key, tex);
      disposables.push(tex);
      return tex;
    };

    const placeEndpointRig = (
      rig: typeof epARig,
      portId: number | null | undefined,
      portName: string,
      yBias: number
    ) => {
      if (portId == null) {
        rig.grp.visible = false;
        rig.boxGrp.visible = false;
        return;
      }
      const anchor = portAnchor.get(portId);
      const pm = portMeshes.get(portId);
      if (!anchor || !pm) {
        rig.grp.visible = false;
        rig.boxGrp.visible = false;
        return;
      }
      pm.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      pm.matrixWorld.decompose(pos, quat, scl);
      const dims = pm.userData.portDims as { w: number; h: number; d: number } | undefined;

      rig.boxGrp.position.copy(anchor.mouth).addScaledVector(anchor.n, 0.0015);
      rig.boxGrp.quaternion.copy(quat);
      if (dims) {
        rig.boxGrp.scale.set(dims.w * 1.38, dims.h * 1.48, dims.d * 1.7);
      } else {
        rig.boxGrp.scale.set(0.022, 0.016, 0.012);
      }
      rig.boxGrp.visible = true;

      rig.grp.position.copy(anchor.mouth).addScaledVector(anchor.n, 0.009);
      rig.ringMesh.position.set(0, 0, 0);
      rig.ringMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), anchor.n);
      const tex = epTagTexture(`${rig.roleLabel}: ${portName}`, rig.hexCss);
      if (tex) {
        rig.spriteMat.map = tex;
        rig.spriteMat.needsUpdate = true;
        rig.sprite.position.set(anchor.n.x * 0.032, 0.026 + yBias, anchor.n.z * 0.032);
        rig.sprite.visible = true;
      } else {
        rig.sprite.visible = false;
      }
      rig.grp.visible = true;
    };

    const updateLinkPortHighlights = () => {
      const activeId = hoveredCableId ?? selectedLinkRef.current;
      if (activeId == null) {
        epARig.grp.visible = false;
        epARig.boxGrp.visible = false;
        epBRig.grp.visible = false;
        epBRig.boxGrp.visible = false;
        return;
      }
      const link =
        cableById.get(activeId) ??
        allCablesRef.current.find((l) => l.id === activeId) ??
        cablesRef.current.find((l) => l.id === activeId);
      if (!link) {
        epARig.grp.visible = false;
        epARig.boxGrp.visible = false;
        epBRig.grp.visible = false;
        epBRig.boxGrp.visible = false;
        return;
      }
      placeEndpointRig(epARig, link.a_port_id, link.a_port_name, 0);
      placeEndpointRig(epBRig, link.b_port_id ?? null, link.b_port_name || '', 0.006);
    };

    // 整根线缆高亮：线身 + 两端接头 + 光纤尾纤一起发光，并显示外侧描边外壳
    const applyCableGlow = (id: number, on: boolean) => {
      const mats = cableMats.get(id);
      if (mats) {
        for (const m of mats) {
          if (on) {
            m.emissive.copy(m.userData.glowColor as THREE.Color);
            m.emissiveIntensity = 1.85;
          } else {
            m.emissive.copy(m.userData.baseEmissive as THREE.Color);
            m.emissiveIntensity = (m.userData.baseEmissiveIntensity as number) ?? 0;
          }
        }
      }
      const halos = cableHalos.get(id);
      if (halos) for (const h of halos) h.visible = on;
    };

    // 悬停跳线：加亮该线并给出两端端口信息
    const setCableHover = (id: number | null, client?: { x: number; y: number }) => {
      if (id === hoveredCableId) {
        if (id != null && client) setHoveredCable((prev) => (prev ? { ...prev, x: client.x, y: client.y } : prev));
        return;
      }
      if (hoveredCableId != null) {
        if (hoveredCableId !== selectedLinkRef.current) applyCableGlow(hoveredCableId, false);
        const prevTag = cableTags.get(hoveredCableId);
        if (prevTag) prevTag.visible = false;
      }
      hoveredCableId = id;
      if (id != null) {
        applyCableGlow(id, true);
        const tag = cableTags.get(id);
        if (tag) tag.visible = true;
        const link = cableById.get(id);
        if (link && client) setHoveredCable({ link, x: client.x, y: client.y });
      } else {
        setHoveredCable(null);
      }
      updateLinkPortHighlights();
    };

    const setFadeOnMat = (m: THREE.Material, fadeOpacity: number | null) => {
      if (!m.userData.__origFade) {
        m.userData.__origFade = {
          transparent: m.transparent,
          opacity: m.opacity,
          depthWrite: m.depthWrite,
        };
      }
      const orig = m.userData.__origFade as { transparent: boolean; opacity: number; depthWrite: boolean };
      if (fadeOpacity != null) {
        m.transparent = true;
        m.opacity = orig.opacity * fadeOpacity;
        m.depthWrite = false;
      } else {
        m.transparent = orig.transparent;
        m.opacity = orig.opacity;
        m.depthWrite = orig.depthWrite;
      }
      m.needsUpdate = true;
    };

    const setObjectFade = (obj: THREE.Object3D, fadeOpacity: number | null) => {
      obj.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) setFadeOnMat(m, fadeOpacity);
      });
    };

    const applySelectedLink = (linkId: number | null) => {
      for (const [id, mats] of cableMats) {
        const isSel = linkId != null && id === linkId;
        const isFaded = linkId != null && id !== linkId;
        for (const m of mats) setFadeOnMat(m, isFaded ? 0.16 : null);
        applyCableGlow(id, isSel || id === hoveredCableId);
      }
      updateLinkPortHighlights();
      positionPanel();
    };

    const focusLink = (linkId: number) => {
      const link = allCablesRef.current.find((l) => l.id === linkId) ?? cablesRef.current.find((l) => l.id === linkId);
      if (!link) return;
      const entryA = devEntries.find((d) => d.device.id === link.a_device_id);
      if (!entryA) return;
      const entryB = link.b_device_id != null ? devEntries.find((d) => d.device.id === link.b_device_id) : undefined;
      const posA = new THREE.Vector3();
      entryA.obj.getWorldPosition(posA);
      let mid = posA.clone();
      let dist = 1.6;
      if (entryB) {
        const posB = new THREE.Vector3();
        entryB.obj.getWorldPosition(posB);
        mid = posA.clone().add(posB).multiplyScalar(0.5);
        const span = posA.distanceTo(posB);
        dist = Math.max(1.5, span * 1.35 + 1.0);
      }
      const dir = camera.position.clone().sub(controls.target);
      if (dir.lengthSq() < 1e-4) dir.set(0.6, 0.45, -1);
      dir.normalize();
      if (dir.y < 0.25) {
        dir.y = 0.28;
        dir.normalize();
      }
      controls.target.copy(mid);
      camera.position.copy(mid).addScaledVector(dir, dist);
      controls.update();
      positionPanel();
    };

    // 调试钩子（仅本机）：供自动化验证跳线拾取
    if (/^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) {
      (window as any).__rackopsCables = {
        count: () => pickTubes.length,
        portCount: () => portPicks.length,
        pickPortAt: (nx: number, ny: number) => {
          raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
          const hits = raycaster.intersectObjects(portPicks, false);
          return hits.length ? { id: hits[0].object.userData.portId, dist: +hits[0].distance.toFixed(3) } : null;
        },
        pickAt: (nx: number, ny: number) => {
          raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
          const hits = raycaster.intersectObjects(pickTubes, false);
          return hits.length ? { id: hits[0].object.userData.linkId, dist: +hits[0].distance.toFixed(2) } : null;
        },
        ray: (nx: number, ny: number) => {
          raycaster.setFromCamera(new THREE.Vector2(nx, ny), camera);
          const hits = raycaster.intersectObjects(scene.children, true);
          return hits.slice(0, 4).map((h) => ({
            type: h.object.type,
            geo: (h.object as THREE.Mesh).geometry?.type,
            linkId: h.object.userData?.linkId ?? null,
            dist: +h.distance.toFixed(2),
          }));
        },
        info: (idx: number) => {
          const t = pickTubes[idx];
          if (!t) return null;
          t.geometry.computeBoundingSphere();
          const bs = t.geometry.boundingSphere;
          return {
            visible: t.visible,
            parent: t.parent?.name || t.parent?.type,
            radius: bs ? +bs.radius.toFixed(3) : null,
            center: bs ? bs.center.toArray().map((v) => +v.toFixed(2)) : null,
            matOpacity: (t.material as THREE.MeshBasicMaterial).opacity,
            matVisible: (t.material as THREE.Material).visible,
            side: (t.material as THREE.MeshBasicMaterial).side,
          };
        },
        midOf: (idx: number) => {
          const t = pickTubes[idx];
          if (!t) return null;
          t.geometry.computeBoundingSphere();
          const c = (t.geometry.boundingSphere?.center ?? new THREE.Vector3()).clone();
          const p = c.project(camera);
          const rect = renderer.domElement.getBoundingClientRect();
          return { x: Math.round(rect.left + (p.x + 1) / 2 * rect.width), y: Math.round(rect.top + (1 - p.y) / 2 * rect.height), nx: p.x, ny: p.y };
        },
      };
    }
    renderApiRef.current = { positionPanel, applyFocus, setCables, setPorts, applySelectedLink, focusLink };
    setPorts(portsRef.current);
    setCables(cablesRef.current);
    applySelectedLink(selectedLinkRef.current);
    controls.addEventListener('change', positionPanel);

    let animId = 0;
    const clock = new THREE.Clock();
    let prevTime = 0;
    const keyRight = new THREE.Vector3();
    const keyUp = new THREE.Vector3();
    const keyDelta = new THREE.Vector3();
    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const dt = Math.min(0.05, Math.max(0.001, t - prevTime));
      prevTime = t;
      if (pressedKeys.size > 0) {
        let mx = 0;
        let my = 0;
        if (pressedKeys.has('a') || pressedKeys.has('arrowleft')) mx -= 1;
        if (pressedKeys.has('d') || pressedKeys.has('arrowright')) mx += 1;
        if (pressedKeys.has('w') || pressedKeys.has('arrowup')) my += 1;
        if (pressedKeys.has('s') || pressedKeys.has('arrowdown')) my -= 1;
        if (mx !== 0 || my !== 0) {
          const dist = Math.max(0.12, camera.position.distanceTo(controls.target));
          const speed = dist * 0.9 * dt;
          keyRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
          keyUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
          keyDelta.set(0, 0, 0).addScaledVector(keyRight, mx).addScaledVector(keyUp, my).normalize().multiplyScalar(speed);
          camera.position.add(keyDelta);
          controls.target.add(keyDelta);
        }
      }
      const hl = highlightRef.current;
      const hlDev = highlightDevRef.current;
      for (const en of entries) {
        if (en.rack.id === hl) {
          en.mat.emissive.setHex(hlHex);
          en.mat.emissiveIntensity = 0.36 + 0.2 * Math.sin(t * 4);
          ring.visible = true;
          ring.position.x = en.group.position.x;
          ring.position.z = en.group.position.z;
          ringMat.opacity = 0.4 + 0.3 * Math.sin(t * 4);
        } else if (en === hovered) {
          en.mat.emissive.setHex(hlHoverHex);
          en.mat.emissiveIntensity = 0.2;
        } else {
          en.mat.emissive.setHex(light ? 0x94a3b8 : 0x1d2432);
          en.mat.emissiveIntensity = light ? 0.04 : 0.1;
        }
      }
      const ep = selectedEndpointRef.current;
      // 搜索命中的设备块或选中线缆两端设备：白青色呼吸高亮；其余设备在聚焦线缆时虚化透明
      for (const d of devEntries) {
        const isEndpoint = ep != null && (d.device.id === ep[0] || d.device.id === ep[1]);
        const shouldFade = ep != null && !isEndpoint;
        if (Boolean(d.faded) !== shouldFade) {
          d.faded = shouldFade;
          setObjectFade(d.obj, shouldFade ? 0.14 : null);
        }
        const isHl = isEndpoint || (hlDev != null && d.device.id === hlDev);
        const isHover = hoveredDevIdRef.current === d.device.id;
        // 机箱保持中性色，高亮只作用于选中/悬停
        if (isHl) {
          if (ep != null && d.device.id === ep[0]) {
            d.mat.emissive.setHex(hlHex);
            d.mat.emissiveIntensity = 0.34 + 0.16 * Math.sin(t * 4.5);
          } else if (ep != null && d.device.id === ep[1]) {
            d.mat.emissive.setHex(hexToNumber(palette.statusColors.ok));
            d.mat.emissiveIntensity = 0.34 + 0.16 * Math.sin(t * 4.5);
          } else {
            d.mat.emissive.setHex(hlHoverHex);
            d.mat.emissiveIntensity = 0.6 + 0.4 * Math.sin(t * 6);
          }
        } else if (isHover) {
          d.mat.emissive.setHex(hlHoverHex);
          d.mat.emissiveIntensity = 0.36;
        } else {
          d.mat.emissive.setHex(0x000000);
          d.mat.emissiveIntensity = 0;
        }
        // 状态灯：严重告警呼吸闪烁，其余常亮（离线偏暗）
        const k = d.alert ? 0.45 + 0.55 * Math.abs(Math.sin(t * 3)) : d.offline ? 0.55 : 1;
        const c = d.led.color;
        c.setHex(d.ledBase);
        c.multiplyScalar(k);
      }

      const pulse = 0.5 + 0.5 * Math.sin(t * 5.5);
      for (const rig of [epARig, epBRig]) {
        if (!rig.grp.visible) continue;
        const s = 0.92 + 0.26 * pulse;
        rig.ringMesh.scale.set(s, s, 1);
        (rig.ringMesh.material as THREE.MeshBasicMaterial).opacity = 0.62 + 0.36 * pulse;
        (rig.boxMesh.material as THREE.MeshBasicMaterial).opacity = 0.28 + 0.3 * pulse;
      }

      positionPanel();
      if (!entries.some((en) => en.rack.id === hl)) ring.visible = false;
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w === 0 || h === 0) return;
      const prevAspect = camera.aspect;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      // 画布比例变化后按新比例重新贴合，避免窗口变宽后模型缩在画面中间
      if (Math.abs(camera.aspect - prevAspect) > 0.02) {
        const dist = fitDistance(camera.aspect);
        const dir = camera.position.clone().sub(controls.target);
        if (dir.length() > 0) {
          dir.setLength(dist);
          camera.position.copy(controls.target).add(dir);
          controls.update();
        }
      }
    });
    ro.observe(container);

    return () => {
      viewRef.current = {
        pos: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      };
      cancelAnimationFrame(animId);
      ro.disconnect();
      delete (window as any).__rackops3d;
      controls.removeEventListener('change', positionPanel);
      renderApiRef.current = null;
      for (const child of [...cableGroup.children]) {
        const mesh = child as THREE.Mesh;
        mesh.geometry?.dispose?.();
        (mesh.material as THREE.Material | undefined)?.dispose?.();
      }
      scene.remove(cableGroup);
      disposeHardwareCache();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onRightUp);
      renderer.domElement.removeEventListener('click', onClick);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      renderer.domElement.removeEventListener('wheel', onWheelForward);
      disposables.forEach((d) => d.dispose());
      controls.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      container.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey, light]);

  // 面板内容变化后立刻摆到设备块旁边，避免等到下一帧才可见
  useEffect(() => {
    renderApiRef.current?.positionPanel();
  }, [panelDevices, theme]);

  if (webglFailed) {
    return (
      <div className="w-full h-[650px] flex items-center justify-center bg-slate-950 rounded-xl border border-slate-800 text-sm text-slate-400">
        当前环境不支持 WebGL，请切换到 2D 平面视图查看机房布局
      </div>
    );
  }

  return (
    <div className="relative w-full h-[650px] bg-slate-950 rounded-xl overflow-hidden border border-slate-800 view-in">
      <div ref={containerRef} className="w-full h-full" />
      <svg ref={leaderSvgRef} className="absolute inset-0 w-full h-full pointer-events-none z-20" />

      <div className="absolute bottom-4 right-4 pointer-events-none z-10">
        <div className="text-[11px] leading-relaxed text-slate-300 bg-slate-900/85 backdrop-blur px-3 py-1.5 rounded-lg border border-slate-800 shadow-lg text-right">
          <div>左键设备/端口详情 / 左键线缆聚焦 / 右键设备接线</div>
          <div>右键拖动 / WASD / 方向键移动视角 / 滚轮缩放</div>
        </div>
      </div>

      {rows.length > 1 && !webglFailed && (
        <div className={`absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-lg border px-2 py-1 backdrop-blur ${
          light ? 'bg-white/90 border-slate-300' : 'bg-slate-900/85 border-slate-700'
        }`}>
          <span className={`text-[11px] ${light ? 'text-slate-500' : 'text-slate-400'}`}>只看</span>
          <select
            value={focusRowId == null ? 'all' : String(focusRowId)}
            onChange={(e) => setFocusRowId(e.target.value === 'all' ? null : Number(e.target.value))}
            className={`text-[11px] rounded px-1.5 py-0.5 outline-none border ${
              light
                ? 'bg-white border-slate-300 text-slate-700'
                : 'bg-slate-800 border-slate-600 text-slate-200'
            }`}
          >
            <option value="all">全部排</option>
            {rows.map((r) => (
              <option key={r.id} value={String(r.id)}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="absolute top-4 right-4 pointer-events-none flex flex-col gap-1 px-3 py-1.5 rounded-lg bg-slate-900/85 border border-slate-800 text-[10px] text-slate-300">
        <div className="flex items-center gap-2.5">
          <span className="text-slate-400">类型条</span>
          {([
            ['服务器', typeColor('server', light)],
            ['交换机', typeColor('switch', light)],
            ['存储', typeColor('storage', light)],
            ['其他', typeColor('other', light)],
          ] as const).map(([label, c]) => (
            <span key={label} className="flex items-center gap-1">
              <span className="w-2.5 h-1.5 rounded-sm" style={{ background: hexColor(c) }} />
              {label}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-slate-400">状态灯</span>
          {([
            ['严重告警', statusKindColor('critical', light)],
            ['告警', statusKindColor('warning', light)],
            ['离线', statusKindColor('offline', light)],
            ['正常', statusKindColor('ok', light)],
          ] as const).map(([label, c]) => (
            <span key={label} className="flex items-center gap-1">
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: hexColor(c) }}
              />
              {label}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-slate-400">跳线</span>
          {(() => {
            const lc = getPaletteTokens(light ? 'light' : 'dark').linkColors;
            return (
              [
                ['网线', lc.copper],
                ['光纤/MPO', lc.fiber],
                ['DAC', lc.dac],
                ['预留', lc.reserved],
                ['故障', lc.fault],
              ] as const
            ).map(([label, c]) => (
              <span key={label} className="flex items-center gap-1">
                <span className="w-3 h-[2px] rounded" style={{ background: c }} />
                {label}
              </span>
            ));
          })()}
        </div>
      </div>

      {hoveredPort && (
        <div
          className="absolute z-30 pointer-events-none rounded-md border border-emerald-500/50 bg-slate-900/95 px-2.5 py-1.5 shadow-xl"
          style={{ left: hoveredPort.x + 14, top: hoveredPort.y + 14 }}
        >
          <div className="text-[11px] font-mono text-emerald-300 leading-snug">
            {hoveredPort.port.device_name}:{hoveredPort.port.name}
          </div>
          <div className="flex items-center gap-2 text-[10px] text-slate-400 mt-0.5">
            <span>
              {({ rj45: 'RJ45', sfp: 'SFP', sfp_plus: 'SFP+', sfp28: 'SFP28', qsfp: 'QSFP', qsfp28: 'QSFP28', lc: 'LC' } as Record<string, string>)[hoveredPort.port.kind] || hoveredPort.port.kind.toUpperCase()}
            </span>
            {hoveredPort.port.speed_mbps ? (
              <span>{hoveredPort.port.speed_mbps >= 1000 ? `${hoveredPort.port.speed_mbps / 1000}G` : `${hoveredPort.port.speed_mbps}M`}</span>
            ) : null}
            <span>{hoveredPort.port.media === 'fiber' ? '光口' : '电口'}</span>
            <span>
              {(() => {
                const lk = (cables || []).find(
                  (l) => l.a_port_id === hoveredPort.port.id || l.b_port_id === hoveredPort.port.id
                );
                if (lk) {
                  if (lk.status === 'reserved') return '预留';
                  if (lk.b_port_id == null) return `已连线（${lk.b_external || '外部端点'}）`;
                  return '已连线';
                }
                return hoveredPort.port.link_status === 'up' ? '已连线' : '空闲';
              })()}
            </span>
          </div>
        </div>
      )}

      {hoveredCable && (
        <div
          className="absolute z-30 pointer-events-none rounded-md border border-sky-500/50 bg-slate-900/95 px-2.5 py-1.5 shadow-xl"
          style={{ left: hoveredCable.x + 14, top: hoveredCable.y + 14 }}
        >
          <div className="text-[11px] font-mono text-sky-300 leading-snug">
            {hoveredCable.link.a_device_name}:{hoveredCable.link.a_port_name}
            <span className="text-slate-500"> ↔ </span>
            {hoveredCable.link.b_port_id != null
              ? `${hoveredCable.link.b_device_name}:${hoveredCable.link.b_port_name}`
              : `外部端点: ${hoveredCable.link.b_external || '未命名'}`}
          </div>
          <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-400 mt-0.5">
            <span>{hoveredCable.link.cable_kind.toUpperCase()}</span>
            {hoveredCable.link.cable_label && <span>{hoveredCable.link.cable_label}</span>}
            {hoveredCable.link.length_m ? <span>{hoveredCable.link.length_m}m</span> : null}
            {hoveredCable.link.a_rack_code && hoveredCable.link.b_rack_code && (
              <span>{hoveredCable.link.a_rack_code}柜 → {hoveredCable.link.b_rack_code}柜</span>
            )}
            {hoveredCable.link.status === 'reserved' && <span>预留</span>}
          </div>
        </div>
      )}

      {panelDevices.map((pd) => (
        <div
          key={pd.device.id}
          ref={(el) => {
            panelRefs.current[pd.device.id] = el;
          }}
          data-device-id={pd.device.id}
          data-panel-kind={pd.kind}
          className="absolute z-30 pointer-events-none w-64 p-2.5 rounded-lg bg-slate-900 border border-sky-500/60 shadow-xl"
          style={{ left: 0, top: 0, opacity: 0, transition: 'opacity 100ms linear' }}
        >
          {pd.kind === 'highlight' && (
            <div className="flex items-center gap-1 text-[9px] text-sky-300 mb-1 font-mono">
              <Search className="w-3 h-3" />
              已定位
            </div>
          )}
          <div className="flex items-start justify-between gap-2">
            <span className="text-[12px] font-bold text-slate-100 truncate">{pd.device.name}</span>
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 mt-1"
              style={{
                background:
                  pd.device.telemetry?.online_status === 'online'
                    ? 'var(--rk-ok)'
                    : pd.device.telemetry?.online_status === 'offline'
                    ? 'var(--rk-offline)'
                    : 'var(--rk-unknown)',
              }}
            />
          </div>
          <div className="flex items-center gap-2 text-[10px] text-sky-300 font-mono mt-1">
            <span>
              {pd.rackCode} / U{pd.device.start_u}
              {pd.device.u_height > 1
                ? `~U${pd.device.start_u + pd.device.u_height - 1}`
                : ''}
            </span>
            <span className="text-slate-400 font-sans">
              {pd.device.type === 'server'
                ? '服务器'
                : pd.device.type === 'switch'
                ? '交换机'
                : pd.device.type === 'storage'
                ? '存储'
                : '其他'}
            </span>
          </div>
          <div className="text-[10px] text-slate-400 mt-1 truncate">
            {[pd.device.vendor, pd.device.model].filter(Boolean).join(' ') || '厂商/型号未录入'}
          </div>
          {(pd.device.mgmt_ip || pd.device.sp_b_ip || pd.device.bmc_ip) && (
            <div className="flex items-center gap-2 flex-wrap text-[10px] text-slate-400 font-mono mt-0.5">
              {pd.device.type === 'storage' ? (
                <>
                  {pd.device.mgmt_ip && <span>SP-1 {pd.device.mgmt_ip}</span>}
                  {pd.device.sp_b_ip && <span>SP-2 {pd.device.sp_b_ip}</span>}
                </>
              ) : (
                <>
                  {pd.device.mgmt_ip && <span>管理 {pd.device.mgmt_ip}</span>}
                  {pd.device.bmc_ip && <span>BMC {pd.device.bmc_ip}</span>}
                </>
              )}
            </div>
          )}
          {(pd.device.owner || (pd.device.tags && pd.device.tags.length > 0)) && (
            <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
              {pd.device.owner && (
                <span className="text-[9px] text-slate-300 border border-slate-700 rounded px-1.5 py-[1px]">
                  使用人 {pd.device.owner}
                </span>
              )}
              {pd.device.tags?.map((t) => (
                <span
                  key={t.id}
                  className="text-[9px] rounded px-1.5 py-[1px] font-medium"
                  style={{ background: `${t.color}22`, color: t.color, border: `1px solid ${t.color}66` }}
                >
                  {t.name}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 mt-1.5 text-[9px] text-slate-500">
            <span>
              {pd.device.telemetry?.online_status === 'online'
                ? '在线'
                : pd.device.telemetry?.online_status === 'offline'
                ? '离线'
                : '状态未知'}
            </span>
            {pd.device.telemetry?.max_temp_c != null && (
              <span className="text-amber-400 font-mono">
                {Math.round(pd.device.telemetry.max_temp_c)}°C
              </span>
            )}
            {pd.device.telemetry?.disk_count ? (
              <span className="font-mono">{pd.device.telemetry.disk_count} 盘</span>
            ) : null}
            {pd.device.type === 'switch' && (() => {
              const swPorts = (ports || []).filter((pt) => pt.device_id === pd.device.id);
              if (!swPorts.length) return null;
              const linkedIds = new Set<number>();
              for (const lk of cables || []) {
                linkedIds.add(lk.a_port_id);
                if (lk.b_port_id != null) linkedIds.add(lk.b_port_id);
              }
              const used = swPorts.filter((pt) => pt.link_status === 'up' || linkedIds.has(pt.id)).length;
              return (
                <span className="font-mono text-sky-300">
                  端口 {used}/{swPorts.length}
                </span>
              );
            })()}
          </div>
          {pd.portInfo && (
            <div className="mt-2 pt-2 border-t border-slate-800 space-y-1 text-[10px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sky-300 font-mono font-semibold truncate">
                  端口 {pd.portInfo.portName}
                </span>
                <span className="text-slate-300 font-mono shrink-0">
                  {PORT_KIND_TEXT[pd.portInfo.portKind] || pd.portInfo.portKind}
                  {formatSpeed(pd.portInfo.speedMbps) ? ` ${formatSpeed(pd.portInfo.speedMbps)}` : ''}
                </span>
              </div>
              <div className="text-slate-300 flex items-center gap-1.5 flex-wrap">
                <span className="px-1.5 py-[1px] rounded bg-slate-800 text-slate-200 font-mono text-[9px]">
                  {pd.portInfo.cableKind.toUpperCase()}
                </span>
                {pd.portInfo.cableLabel && (
                  <span className="text-amber-300 font-mono">标签 {pd.portInfo.cableLabel}</span>
                )}
                {pd.portInfo.lengthM ? (
                  <span className="text-slate-400 font-mono">{pd.portInfo.lengthM}m</span>
                ) : null}
              </div>
              {pd.portInfo.note && (
                <div className="text-slate-400 truncate" title={pd.portInfo.note}>
                  备注：{pd.portInfo.note}
                </div>
              )}
            </div>
          )}
        </div>
      ))}

      {hoveredRack && panelDevices.length === 0 && (
        <div className="absolute bottom-4 left-4 pointer-events-none p-3.5 rounded-lg bg-slate-900/95 border border-sky-500/50 backdrop-blur shadow-2xl">
          <div className="flex items-center gap-3">
            <span className="font-mono text-sm font-bold text-sky-400">{hoveredRack.code}</span>
            <span className="font-bold text-slate-100 text-sm">{hoveredRack.name}</span>
          </div>
          <div className="flex items-center gap-4 mt-2 text-xs text-slate-300 font-mono">
            <span>容量 {hoveredRack.total_u || 42}U</span>
            <span>已用 {hoveredRack.used_u || 0}U</span>
            {hoveredRack.max_temp != null && <span className="text-amber-400">最高 {Math.round(hoveredRack.max_temp)}°C</span>}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Chip
              size="sm"
              variant="flat"
              color={hoveredRack.health_state === 'critical' ? 'danger' : hoveredRack.health_state === 'warning' ? 'warning' : 'success'}
              className="text-[10px] h-5"
            >
              {hoveredRack.health_state === 'critical' ? '严重告警' : hoveredRack.health_state === 'warning' ? '存在告警' : '运行正常'}
            </Chip>
            <span className="text-[11px] text-sky-300">点击进入机柜视角</span>
          </div>
        </div>
      )}
    </div>
  );
}
