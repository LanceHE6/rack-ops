import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomRow, Rack, Device, CablingLinkRow } from '../types';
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
  const panelDevice: PanelDevice | null = hoveredDevice || highlightDevice;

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
    return parts.join('|');
  }, [rows, devicesByRack]);

  const viewRef = useRef<{ pos: [number, number, number]; target: [number, number, number] } | null>(null);
  const [focusRowId, setFocusRowId] = useState<number | null>(null);
  const renderApiRef = useRef<{
    positionPanel: () => void;
    applyFocus: (rowId: number | null) => void;
    setCables: (list: CablingLinkRow[]) => void;
  } | null>(null);
  const cablesRef = useRef<CablingLinkRow[]>([]);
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
    const TRAY_Y = rackH + 0.12;   // 柜顶走线桥架高度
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

    // ---------- 柜顶走线桥架：梯式（双纵梁 + 横档），跳线沿它水平敷设 ----------
    const trayMat = new THREE.MeshStandardMaterial({
      color: light ? 0xb8c4d4 : 0x2c3a50,
      metalness: 0.55,
      roughness: 0.5,
    });
    disposables.push(trayMat);
    const Y_AXIS = new THREE.Vector3(0, 1, 0);
    rows.forEach((row) => {
      const racks = row.racks || [];
      if (!racks.length) return;
      const ang = FRONT_DIR_ANGLE[row.front_dir || 'up'] ?? Math.PI;
      const rear = new THREE.Vector3(Math.sin(ang), 0, Math.cos(ang));
      const xs = racks.map((rk) => (row.pos_x + rk.rel_x - centerGX) * CELL_M + rackW / 2);
      const zs = racks.map((rk) => (row.pos_y + rk.rel_y - centerGZ) * CELL_M + rackD / 2);
      const minX = Math.min(...xs) - rackW / 2 - 0.05;
      const maxX = Math.max(...xs) + rackW / 2 + 0.05;
      const cx = (minX + maxX) / 2;
      const cz = zs.reduce((a, b) => a + b, 0) / zs.length;
      const trayLen = Math.max(maxX - minX, 0.5);
      const off = rackD / 2 + 0.07;
      const tx = cx + rear.x * off;
      const tz = cz + rear.z * off;

      // 两根纵梁
      const railGeo = new THREE.BoxGeometry(trayLen, 0.055, 0.016);
      for (const side of [-0.13, 0.13]) {
        const local = new THREE.Vector3(0, 0, side).applyAxisAngle(Y_AXIS, ang);
        const rail = new THREE.Mesh(railGeo, trayMat);
        rail.position.set(tx + local.x, TRAY_Y - 0.02, tz + local.z);
        rail.rotation.y = ang;
        scene.add(rail);
      }
      disposables.push(railGeo);

      // 横档（每 12cm 一根）
      const nRungs = Math.max(2, Math.min(80, Math.floor(trayLen / 0.12)));
      const rungGeo = new THREE.BoxGeometry(0.018, 0.012, 0.27);
      for (let i = 0; i < nRungs; i++) {
        const t = (i + 0.5) / nRungs - 0.5;
        const q = new THREE.Vector3(t * trayLen, 0, 0).applyAxisAngle(Y_AXIS, ang);
        const rung = new THREE.Mesh(rungGeo, trayMat);
        rung.position.set(tx + q.x, TRAY_Y - 0.045, tz + q.z);
        rung.rotation.y = ang;
        scene.add(rung);
      }
      disposables.push(rungGeo);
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

    const pickCableDist = (e: MouseEvent): { id: number; dist: number } | null => {
      if (!pickTubes.length) return null;
      castFrom(e);
      const hits = raycaster.intersectObjects(pickTubes, false);
      return hits.length ? { id: hits[0].object.userData.linkId as number, dist: hits[0].distance } : null;
    };

    const onMove = (e: MouseEvent) => {
      const devHit = pickDeviceDist(e);
      const cableHit = pickCableDist(e);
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
    // ---------- 端口跳线：出线口 → 竖向理线 → 柜顶桥架 → 对端柜顶 → 对端端口 ----------
    const cableGroup = new THREE.Group();
    cableGroup.name = 'cables';
    scene.add(cableGroup);
    const OUT_D = 0.13;            // 出线伸出柜体背面距离
    const pickTubes: THREE.Mesh[] = [];
    const cableMats = new Map<number, THREE.MeshStandardMaterial>();
    const cableById = new Map<number, CablingLinkRow>();
    let hoveredCableId: number | null = null;

    // 端口在机柜局部坐标系里的位置：面板宽 482.6mm 内按 seq 均分，Y 取设备 U 位中心，Z 在设备背面（走线侧）
    const portWorld = (entry: RackEntry, startU: number, uHeight: number, seq: number, count: number) => {
      const totalU = entry.rack.total_u || 42;
      const uBase = 0.05;
      const uH = (rackH - uBase - 0.04) / totalU;
      const panelW = 0.4826;
      const n = Math.max(count || 1, 1);
      const sIdx = Math.min(Math.max(seq || 1, 1), n);
      const x = -panelW / 2 + panelW * ((sIdx - 0.5) / n);
      const y = uBase + (startU - 1 + uHeight / 2) * uH;
      const z = -(rackD / 2 - 0.05);
      entry.group.updateWorldMatrix(true, false);
      return entry.group.localToWorld(new THREE.Vector3(x, y, z));
    };

    // 线径按介质区分：网线/铜缆粗、光纤细、DAC 最粗
    const mediaRadius = (kind: string) => {
      // 按真实线径比例放大到“看得见”的量级：DAC/网线粗、光纤细
      switch (kind) {
        case 'dac': return 0.019;
        case 'cat6a': return 0.016;
        case 'cat6': return 0.015;
        case 'mpo': return 0.013;
        case 'om3':
        case 'om4': return 0.0085;
        default: return 0.014;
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

    const setCables = (list: CablingLinkRow[]) => {
      for (const child of [...cableGroup.children]) {
        cableGroup.remove(child);
        child.traverse((o) => {
          const mesh = o as THREE.Mesh;
          mesh.geometry?.dispose?.();
          const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m?.dispose?.();
        });
      }
      pickTubes.length = 0;
      cableMats.clear();
      cableById.clear();
      hoveredCableId = null;
      setHoveredCable(null);
      if (!list.length) return;

      const byRack = new Map<number, RackEntry>();
      for (const en of entries) byRack.set(en.rack.id, en);

      // 同一对机柜之间的多条链路在桥架上并排成束，观感更接近真实线束
      const pairKey = (l: CablingLinkRow) =>
        `${Math.min(l.a_rack_id, l.b_rack_id ?? 0)}-${Math.max(l.a_rack_id, l.b_rack_id ?? 0)}`;
      const pairTotal = new Map<string, number>();
      for (const l of list) pairTotal.set(pairKey(l), (pairTotal.get(pairKey(l)) || 0) + 1);
      const pairSeen = new Map<string, number>();

      for (const l of list) {
        const ra = byRack.get(l.a_rack_id);
        const rb = l.b_rack_id ? byRack.get(l.b_rack_id) : undefined;
        if (!ra || !rb) continue;
        const pA = portWorld(ra, l.a_start_u, l.a_u_height, l.a_port_seq, l.a_port_count);
        const pB = portWorld(rb, l.b_start_u, l.b_u_height, l.b_port_seq, l.b_port_count);
        const nA = new THREE.Vector3(0, 0, -1).applyQuaternion(ra.group.quaternion).normalize();
        const nB = new THREE.Vector3(0, 0, -1).applyQuaternion(rb.group.quaternion).normalize();

        // 出线口：先垂直柜背面拉出 OUT_D，再沿柜后竖向理线到柜顶桥架
        const a1 = pA.clone().add(nA.clone().multiplyScalar(OUT_D));
        const b1 = pB.clone().add(nB.clone().multiplyScalar(OUT_D));
        const radius = mediaRadius(l.cable_kind);
        const aTop = new THREE.Vector3(a1.x, TRAY_Y - 0.036 + radius, a1.z);
        const bTop = new THREE.Vector3(b1.x, TRAY_Y - 0.036 + radius, b1.z);
        // 桥架上按链路 id 做一点横向错位，避免所有线完全重叠成一根
        const dirXZ = new THREE.Vector3().subVectors(bTop, aTop);
        if (dirXZ.lengthSq() < 1e-6) dirXZ.set(0.01, 0, 0);
        const side = new THREE.Vector3(-dirXZ.z, 0, dirXZ.x).normalize();
        const pk = pairKey(l);
        const seqInPair = pairSeen.get(pk) || 0;
        pairSeen.set(pk, seqInPair + 1);
        const totalInPair = pairTotal.get(pk) || 1;
        const lane = (seqInPair - (totalInPair - 1) / 2) * 0.03;   // 成束并排，居中展开
        const aMid = aTop.clone().add(side.clone().multiplyScalar(lane));
        const bMid = bTop.clone().add(side.clone().multiplyScalar(lane));

        const curve = new THREE.CatmullRomCurve3([pA, a1, aTop, aMid, bMid, bTop, b1, pB], false, 'catmullrom', 0.2);
        const color = cableColor(l.cable_kind, l.status);
        const geo = new THREE.TubeGeometry(curve, 110, radius, 12, false);
        const mat = new THREE.MeshPhysicalMaterial({
          color,
          emissive: new THREE.Color(color).multiplyScalar(0.1),
          emissiveIntensity: 1,
          roughness: 0.38,
          metalness: 0.25,
          clearcoat: 1,
          clearcoatRoughness: 0.12,
        });
        const tube = new THREE.Mesh(geo, mat);
        tube.renderOrder = 4;
        tube.userData.linkId = l.id;
        cableGroup.add(tube);
        cableMats.set(l.id, mat);
        cableById.set(l.id, l);

        // 端口出线护套（短圆柱，沿出线法线方向）
        for (const [p, n] of [[pA, nA], [pB, nB]] as Array<[THREE.Vector3, THREE.Vector3]>) {
          const boot = new THREE.Mesh(
            new THREE.CylinderGeometry(radius * 1.9, radius * 1.5, 0.05, 8),
            mat
          );
          boot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n.clone().normalize());
          boot.position.copy(p).add(n.clone().multiplyScalar(0.022));
          boot.renderOrder = 5;
          cableGroup.add(boot);
        }

        // 拾取用的透明粗管：细线本身太难命中
        const pick = new THREE.Mesh(
          new THREE.TubeGeometry(curve, 40, Math.max(radius * 4, 0.045), 5, false),
          new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
        );
        pick.userData.linkId = l.id;
        cableGroup.add(pick);
        pickTubes.push(pick);
      }
    };

    // 悬停跳线：加亮该线并给出两端端口信息
    const pickCable = (e: MouseEvent): number | null => {
      if (!pickTubes.length) return null;
      castFrom(e);
      const hits = raycaster.intersectObjects(pickTubes, false);
      return hits.length ? (hits[0].object.userData.linkId as number) : null;
    };

    const setCableHover = (id: number | null, client?: { x: number; y: number }) => {
      if (id === hoveredCableId) {
        if (id != null && client) setHoveredCable((prev) => (prev ? { ...prev, x: client.x, y: client.y } : prev));
        return;
      }
      if (hoveredCableId != null) {
        const prevMat = cableMats.get(hoveredCableId);
        if (prevMat) prevMat.emissiveIntensity = 1;
      }
      hoveredCableId = id;
      if (id != null) {
        const mat = cableMats.get(id);
        if (mat) mat.emissiveIntensity = 2.6;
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
    renderApiRef.current = { positionPanel, applyFocus, setCables };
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
