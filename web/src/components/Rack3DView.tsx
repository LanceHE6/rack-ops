import { useTheme } from '../useTheme';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Rack, Device } from '../types';
import { Chip } from '@heroui/react';
import { buildRackShell, buildDeviceModel, buildDeviceRails } from '../three/hardware';
import { resolveServerRearLayout } from '../three/serverLayouts';
import { typeColor, statusLedColor, hexColor } from '../three/colors';
import { getPaletteTokens, hexToNumber } from '../styles/tokens';

interface Props {
  rack: Rack;
  selectedDeviceId?: number | null;
  onSelectDevice: (device: Device) => void;
}

const TYPE_LABEL: Record<string, string> = {
  server: '服务器',
  switch: '交换机',
  storage: '存储',
  other: '设备',
};

function makeURulerTexture(totalU: number, light: boolean): THREE.CanvasTexture {
  const palette = getPaletteTokens(light ? 'light' : 'dark');
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = totalU * 12;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = palette.three.rulerBg;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = palette.three.rulerText;
  ctx.font = '11px monospace';
  ctx.textAlign = 'center';
  for (let u = 1; u <= totalU; u++) {
    if (u % 2 !== 0 && u !== 1 && u !== totalU) continue;
    const y = c.height - (u - 0.5) * 12;
    ctx.fillText(String(u), c.width / 2, y + 4);
  }
  return new THREE.CanvasTexture(c);
}

export function Rack3DView({ rack, selectedDeviceId, onSelectDevice }: Props) {
  const light = useTheme() === 'light';
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoveredDevice, setHoveredDevice] = useState<Device | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  // 相机位姿跨重建保留（切换选中设备不再重置视角）
  const viewRef = useRef<{ pos: [number, number, number]; target: [number, number, number] } | null>(null);
  const selectedRef = useRef<number | null | undefined>(null);
  selectedRef.current = selectedDeviceId;

  const devices = rack.devices || [];
  const deviceSig = devices
    .map((d) => `${d.id}:${d.start_u}:${d.u_height}:${d.type}:${d.telemetry?.online_status}:${d.telemetry?.health_status}`)
    .join('|');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const width = container.clientWidth || 600;
    const height = container.clientHeight || 580;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setWebglFailed(true);
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const palette = getPaletteTokens(light ? 'light' : 'dark');
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(hexToNumber(palette.three.sceneBg));

    const totalU = rack.total_u || 42;
    // 真实尺寸（1 单位 = 1 米）：标准 19 英寸 42U 机柜 600 × 2000 × 1200
    const rackW = 0.6;
    const rackD = 0.85;   // 进深与 SAN 设备（800mm）对齐
    const rackH = 2.0;
    const uBase = 0.05;
    const uUnit = (rackH - uBase - 0.04) / totalU;

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.05, 100);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.target.set(0, rackH / 2, 0);
    // 允许上下俯仰 + 右键平移，便于查看机柜顶部/底部设备
    controls.minPolarAngle = 0.03;
    controls.maxPolarAngle = Math.PI * 0.94;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.zoomToCursor = true;
    controls.minDistance = 0.3;
    controls.maxDistance = 8;

    if (viewRef.current) {
      camera.position.set(...viewRef.current.pos);
      controls.target.set(...viewRef.current.target);
    } else {
      camera.position.set(1.15, rackH * 0.62, 2.7);
    }
    controls.update();

    // 灯光
    scene.add(new THREE.AmbientLight(0xdce7fb, 0.95));
    scene.add(new THREE.HemisphereLight(light ? 0xffffff : 0xb8d0ff, light ? 0xd2dbe8 : 0x2a3a56, light ? 1.0 : 0.7));
    const key = new THREE.DirectionalLight(0xfff2e0, 1.4);
    key.position.set(4, 7, 6);
    scene.add(key);
    const rim = new THREE.DirectionalLight(hexToNumber(palette.three.rimLight), 0.78);
    rim.position.set(-5, 4, -4);
    scene.add(rim);
    const frontPoint = new THREE.PointLight(0x99ccff, 0.7, 9);
    frontPoint.position.set(0, rackH * 0.6, 2);
    scene.add(frontPoint);

    const disposables: Array<{ dispose: () => void }> = [];

    // 机柜外壳：与机房 3D 全景使用同一套建模（立柱/顶底盖/侧板/前玻璃门/安装导轨）
    const shell = buildRackShell({ w: rackW, h: rackH, d: rackD, totalU, light });
    scene.add(shell.group);
    disposables.push(shell.frameMat, shell.pick.geometry);

    const halfW = rackW / 2, halfD = rackD / 2;

    // 左侧 U 标尺
    const rulerTex = makeURulerTexture(totalU, light);
    const rulerMat = new THREE.MeshBasicMaterial({ map: rulerTex });
    const rulerGeo = new THREE.PlaneGeometry(0.1, rackH - 0.1);
    const ruler = new THREE.Mesh(rulerGeo, rulerMat);
    ruler.position.set(-halfW - 0.07, rackH / 2, halfD - 0.02);
    scene.add(ruler);
    disposables.push(rulerTex, rulerMat, rulerGeo);

    const grid = new THREE.GridHelper(
      6,
      12,
      hexToNumber(palette.three.rackGridMajor),
      hexToNumber(palette.three.rackGridMinor)
    );
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.5;
    grid.position.y = -0.05;
    scene.add(grid);

    // 设备
    interface DevEntry {
      device: Device;
      mesh: THREE.Mesh;
      mat: THREE.MeshStandardMaterial;
      led: THREE.MeshBasicMaterial;
      ledBase: number;
      offline: boolean;
      alert: boolean;
      obj: THREE.Group;
    }
    const devEntries: DevEntry[] = [];

    devices.forEach((dev) => {
      const spanH = dev.u_height * uUnit;
      const dh = Math.max(spanH - 0.003, uUnit * 0.9);
      const devY = uBase + (dev.start_u - 1) * uUnit + spanH / 2;
      const devD =
        dev.type === 'switch' ? 0.45 : dev.type === 'storage' ? Math.min(rackD - 0.05, 0.8) : dev.type === 'server' ? 0.72 : 0.6;
      const accent = typeColor(dev.type, light);
      const model = buildDeviceModel({
        type: dev.type,
        rearLayout: dev.type === 'server' || dev.type === 'storage' ? resolveServerRearLayout(dev) : undefined,
        w: 0.4826,
        h: dh,
        d: devD,
        accent,
        statusColor: statusLedColor(dev, light),
        light,
      });
      const devZ = rackD / 2 - devD / 2 - 0.05;
      model.group.position.set(0, devY, devZ);
      model.pick.userData.deviceId = dev.id;
      scene.add(model.group);
      disposables.push(model.pick.geometry, model.chassisMat);

      const rails = buildDeviceRails({
        h: dh,
        d: devD,
        innerHalf: rackW / 2 - 0.035,
        devHalf: 0.4826 / 2,
        light,
      });
      rails.position.set(0, devY, devZ);
      scene.add(rails);

      devEntries.push({
        device: dev,
        mesh: model.pick,
        mat: model.chassisMat,
        led: model.ledMat,
        ledBase: statusLedColor(dev, light),
        offline: dev.telemetry?.online_status === 'offline',
        alert: dev.telemetry?.health_status === 'critical',
        obj: model.group,
      });
    });

    // 交互
    const raycaster = new THREE.Raycaster();
    const mouse = new THREE.Vector2();
    let hovered: DevEntry | null = null;

    const pick = (e: MouseEvent): DevEntry | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(mouse, camera);
      const hits = raycaster.intersectObjects(devEntries.map((d) => d.mesh));
      if (hits.length > 0) return devEntries.find((d) => d.mesh === hits[0].object) || null;
      return null;
    };
    const onMove = (e: MouseEvent) => {
      const hit = pick(e);
      if (hit !== hovered) {
        hovered = hit;
        setHoveredDevice(hit ? hit.device : null);
        renderer.domElement.style.cursor = hit ? 'pointer' : 'default';
      }
    };
    let downPos = { x: 0, y: 0 };
    const onDown = (e: MouseEvent) => { downPos = { x: e.clientX, y: e.clientY }; };
    const onClick = (e: MouseEvent) => {
      if (Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y) > 6) return;
      const hit = pick(e);
      if (hit) onSelectDevice(hit.device);
    };
    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('click', onClick);

    // 渲染循环
    let animId = 0;
    const clock = new THREE.Clock();
    const animate = () => {
      animId = requestAnimationFrame(animate);
      const t = clock.getElapsedTime();
      for (const en of devEntries) {
        const isSelected = en.device.id === selectedRef.current;
        const isHover = en === hovered;
        if (isSelected) {
          en.mat.emissive.setHex(hexToNumber(palette.three.highlight));
          en.mat.emissiveIntensity = 0.28 + 0.14 * Math.sin(t * 4);
        } else if (isHover) {
          en.mat.emissive.setHex(hexToNumber(palette.three.highlightHover));
          en.mat.emissiveIntensity = 0.16;
        } else {
          en.mat.emissive.setHex(0x000000);
          en.mat.emissiveIntensity = 0;
        }
        // 状态灯：严重告警呼吸闪烁，离线偏暗
        const k = en.alert ? 0.45 + 0.55 * Math.abs(Math.sin(t * 3)) : en.offline ? 0.55 : 1;
        en.led.color.setHex(en.ledBase).multiplyScalar(k);
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w === 0 || h === 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      // 保留相机位姿，重建后视角不跳变
      viewRef.current = {
        pos: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
      };
      cancelAnimationFrame(animId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('click', onClick);
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      container.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rack.id, deviceSig, rack.total_u, light]);

  if (webglFailed) {
    return (
      <div className="w-full h-[580px] flex items-center justify-center bg-slate-950 rounded-xl border border-slate-800 text-sm text-slate-400">
        当前环境不支持 WebGL，请使用 U 位视图
      </div>
    );
  }

  return (
    <div className="relative w-full h-[580px] bg-slate-950 rounded-xl overflow-hidden border border-slate-800">
      <div ref={containerRef} className="w-full h-full" />

      <div className="absolute top-3 left-4 pointer-events-none flex items-center gap-2">
        <span className="text-[11px] text-slate-300 bg-slate-900/70 px-2 py-1 rounded border border-slate-800">
          左键旋转 / 滚轮缩放 / 右键平移 / 点击选中
        </span>
      </div>

      {hoveredDevice && (
        <div className="absolute bottom-4 left-4 pointer-events-none p-3 rounded-lg bg-slate-900/95 border border-sky-500/50 backdrop-blur shadow-2xl">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-bold text-sky-400">
              U{hoveredDevice.start_u}~U{hoveredDevice.start_u + hoveredDevice.u_height - 1}
            </span>
            <span className="font-bold text-slate-100 text-sm">{hoveredDevice.name}</span>
            <span className="text-[10px] text-slate-400">{TYPE_LABEL[hoveredDevice.type]}</span>
          </div>
          <div className="text-xs text-slate-400 font-mono mt-1">
            {hoveredDevice.vendor} {hoveredDevice.model} | {hoveredDevice.mgmt_ip || '无管理IP'}
          </div>
          {hoveredDevice.telemetry && (
            <div className="flex items-center gap-2 mt-2">
              <Chip
                size="sm"
                color={hoveredDevice.telemetry.online_status === 'online' ? 'success' : 'danger'}
                className="text-[10px] h-5"
              >
                {hoveredDevice.telemetry.online_status === 'online' ? '在线' : '离线'}
              </Chip>
              {hoveredDevice.telemetry.max_temp_c != null && hoveredDevice.telemetry.max_temp_c > 0 && (
                <Chip size="sm" color="warning" className="text-[10px] h-5 font-mono">
                  {Math.round(hoveredDevice.telemetry.max_temp_c)}°C
                </Chip>
              )}
              {hoveredDevice.owner && (
                <span className="text-[10px] text-slate-400">使用人 {hoveredDevice.owner}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
