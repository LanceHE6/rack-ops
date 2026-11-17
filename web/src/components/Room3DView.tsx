import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomRow, Rack, Device, CablingLinkRow, PortGeom } from '../types';
import { Chip } from '@heroui/react';
import { Search } from 'lucide-react';
import { useTheme } from '../useTheme';
import { buildRackShell, buildDeviceModel, buildDeviceRails, disposeHardwareCache } from '../three/hardware';
import { typeColor, statusLedColor, statusKindColor, hexColor } from '../three/colors';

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
  onSelectRack: (rack: Rack) => void;
  onSelectDevice: (rack: Rack, device: Device) => void;
}

interface PanelDevice {
  device: Device;
  rackCode: string;
  kind: 'hover' | 'highlight';
}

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
  ctx.fillStyle = 'rgba(7, 12, 24, 0.88)';
  ctx.beginPath();
  ctx.roundRect(4, 4, 248, 92, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#7dd3fc';
  ctx.font = 'bold 38px Menlo, monospace';
  ctx.fillText(code, 18, 46);
  ctx.fillStyle = '#cbd5e1';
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
  onSelectRack,
  onSelectDevice,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  const light = theme === 'light';
  const [hoveredRack, setHoveredRack] = useState<Rack | null>(null);
  const [hoveredDevice, setHoveredDevice] = useState<PanelDevice | null>(null);
  const [hoveredCable, setHoveredCable] = useState<{ link: CablingLinkRow; x: number; y: number } | null>(null);
  const [hoveredPort, setHoveredPort] = useState<{ port: PortGeom; x: number; y: number } | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  // 搜索命中的设备：即使没有悬停，也显示一份信息面板（跟随设备块位置）
  const highlightDevice: PanelDevice | null = (() => {
    if (highlightDeviceId == null) return null;
    for (const row of rows) {
      for (const rk of row.racks || []) {
        const dev = (devicesByRack[rk.id] || []).find((d) => d.id === highlightDeviceId);
        if (dev) return { device: dev, rackCode: rk.code, kind: 'highlight' };
      }
    }
    return null;
  })();
  // 悬停网口或跳线时不弹设备信息面板，避免遮挡端口
  const panelDevice: PanelDevice | null = hoveredPort || hoveredCable ? null : hoveredDevice || highlightDevice;

  // 有网口建模的设备：这些设备背面不再画装饰模块
  const portDeviceIds = useMemo(() => {
    const set = new Set<number>();
    for (const pt of ports || []) set.add(pt.device_id);
    return set;
  }, [ports]);

  // 场景重建需要稳定依据：用设备 U 位/类型/在线态的签名，避免父组件普通重渲染就重建 WebGL 场景
  const dataKey = useMemo(() => {
    const parts: string[] = [];
    for (const row of rows) {
      for (const rk of row.racks || []) {
        parts.push(`r${rk.id}:${rk.total_u}:${rk.rel_x}:${rk.rel_y}`);
        for (const d of devicesByRack[rk.id] || []) {
          parts.push(`d${d.id}:${d.start_u}:${d.u_height}:${d.type}:${d.telemetry?.online_status || '-'}:${d.telemetry?.health_status || '-'}`);
        }
      }
    }
    return parts.join('|') + `#ports:${[...portDeviceIds].sort((a, b) => a - b).join(',')}`;
  }, [rows, devicesByRack, portDeviceIds]);

  const viewRef = useRef<{ pos: [number, number, number]; target: [number, number, number] } | null>(null);
  const [focusRowId, setFocusRowId] = useState<number | null>(null);
  const renderApiRef = useRef<{
    positionPanel: () => void;
    applyFocus: (rowId: number | null) => void;
    setCables: (list: CablingLinkRow[]) => void;
    setPorts: (list: PortGeom[]) => void;
  } | null>(null);
  const cablesRef = useRef<CablingLinkRow[]>([]);
  const portsRef = useRef<PortGeom[]>([]);
  const focusRef = useRef<number | null>(null);
  focusRef.current = focusRowId;
  const highlightRef = useRef<number | null | undefined>(null);
  highlightRef.current = highlightRackId;
  const highlightDevRef = useRef<number | null | undefined>(null);
  highlightDevRef.current = highlightDeviceId;
  const hoveredDevIdRef = useRef<number | null>(null);

  // 切换「只看某排」时无需重建场景，只调整可见性并贴合相机
  useEffect(() => {
    renderApiRef.current?.applyFocus(focusRowId);
  }, [focusRowId]);

  // 端口建模：按网卡在设备背板生成端口网格
  useEffect(() => {
    portsRef.current = ports || [];
    renderApiRef.current?.setPorts(portsRef.current);
    // 端口坐标是跳线的锚点，端口重建后要重画一次线
    renderApiRef.current?.setCables(cablesRef.current);
  }, [ports]);

  // 跳线可见性：默认只画与关注对象（高亮设备/机柜）相关的链路，另有“全部显示”开关
  useEffect(() => {
    const focusDev = highlightDeviceId;
    const focusRack = highlightRackId;
    let list = (cables || []).filter((l) => l.b_port_id != null);
    if (!showAllCables) {
      list = list.filter((l) =>
        focusDev != null
          ? l.a_device_id === focusDev || l.b_device_id === focusDev
          : focusRack != null
          ? l.a_rack_id === focusRack || l.b_rack_id === focusRack
          : false
      );
    }
    const MAX_CABLES = 300;
    if (list.length > MAX_CABLES) list = list.slice(0, MAX_CABLES);
    cablesRef.current = list;
    renderApiRef.current?.setCables(list);
  }, [cables, showAllCables, highlightDeviceId, highlightRackId]);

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

    const scene = new THREE.Scene();
    const bgColor = light ? 0xeef3fa : 0x070b16;
    scene.background = new THREE.Color(bgColor);
    scene.fog = new THREE.Fog(bgColor, light ? 60 : 40, light ? 150 : 110);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 300);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;
    controls.minDistance = 0.25;   // 允许贴近到 1U 设备看清面板细节
    controls.maxDistance = 90;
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
    const rim = new THREE.DirectionalLight(0x38bdf8, 0.95);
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
      light ? 0x94a9c4 : 0x1d4ed8,
      light ? 0xc3d0e2 : 0x17233c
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
    }
    const entries: RackEntry[] = [];
    const devEntries: DevEntry[] = [];
    // 设备模型组 + 局部几何：端口要挂到设备组上，跟随悬停缩放，且不会被放大的机箱包住
    const devGroups = new Map<number, { obj: THREE.Group; h: number; d: number; u: number; type: string }>();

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
          const model = buildDeviceModel({
            type: dev.type,
            rearBare: portDeviceIds.has(dev.id),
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
          devGroups.set(dev.id, { obj: model.group, h: dh, d: devD, u: dev.u_height || 1, type: dev.type });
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
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.6, side: THREE.DoubleSide });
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

    const pick = (e: MouseEvent): RackEntry | null => {
      castFrom(e);
      const hits = raycaster.intersectObjects(entries.map((en) => en.body));
      if (hits.length > 0) return entries.find((en) => en.body === hits[0].object) || null;
      return null;
    };

    // 只拾取机柜正面的设备块（用于悬停信息与搜索高亮提示）
    const pickDevice = (e: MouseEvent): DevEntry | null => {
      castFrom(e);
      const hits = raycaster.intersectObjects(devEntries.map((d) => d.mesh));
      if (hits.length > 0) return devEntries.find((d) => d.mesh === hits[0].object) || null;
      return null;
    };

    // 带距离的设备/跳线拾取：跳线常常横在设备前面，取更近的那个
    const pickDeviceDist = (e: MouseEvent): { entry: DevEntry; dist: number } | null => {
      castFrom(e);
      const hits = raycaster.intersectObjects(devEntries.map((d) => d.mesh));
      if (!hits.length) return null;
      const entry = devEntries.find((d) => d.mesh === hits[0].object);
      return entry ? { entry, dist: hits[0].distance } : null;
    };

    const pickPortDist = (e: MouseEvent): { id: number; dist: number } | null => {
      if (!portPicks.length) return null;
      castFrom(e);
      const hits = raycaster.intersectObjects(portPicks, false);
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

      // 端口最优先：端口是实体的建模口，命中就给端口信息
      if (portHit && (!cableHit || portHit.dist <= cableHit.dist) && (!devHit || portHit.dist <= devHit.dist)) {
        const info = portInfo.get(portHit.id);
        if (info) {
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
    const onDown = (e: MouseEvent) => { downPos = { x: e.clientX, y: e.clientY }; };
    const onClick = (e: MouseEvent) => {
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
      // 命中设备 -> 直接打开该设备详情；否则打开机柜
      const devHit = pickDevice(e);
      if (devHit) {
        onSelectDevice(devHit.rack, devHit.device);
        return;
      }
      const hit = pick(e);
      if (hit) onSelectRack(hit.rack);
    };
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('click', onClick);
    const onLeave = () => {
      hovered = null;
      hoveredDevId = null;
      hoveredDevIdRef.current = null;
      setHoveredRack(null);
      setHoveredDevice(null);
      setCableHover(null);
      setHoveredPort(null);
    };
    renderer.domElement.addEventListener('pointerleave', onLeave);

    // 面板锚定：把设备块中心投影成屏幕坐标，随旋转/缩放实时移动
    const positionPanel = () => {
      const panelEl = panelRef.current;
      if (!panelEl) return;
      const anchorId = hoveredDevIdRef.current ?? highlightDevRef.current ?? null;
      if (anchorId == null) {
        panelEl.style.opacity = '0';
        return;
      }
      const entry = devEntries.find((d) => d.device.id === anchorId);
      if (!entry) {
        panelEl.style.opacity = '0';
        return;
      }
      const world = new THREE.Vector3();
      entry.obj.getWorldPosition(world);
      world.y += 0.02;
      const ndc = world.project(camera);
      const w = container.clientWidth;
      const h = container.clientHeight;
      let px = (ndc.x + 1) / 2 * w + 18;
      let py = (1 - ndc.y) / 2 * h - 26;
      px = Math.max(8, Math.min(px, Math.max(8, w - 268)));
      py = Math.max(8, Math.min(py, Math.max(8, h - 190)));
      panelEl.style.left = `${Math.round(px)}px`;
      panelEl.style.top = `${Math.round(py)}px`;
      panelEl.style.opacity = '1';
    };
    // ---------- 网口建模 + 跳线：按网卡在设备背板生成端口，端口之间直接连线 ----------
    const portGroup = new THREE.Group();
    portGroup.name = 'ports';
    scene.add(portGroup);
    const cableGroup = new THREE.Group();
    cableGroup.name = 'cables';
    scene.add(cableGroup);

    const portMeshes = new Map<number, THREE.Mesh>();      // portId -> 拾取用网格
    const portPicks: THREE.Mesh[] = [];
    const portAnchor = new Map<number, { p: THREE.Vector3; n: THREE.Vector3 }>();
    const portInfo = new Map<number, PortGeom>();
    const cableMats = new Map<number, THREE.MeshStandardMaterial>();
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

    // 端口外形尺寸（米）：电口 RJ45、光口 SFP 笼子、QSFP 更宽、LC 口更小
    // 真实网口只有 1~2cm 宽，这个尺度下几乎看不见，统一放大 1.2 倍（再大就与设备模块比例失调）
    const PORT_SCALE = 1.2;
    const portSize = (kind: string) => {
      // 按真实接口尺寸（毫米）：RJ45 约 13×9，SFP 笼子约 14×7.5，QSFP 约 19×9，LC 约 10×7
      const k = (() => {
        switch (kind) {
          case 'rj45':
            return { w: 0.0118, h: 0.0088, d: 0.0088, metal: false };
          case 'qsfp':
          case 'qsfp28':
            return { w: 0.0178, h: 0.0086, d: 0.0135, metal: true };
          case 'lc':
            return { w: 0.0102, h: 0.0072, d: 0.0095, metal: true };
          case 'sfp':
          case 'sfp_plus':
          case 'sfp28':
            return { w: 0.0138, h: 0.0074, d: 0.0118, metal: true };
          default:
            return { w: 0.0125, h: 0.0078, d: 0.0088, metal: false };
        }
      })();
      return { w: k.w * PORT_SCALE, h: k.h * PORT_SCALE, d: k.d * PORT_SCALE, metal: k.metal };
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
    const ledOffMat = new THREE.MeshBasicMaterial({ color: light ? 0x8a97a6 : 0x1e293b });
    disposables.push(ledOnMat, ledOffMat);
    disposables.push(portCageMat, portPlasticMat, portCavityMat, ...cardPlateMats);

    // 设备背板上按网卡建模端口：每张网卡占一条横向带，带内端口依次排开
    const portParents = new Set<THREE.Object3D>();
    // 端口零件几何缓存（同类端口共用几何，减少内存与 GC）
    const portGeoCache = new Map<string, THREE.BufferGeometry>();
    // 带开口的边框几何：外形 + 内孔做 ExtrudeGeometry，正面就是真实的插口开口（不靠穿插伪造）
    const frameGeometry = (w: number, h: number, d: number, wall: number, radius: number, notchH = 0) => {
      const shape = new THREE.Shape();
      const rw = Math.min(radius, w * 0.25);
      shape.moveTo(-w / 2 + rw, -h / 2);
      shape.lineTo(w / 2 - rw, -h / 2);
      shape.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + rw);
      shape.lineTo(w / 2, h / 2 - rw);
      shape.quadraticCurveTo(w / 2, h / 2, w / 2 - rw, h / 2);
      shape.lineTo(-w / 2 + rw, h / 2);
      shape.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - rw);
      shape.lineTo(-w / 2, -h / 2 + rw);
      shape.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + rw, -h / 2);

      const iw = w - wall * 2;
      const ih = h - wall * 2;
      const ir = Math.min(radius * 0.6, iw * 0.22);
      const hole = new THREE.Path();
      hole.moveTo(-iw / 2 + ir, -ih / 2);
      hole.lineTo(iw / 2 - ir, -ih / 2);
      hole.quadraticCurveTo(iw / 2, -ih / 2, iw / 2, -ih / 2 + ir);
      hole.lineTo(iw / 2, ih / 2 - ir);
      hole.quadraticCurveTo(iw / 2, ih / 2, iw / 2 - ir, ih / 2);
      hole.lineTo(-iw / 2 + ir, ih / 2);
      hole.quadraticCurveTo(-iw / 2, ih / 2, -iw / 2, ih / 2 - ir);
      hole.lineTo(-iw / 2, -ih / 2 + ir);
      hole.quadraticCurveTo(-iw / 2, -ih / 2, -iw / 2 + ir, -ih / 2);
      shape.holes.push(hole);

      // 真实 RJ45 口上方有一个卡扣槽，这里用第二个孔挖出来（透出腔体，看起来是凹槽）
      if (notchH > 0) {
        const nw = iw * 0.34;
        const slot = new THREE.Path();
        slot.moveTo(-nw / 2, ih / 2 - notchH);
        slot.lineTo(nw / 2, ih / 2 - notchH);
        slot.lineTo(nw / 2, ih / 2);
        slot.lineTo(-nw / 2, ih / 2);
        slot.closePath();
        shape.holes.push(slot);
      }

      const g = new THREE.ExtrudeGeometry(shape, {
        depth: d,
        bevelEnabled: true,
        bevelSize: wall * 0.25,
        bevelThickness: wall * 0.25,
        bevelSegments: 1,
        curveSegments: 3,
      });
      g.translate(0, 0, -d);
      return g;
    };
    const geoOf = (key: string, make: () => THREE.BufferGeometry) => {
      const hit = portGeoCache.get(key);
      if (hit) return hit;
      const g = make();
      portGeoCache.set(key, g);
      disposables.push(g);
      return g;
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
        const rowLimit = (ga.u || 1) >= 2 ? 2 : 1;

        // 分组键：网卡 + 端口类型（同一张卡的 GE 块与光口块分成两段，和真实交换机一致）
        const groups = new Map<string, PortGeom[]>();
        for (const pt of ports) {
          const k = `${cardOf(pt.name)}#${pt.kind}#${pt.speed_mbps}`;
          const arr = groups.get(k);
          if (arr) arr.push(pt);
          else groups.set(k, [pt]);
        }
        const groupList = [...groups.entries()]
          .map(([k, g]) => {
            g.sort((a, b) => a.seq - b.seq || a.id - b.id);
            return { key: k, ports: g, size: portSize(g[0].kind) };
          })
          .sort((a, b) => a.key.localeCompare(b.key));

        // 网卡一律横向排开（单 lane），端口在竖向最多两行（4U 及以上放宽到四行）
        const maxPortRows = (ga.u || 1) >= 4 ? 4 : 2;
        const laneH = devH;
        const padW = 0.008;
        const usableW = panelW - padW * 2;

        // 真实网卡/交换机端口是紧挨着排的：间距按端口宽度 1.12 倍起算，不再摊满整个面板
        const PITCH_K = 1.12;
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
        // 超宽就让最宽的组折行（竖向行数受设备高度限制）
        while (totalWidth() > usableW) {
          const cand = metrics.reduce((a, b) => (b.rows < b.rowsFit && widthOf(b) > widthOf(a) ? b : a), metrics[0]);
          if (!cand || cand.rows >= cand.rowsFit) break;
          cand.rows += 1;
          cand.cols = Math.ceil(cand.ports.length / cand.rows);
        }
        // 折到极限仍放不下：整体等比缩一缩
        const tightFit = Math.min(1, usableW / totalWidth());
        const totalCols = metrics.reduce((sum, m) => sum + m.cols, 0);

        const lanes = [{ items: metrics, cols: totalCols }];

        // 每 lane 内按列均分宽度，端口居中放在自己的格子里（和真实面板一致）
        lanes.forEach((lane, li) => {
          if (!lane.items.length) return;
          const laneCenterY = devH / 2 - laneH * (li + 0.5);
          const laneWidth = lane.items.reduce((sum, m) => sum + widthOf(m) * tightFit, 0) + groupGap * (lane.items.length - 1);
          // 服务器网卡按真机从面板中部向右排（PCIe 槽位），交换机/存储居中铺开
          const rightEdge = panelW / 2 - padW;
          // 机柜可能被旋转 180°，局部 +x 与"面向背面时看到的右边"不一定一致，这里按四元数换算
          const localToRight = new THREE.Vector3(1, 0, 0).applyQuaternion(rackEntry.group.quaternion).x >= 0 ? 1 : -1;
          const isServer = ga.type === 'server';
          let cursor = isServer ? 0 : -laneWidth / 2;
          if (isServer && cursor + laneWidth > rightEdge) cursor = rightEdge - laneWidth;
          const mirror = isServer ? localToRight : 1;

          lane.items.forEach((m, gi) => {
            const size = m.size;
            const fit = tightFit;
            const w = size.w * fit;
            const h = size.h * fit;
            const d = size.d * fit;
            const vStep = Math.min(m.vStep * fit, laneH / Math.max(m.rows, 1));
            const pitch = w * PITCH_K;
            const groupW = pitch * m.cols;

            const plate = new THREE.Mesh(
              new THREE.BoxGeometry(groupW + size.w * 0.18, m.rows * vStep + size.h * 0.45, 0.0035),
              cardPlateMats[(li * 2 + gi) % cardPlateMats.length]
            );
            plate.position.set(mirror * (cursor + groupW / 2), laneCenterY, zRear - 0.0018);
            plate.userData.isPort = true;
            parent.add(plate);

            m.ports.forEach((pt, i) => {
              const subRow = Math.floor(i / m.cols);
              const col = i % m.cols;
              const x = mirror * (cursor + pitch * (col + 0.5));
              const y = laneCenterY + ((m.rows - 1) / 2 - subRow) * vStep;
              const cageZ = zRear - d / 2 - 0.003;

              const isRj45 = pt.kind === 'rj45' || pt.kind === 'unknown';
              const isLc = pt.kind === 'lc';
              // 真实开口尺寸：RJ45 口 11.5×7.0（外壳 13×9.6），SFP 笼 13.6×8.4（壁厚仅 0.4mm）
              const wallMm = isRj45 ? 0.00085 : isLc ? 0.0007 : 0.00045;
              const wall = wallMm;
              const frameGeo = geoOf(`${pt.kind}:frame:${w.toFixed(4)}`, () =>
                frameGeometry(
                  size.w,
                  size.h,
                  size.d,
                  wall,
                  Math.min(size.h, size.w) * 0.18,
                  0
                )
              );
              // ExtrudeGeometry 的材质分组：0=前后面，1=挤出侧面 → 口壁用金属，像真实带屏蔽的接口
              const frame = new THREE.Mesh(
                frameGeo,
                isRj45 ? [portPlasticMat, portCageMat] : [portCageMat, portCageDarkMat]
              );
              frame.scale.set(fit, fit, fit);
              frame.position.set(x, y, cageZ + d / 2);
              frame.userData.isPort = true;
              parent.add(frame);

              // 口后暗腔（比内孔略小，留出金属口壁的厚度感）
              const cavity = new THREE.Mesh(
                geoOf(`${pt.kind}:cav:${w.toFixed(4)}`, () =>
                  new THREE.BoxGeometry(size.w - wall * 1.9, size.h - wall * 1.9, size.d * 0.92)
                ),
                portCavityMat
              );
              cavity.scale.set(fit, fit, fit);
              cavity.position.set(x, y, cageZ + d / 2 - d * 0.5);
              cavity.userData.isPort = true;
              parent.add(cavity);

              // RJ45：口内 8 针镀金触点（合并成一个几何体，1 个 mesh）
              if (isRj45) {
                const pinGeo = geoOf('rj45:pins', () => {
                  const innerW = size.w - wall * 2;
                  const parts: THREE.BufferGeometry[] = [];
                  for (let i = 0; i < 8; i += 1) {
                    const g = new THREE.BoxGeometry(innerW * 0.075, size.h * 0.09, size.d * 0.5);
                    g.translate(innerW * (-0.4 + i * 0.1143), -size.h * 0.2, 0);
                    parts.push(g);
                  }
                  return mergeGeometries(parts, false) ?? parts[0];
                });
                const pins = new THREE.Mesh(pinGeo, portPinMat);
                pins.scale.set(fit, fit, fit);
                pins.position.set(x, y, cageZ + d / 2 - d * 0.055);
                pins.userData.isPort = true;
                parent.add(pins);
              }

              // RJ45 顶沿的卡扣槽（真实水晶头座上方那道插槽）
              if (isRj45) {
                const slot = new THREE.Mesh(geoOf('rj45:slot', () => new THREE.BoxGeometry(1, 1, 1)), portCavityMat);
                slot.scale.set(w * 0.36, h * 0.2, 0.0014);
                slot.position.set(x, y + h * 0.5 - h * 0.1 - 0.0004, cageZ + d / 2 - 0.0005);
                slot.userData.isPort = true;
                parent.add(slot);
              }

              // 光口：笼子前部卡扣横杆
              if (!isRj45 && !isLc) {
                const latch = new THREE.Mesh(geoOf('sfp:latch', () => new THREE.BoxGeometry(1, 1, 1)), portCageDarkMat);
                latch.scale.set(w * 0.98, h * 0.1, 0.0012);
                latch.position.set(x, y + h * 0.5 - 0.0006, cageZ + d / 2 - 0.0007);
                latch.userData.isPort = true;
                parent.add(latch);
              }

              // LC：双芯，两个圆孔
              if (isLc) {
                for (const dx of [-w * 0.22, w * 0.22]) {
                  const bore = new THREE.Mesh(geoOf('lc:bore', () => new THREE.CylinderGeometry(1, 1, 1, 10)), portCavityMat);
                  bore.scale.set(h * 0.26, d * 0.85, h * 0.26);
                  bore.rotation.x = Math.PI / 2;
                  bore.position.set(x + dx, y, cageZ + d / 2 - d * 0.4);
                  bore.userData.isPort = true;
                  parent.add(bore);
                }
              }

              // 已插线的光口：笼内露出金属模块 + 前端拉手环
              if (!isRj45 && !isLc && pt.link_status === 'up') {
                const mod = new THREE.Mesh(
                  geoOf(`${pt.kind}:mod:${w.toFixed(4)}`, () =>
                    new THREE.BoxGeometry(size.w - wall * 2.4, size.h - wall * 2.4, size.d * 0.75)
                  ),
                  portModuleMat
                );
                mod.scale.set(fit, fit, fit);
                mod.position.set(x, y, cageZ + d / 2 - d * 0.3);
                mod.userData.isPort = true;
                parent.add(mod);

                const bailGeo = geoOf('sfp:bail', () => {
                  const pts = [
                    new THREE.Vector3(-size.h * 0.2, 0, 0),
                    new THREE.Vector3(-size.h * 0.2, -size.h * 0.2, 0),
                    new THREE.Vector3(size.h * 0.2, -size.h * 0.2, 0),
                    new THREE.Vector3(size.h * 0.2, 0, 0),
                  ];
                  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 12, size.h * 0.04, 6, false);
                });
                const bail = new THREE.Mesh(bailGeo, portCageDarkMat);
                bail.scale.set(fit, fit, fit);
                bail.position.set(x, y - h * 0.12, cageZ + d / 2 - 0.0014);
                bail.userData.isPort = true;
                parent.add(bail);
              }

              // 双色状态灯：上绿下黄，像真实网卡的 link/act 灯（贴在端口上方外侧）
              const ledGeo = geoOf('led', () => new THREE.BoxGeometry(0.0032, 0.0032, 0.0018));
              for (const [dy, on] of [[0.0022, pt.link_status === 'up'], [-0.0022, pt.link_status === 'up']] as Array<[number, boolean]>) {
                const led = new THREE.Mesh(ledGeo, on ? ledOnMat : ledOffMat);
                led.position.set(x - w * 0.44, y + h * 0.5 + dy, cageZ + d / 2 + 0.0009);
                led.userData.isPort = true;
                parent.add(led);
              }

              const pickBox = new THREE.Mesh(
                geoOf('pick', () => new THREE.BoxGeometry(1, 1, 1)),
                new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
              );
              pickBox.scale.set(pitch * 0.98, Math.max(vStep * 0.92, h * 1.5), d * 2.4);
              pickBox.position.set(x, y, cageZ);
              pickBox.userData.isPort = true;
              pickBox.userData.portId = pt.id;
              parent.add(pickBox);
              portPicks.push(pickBox);
              portMeshes.set(pt.id, pickBox);
              portInfo.set(pt.id, pt);

              const normal = new THREE.Vector3(0, 0, -1).applyQuaternion(rackEntry.group.quaternion).normalize();
              const world = parent.localToWorld(new THREE.Vector3(x, y, zRear - 0.004));
              portAnchor.set(pt.id, { p: world, n: normal });
            });

            cursor += groupW + groupGap;
          });
        });
      }
    };

    // 线缆颜色/线径按介质
    const mediaRadius = (kind: string) => {
      switch (kind) {
        case 'dac': return 0.0038;
        case 'cat6a': return 0.0032;
        case 'cat6': return 0.0029;
        case 'mpo': return 0.0025;
        case 'om3':
        case 'om4': return 0.0019;
        default: return 0.0028;
      }
    };

    const cableColor = (kind: string, status: string) => {
      if (status === 'fault') return 0xef4444;
      if (status === 'reserved') return 0xf59e0b;
      if (kind === 'om3' || kind === 'om4') return 0xa78bfa;
      if (kind === 'mpo') return 0xf472b6;
      if (kind === 'dac') return 0xfbbf24;
      if (kind === 'cat6' || kind === 'cat6a') return 0x38bdf8;
      return 0x94a3b8;
    };

    // 端口到端口直接连线：出线口小段直线 + 中段自然外扩，不借助桥架
    const setCables = (list: CablingLinkRow[]) => {
      for (const child of [...cableGroup.children]) {
        cableGroup.remove(child);
        child.traverse((o) => {
          const mesh = o as THREE.Mesh;
          mesh.geometry?.dispose?.();
          const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
          const kill = (x: THREE.Material) => {
            const mm = x as THREE.MeshStandardMaterial;
            mm.map?.dispose?.();
            x.dispose();
          };
          if (Array.isArray(m)) m.forEach(kill);
          else if (m) kill(m);
        });
      }
      pickTubes.length = 0;
      cableMats.clear();
      cableById.clear();
      cableTags.clear();
      hoveredCableId = null;
      setHoveredCable(null);
      if (!list.length) return;

      // 同一对机柜的链路稍微错开，避免完全重叠
      const laneOf = (id: number) => (((id * 37) % 5) - 2) * 0.012;

      for (const l of list) {
        const a = portAnchor.get(l.a_port_id);
        const b = l.b_port_id ? portAnchor.get(l.b_port_id) : null;
        if (!a || !b) continue;
        const radius = mediaRadius(l.cable_kind);
        const color = cableColor(l.cable_kind, l.status);

        // 接头处先沿网口轴线走一段直管，再用三次贝塞尔（起止切线都沿网口轴向）过渡，避免接头处乱弯
        const LEAD = 0.02;
        const leadA = a.p.clone().add(a.n.clone().multiplyScalar(LEAD));
        const leadB = b.p.clone().add(b.n.clone().multiplyScalar(LEAD));
        const span = leadA.distanceTo(leadB);
        // 跳线自重下垂：跨度越大垂得越多，长线接近悬链线
        const sag = Math.min(0.22, span * 0.12);
        const c1 = leadA.clone().add(a.n.clone().multiplyScalar(Math.max(0.1, span * 0.16)));
        const c2 = leadB.clone().add(b.n.clone().multiplyScalar(Math.max(0.1, span * 0.16)));
        const lane = laneOf(l.id);
        const side = new THREE.Vector3().subVectors(leadB, leadA).cross(new THREE.Vector3(0, 1, 0)).normalize();
        c1.y -= sag * 0.55;
        c2.y -= sag * 0.55;
        c1.add(side.clone().multiplyScalar(lane));
        c2.add(side.clone().multiplyScalar(lane));
        const curve = new THREE.CubicBezierCurve3(leadA, c1, c2, leadB);

        // 线身：偏哑光的 PVC/LSZH 护套质感
        const geo = new THREE.TubeGeometry(curve, 72, radius, 14, false);
        const mat = new THREE.MeshStandardMaterial({
          color,
          emissive: new THREE.Color(color).multiplyScalar(0.08),
          roughness: 0.62,
          metalness: 0.02,
        });
        const tube = new THREE.Mesh(geo, mat);
        tube.renderOrder = 4;
        tube.userData.linkId = l.id;
        cableGroup.add(tube);
        cableMats.set(l.id, mat);
        cableById.set(l.id, l);

        // 接头：深色注塑插头 + 渐缩的护套（strain relief），比线身略粗
        const plugMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(color).multiplyScalar(0.55).getHex(),
          roughness: 0.5,
          metalness: 0.12,
        });
        for (const [p0, n0] of [[a.p, a.n], [b.p, b.n]] as Array<[THREE.Vector3, THREE.Vector3]>) {
          // 贴死网口的直管
          const lead = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, LEAD, 12), mat);
          lead.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n0.clone().normalize());
          lead.position.copy(p0).add(n0.clone().multiplyScalar(LEAD / 2));
          lead.renderOrder = 4;
          cableGroup.add(lead);

          // 插头：必须严格沿端口轴线插入（RJ45 插头 11.2×7.2mm，光纤/LC 约 7.6×6.6mm）
          const isFiber = l.cable_kind === 'om3' || l.cable_kind === 'om4' || l.cable_kind === 'mpo' || color !== 0x38bdf8;
          const plugW = isFiber ? 0.0076 : 0.0112;
          const plugH = isFiber ? 0.0066 : 0.0072;
          const plugD = l.cable_kind === 'mpo' ? 0.0105 : 0.0090;
          // 插头一半插进端口、一半露在外面，前端接护套
          const plugCenter = 0.0015 + plugD / 2;
          const plug = new THREE.Mesh(new THREE.BoxGeometry(plugW, plugH, plugD), plugMat);
          plug.position.copy(p0).add(n0.clone().multiplyScalar(plugCenter));
          plug.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n0.clone().normalize());
          plug.renderOrder = 5;
          cableGroup.add(plug);

          // 注塑护套：从插头端面渐缩到线径，紧接在插头之后（不偏移、不歪）
          const bootLen = 0.012;
          const boot = new THREE.Mesh(
            new THREE.CylinderGeometry(Math.min(plugW, plugH) * 0.52, radius * 1.1, bootLen, 12),
            plugMat
          );
          boot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n0.clone().normalize());
          boot.position.copy(p0).add(n0.clone().multiplyScalar(0.0015 + plugD + bootLen / 2 - 0.001));
          boot.renderOrder = 5;
          cableGroup.add(boot);
        }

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
          new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
        );
        pick.userData.linkId = l.id;
        cableGroup.add(pick);
        pickTubes.push(pick);
      }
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
      ctx.fillStyle = light ? 'rgba(255,255,255,0.92)' : 'rgba(12,18,28,0.82)';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.strokeStyle = light ? 'rgba(70,90,110,0.7)' : 'rgba(160,190,220,0.55)';
      ctx.lineWidth = 3;
      ctx.strokeRect(2, 2, cv.width - 4, cv.height - 4);
      ctx.fillStyle = light ? '#334155' : '#dbeafe';
      ctx.font = 'bold 40px ui-sans-serif, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, cv.width / 2, cv.height / 2 + 2);
      const tex = new THREE.CanvasTexture(cv);
      tex.anisotropy = 4;
      labelCache.set(key, tex);
      return tex;
    };

    // 悬停跳线：加亮该线并给出两端端口信息
    const setCableHover = (id: number | null, client?: { x: number; y: number }) => {
      if (id === hoveredCableId) {
        if (id != null && client) setHoveredCable((prev) => (prev ? { ...prev, x: client.x, y: client.y } : prev));
        return;
      }
      if (hoveredCableId != null) {
        const prevMat = cableMats.get(hoveredCableId);
        if (prevMat) prevMat.emissiveIntensity = 1;
        const prevTag = cableTags.get(hoveredCableId);
        if (prevTag) prevTag.visible = false;
      }
      hoveredCableId = id;
      if (id != null) {
        const mat = cableMats.get(id);
        if (mat) mat.emissiveIntensity = 3;
        const tag = cableTags.get(id);
        if (tag) tag.visible = true;
        const link = cableById.get(id);
        if (link && client) setHoveredCable({ link, x: client.x, y: client.y });
      } else {
        setHoveredCable(null);
      }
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
    renderApiRef.current = { positionPanel, applyFocus, setCables, setPorts };
    setPorts(portsRef.current);
    setCables(cablesRef.current);
    controls.addEventListener('change', positionPanel);

    let animId = 0;
    const clock = new THREE.Clock();
    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      const hl = highlightRef.current;
      const hlDev = highlightDevRef.current;
      for (const en of entries) {
        if (en.rack.id === hl) {
          en.mat.emissive.setHex(0x0284c7);
          en.mat.emissiveIntensity = 0.4 + 0.25 * Math.sin(t * 4);
          ring.visible = true;
          ring.position.x = en.group.position.x;
          ring.position.z = en.group.position.z;
          ringMat.opacity = 0.4 + 0.3 * Math.sin(t * 4);
        } else if (en === hovered) {
          en.mat.emissive.setHex(0x0ea5e9);
          en.mat.emissiveIntensity = 0.22;
        } else {
          en.mat.emissive.setHex(light ? 0x8fa4c2 : 0x1a2740);
          en.mat.emissiveIntensity = light ? 0.05 : 0.14;
        }
      }
      // 搜索命中的设备块：白青色呼吸高亮 + 轻微外扩，便于在机柜正面一眼定位
      for (const d of devEntries) {
        const isHl = hlDev != null && d.device.id === hlDev;
        const isHover = hoveredDevIdRef.current === d.device.id;
        // 机箱保持中性色，高亮只作用于选中/悬停
        if (isHl) {
          d.mat.emissive.setHex(light ? 0x0891b2 : 0x7ef9ff);
          d.mat.emissiveIntensity = 0.75 + 0.65 * Math.sin(t * 6);
          d.obj.scale.set(1.06, 1.02, 1.06);
        } else if (isHover) {
          d.mat.emissive.setHex(light ? 0x38bdf8 : 0x7dd3fc);
          d.mat.emissiveIntensity = 0.45;
          d.obj.scale.set(1.02, 1.0, 1.03);
        } else {
          d.mat.emissive.setHex(0x000000);
          d.mat.emissiveIntensity = 0;
          d.obj.scale.set(1, 1, 1);
        }
        // 状态灯：严重告警呼吸闪烁，其余常亮（离线偏暗）
        const k = d.alert ? 0.45 + 0.55 * Math.abs(Math.sin(t * 3)) : d.offline ? 0.55 : 1;
        const c = d.led.color;
        c.setHex(d.ledBase);
        c.multiplyScalar(k);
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
      renderer.domElement.removeEventListener('click', onClick);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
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
  }, [panelDevice, theme]);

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

      <div className="absolute top-4 left-4 pointer-events-none flex items-center gap-2">
        <span className="font-mono text-xs font-bold px-2.5 py-1 rounded bg-slate-900/90 border border-slate-700 text-sky-400">
          机房 3D 全景
        </span>
        <span className="text-xs text-slate-300 bg-slate-900/80 px-2.5 py-1 rounded border border-slate-800">
          拖动旋转 · 滚轮缩放 · 右键平移 · 机柜正面色条 = 设备真实 U 位
        </span>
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
                style={{ background: hexColor(c), boxShadow: `0 0 5px ${hexColor(c)}` }}
              />
              {label}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-slate-400">跳线</span>
          {([
            ['网线', '#38bdf8'],
            ['光纤', '#a78bfa'],
            ['MPO', '#f472b6'],
            ['DAC', '#fbbf24'],
            ['预留', '#f59e0b'],
            ['故障', '#ef4444'],
          ] as const).map(([label, c]) => (
            <span key={label} className="flex items-center gap-1">
              <span className="w-3 h-[2px] rounded" style={{ background: c, boxShadow: `0 0 4px ${c}` }} />
              {label}
            </span>
          ))}
        </div>
      </div>

      {hoveredPort && (
        <div
          className="absolute z-30 pointer-events-none rounded-md border border-emerald-500/50 bg-slate-900/95 px-2.5 py-1.5 shadow-xl"
          style={{ left: hoveredPort.x + 14, top: hoveredPort.y + 14 }}
        >
          <div className="text-[11px] font-mono text-emerald-300 leading-snug">
            {hoveredPort.port.device_name} · {hoveredPort.port.name}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {({ rj45: 'RJ45', sfp: 'SFP', sfp_plus: 'SFP+', sfp28: 'SFP28', qsfp: 'QSFP', qsfp28: 'QSFP28', lc: 'LC' } as Record<string, string>)[hoveredPort.port.kind] || hoveredPort.port.kind.toUpperCase()}
            {hoveredPort.port.speed_mbps ? ` · ${hoveredPort.port.speed_mbps >= 1000 ? `${hoveredPort.port.speed_mbps / 1000}G` : `${hoveredPort.port.speed_mbps}M`}` : ''}
            {hoveredPort.port.media === 'fiber' ? ' · 光口' : ' · 电口'}
            {hoveredPort.port.link_status === 'up' ? ' · 已连线' : ' · 空闲'}
          </div>
        </div>
      )}

      {hoveredCable && (
        <div
          className="absolute z-30 pointer-events-none rounded-md border border-sky-500/50 bg-slate-900/95 px-2.5 py-1.5 shadow-xl"
          style={{ left: hoveredCable.x + 14, top: hoveredCable.y + 14 }}
        >
          <div className="text-[11px] font-mono text-sky-300 leading-snug">
            {hoveredCable.link.a_device_name} · {hoveredCable.link.a_port_name}
            <span className="text-slate-500"> ↔ </span>
            {hoveredCable.link.b_device_name} · {hoveredCable.link.b_port_name}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {hoveredCable.link.cable_kind.toUpperCase()}
            {hoveredCable.link.cable_label ? ` · ${hoveredCable.link.cable_label}` : ''}
            {hoveredCable.link.length_m ? ` · ${hoveredCable.link.length_m}m` : ''}
            {hoveredCable.link.a_rack_code && hoveredCable.link.b_rack_code
              ? ` · ${hoveredCable.link.a_rack_code}柜 → ${hoveredCable.link.b_rack_code}柜`
              : ''}
            {hoveredCable.link.status === 'reserved' ? ' · 预留' : ''}
          </div>
        </div>
      )}

      {panelDevice && (
        <div
          ref={panelRef}
          data-device-id={panelDevice.device.id}
          data-panel-kind={panelDevice.kind}
          className="absolute z-30 pointer-events-none w-64 p-2.5 rounded-lg bg-slate-900 border-2 border-sky-500/60 shadow-[0_12px_32px_rgba(2,132,199,0.35)]"
          style={{ left: 0, top: 0, opacity: 0, transition: 'opacity 100ms linear' }}
        >
          {panelDevice.kind === 'highlight' && (
            <div className="flex items-center gap-1 text-[9px] text-sky-300 mb-1 font-mono">
              <Search className="w-3 h-3" />
              已定位
            </div>
          )}
          <div className="flex items-start justify-between gap-2">
            <span className="text-[12px] font-bold text-slate-100 truncate">{panelDevice.device.name}</span>
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 mt-1"
              style={{
                background:
                  panelDevice.device.telemetry?.online_status === 'online'
                    ? '#34d399'
                    : panelDevice.device.telemetry?.online_status === 'offline'
                    ? '#f87171'
                    : '#64748b',
              }}
            />
          </div>
          <div className="text-[10px] text-sky-300 font-mono mt-1">
            {panelDevice.rackCode} / U{panelDevice.device.start_u}
            {panelDevice.device.u_height > 1
              ? `~U${panelDevice.device.start_u + panelDevice.device.u_height - 1}`
              : ''}
            {panelDevice.device.type === 'server'
              ? ' · 服务器'
              : panelDevice.device.type === 'switch'
              ? ' · 交换机'
              : panelDevice.device.type === 'storage'
              ? ' · 存储'
              : ' · 其他'}
          </div>
          <div className="text-[10px] text-slate-400 mt-1 truncate">
            {[panelDevice.device.vendor, panelDevice.device.model].filter(Boolean).join(' ') || '厂商/型号未录入'}
          </div>
          {(panelDevice.device.mgmt_ip || panelDevice.device.bmc_ip) && (
            <div className="text-[10px] text-slate-400 font-mono mt-0.5">
              {panelDevice.device.mgmt_ip ? `管理 ${panelDevice.device.mgmt_ip}` : ''}
              {panelDevice.device.mgmt_ip && panelDevice.device.bmc_ip ? ' · ' : ''}
              {panelDevice.device.bmc_ip ? `BMC ${panelDevice.device.bmc_ip}` : ''}
            </div>
          )}
          {(panelDevice.device.owner || (panelDevice.device.tags && panelDevice.device.tags.length > 0)) && (
            <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
              {panelDevice.device.owner && (
                <span className="text-[9px] text-slate-300 border border-slate-700 rounded px-1.5 py-[1px]">
                  使用人 {panelDevice.device.owner}
                </span>
              )}
              {panelDevice.device.tags?.map((t) => (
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
              {panelDevice.device.telemetry?.online_status === 'online'
                ? '在线'
                : panelDevice.device.telemetry?.online_status === 'offline'
                ? '离线'
                : '状态未知'}
            </span>
            {panelDevice.device.telemetry?.max_temp_c != null && (
              <span className="text-amber-400 font-mono">
                {Math.round(panelDevice.device.telemetry.max_temp_c)}°C
              </span>
            )}
            {panelDevice.device.telemetry?.disk_count ? (
              <span className="font-mono">{panelDevice.device.telemetry.disk_count} 盘</span>
            ) : null}
          </div>
        </div>
      )}

      {hoveredRack && !panelDevice && (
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
