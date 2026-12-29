import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Device, DevicePort } from '../types';
import { useTheme } from '../useTheme';
import { buildDeviceModel } from '../three/hardware';
import {
  bracketGeometry,
  cageGeometry,
  cageLatchGeometry,
  cavityGeometry,
  opticalModuleGeometries,
  portMetrics,
  rj45ContactGeometry,
  rj45NotchGeometry,
  PORT_VISIBLE_DEPTH,
} from '../three/ports';
import { statusLedColor, typeColor } from '../three/colors';
import { getPaletteTokens, hexToNumber } from '../styles/tokens';
import {
  assignServerPortsToSlots,
  findRearSlot,
  resolveServerRearLayout,
} from '../three/serverLayouts';
import { layoutSwitchPorts } from '../three/switchLayout';

interface Props {
  device: Device;
  ports: DevicePort[];
  activePortId?: number | null;
  activeCardPortIds?: number[];
  onSelectPort?: (port: DevicePort) => void;
}

/** 单台设备 3D 背面/端口面实时渲染：支持服务器（2U）与交换机（1U），固定正视视角并支持点击联动高亮 */
export function ServerRear3DPreview({
  device,
  ports,
  activePortId,
  activeCardPortIds = [],
  onSelectPort,
}: Props) {
  const light = useTheme() === 'light';
  const containerRef = useRef<HTMLDivElement>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [hoveredPort, setHoveredPort] = useState<{ port: DevicePort; x: number; y: number } | null>(null);

  const activeIdRef = useRef<number | null | undefined>(activePortId);
  activeIdRef.current = activePortId;
  const activeCardIdsRef = useRef<number[]>(activeCardPortIds);
  activeCardIdsRef.current = activeCardPortIds;
  const onSelectRef = useRef(onSelectPort);
  onSelectRef.current = onSelectPort;
  const syncHoverRef = useRef<((id: number | null | undefined, cardIds?: number[]) => void) | null>(null);

  const isSwitch = device.type === 'switch';
  const isStorage = device.type === 'storage';
  const uCount = isSwitch ? Math.max(1, device.u_height || 1) : Math.max(1, device.u_height || 2);
  const rearLayout = useMemo(
    () => (device.type === 'server' || isStorage ? resolveServerRearLayout(device) : undefined),
    [device, isStorage]
  );

  const serverSlotInfo = useMemo(
    () => (rearLayout ? assignServerPortsToSlots(rearLayout, ports) : null),
    [rearLayout, ports]
  );

  const sceneSig = useMemo(() => {
    const portSig = ports
      .map((p) => `${p.id}:${p.name}:${p.kind}:${p.speed_mbps}:${p.slot || ''}:${p.link_status}:${p.link ? 1 : 0}`)
      .join('|');
    return `${device.id}:${device.type}:${device.u_height}:${device.model || ''}:${device.sub_brand}:${device.vendor}:${device.rear_layout || ''}:${device.telemetry?.online_status || ''}:${device.telemetry?.health_status || ''}:${rearLayout?.id || 'sw'}#${portSig}`;
  }, [device, rearLayout?.id, ports]);

  const cardSig = activeCardPortIds.join(',');
  useEffect(() => {
    syncHoverRef.current?.(activePortId, activeCardPortIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePortId, cardSig]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const width = container.clientWidth || 440;
    const height = container.clientHeight || 150;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      setWebglFailed(true);
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.8));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const palette = getPaletteTokens(light ? 'light' : 'dark');
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(light ? hexToNumber(palette.three.sceneBg) : hexToNumber(palette.surfaceSunken));

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;
    scene.environmentIntensity = light ? 0.45 : 0.65;
    roomEnv.dispose();

    const W = 0.4826;
    const H = uCount * 0.044;
    const D = 0.45;
    const rearZ = -D / 2;

    // 使用正交投影消除近距透视畸变（避免左右边缘端口及高亮框呈锥形/斜边）
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 5);

    const fitRearView = (wPx: number, hPx: number) => {
      const aspect = Math.max(1.0, wPx / Math.max(hPx, 1));
      const targetHalfW = 0.252 * 1.06;
      const targetHalfH = H * 0.6 * 1.06;
      let halfH = targetHalfH;
      let halfW = halfH * aspect;
      if (halfW < targetHalfW) {
        halfW = targetHalfW;
        halfH = halfW / aspect;
      }
      camera.left = -halfW;
      camera.right = halfW;
      camera.top = halfH;
      camera.bottom = -halfH;
      camera.updateProjectionMatrix();
      camera.position.set(0, 0, rearZ - 1.0);
      camera.lookAt(0, 0, rearZ);
    };
    fitRearView(width, height);

    scene.add(new THREE.AmbientLight(0xdce7fb, light ? 0.95 : 0.75));
    scene.add(new THREE.HemisphereLight(0xffffff, 0x26344a, light ? 0.85 : 0.65));
    const rearKey = new THREE.DirectionalLight(0xfff5e6, 1.35);
    rearKey.position.set(0.35, 0.6, -1.5);
    scene.add(rearKey);
    const rearFill = new THREE.DirectionalLight(hexToNumber(palette.three.rimLight), 0.72);
    rearFill.position.set(-0.5, -0.3, -1.2);
    scene.add(rearFill);

    const disposables: Array<{ dispose: () => void }> = [envRT, pmrem];

    const model = buildDeviceModel({
      type: device.type,
      rearBare: ports.length > 0 || isSwitch,
      rearLayout,
      occupiedSlots: serverSlotInfo?.occupiedSlots,
      w: W,
      h: H,
      d: D,
      accent: typeColor(device.type, light),
      statusColor: statusLedColor(device, light),
      light,
    });
    scene.add(model.group);
    disposables.push(model.chassisMat, model.pick.geometry);

    const portCageMat = new THREE.MeshStandardMaterial({
      color: light ? 0x4a5666 : 0xdfe9f7,
      metalness: 0.35,
      roughness: 0.36,
      emissive: light ? 0x000000 : 0x7c8da6,
      emissiveIntensity: light ? 0 : 0.9,
    });
    const portPlasticMat = new THREE.MeshStandardMaterial({
      color: light ? 0x46525f : 0x8b96a6,
      metalness: 0.2,
      roughness: 0.55,
    });
    const portCageDarkMat = new THREE.MeshStandardMaterial({
      color: light ? 0x3f4a58 : 0xa9b8cc,
      metalness: 0.72,
      roughness: 0.42,
    });
    const portCavityMat = new THREE.MeshStandardMaterial({
      color: light ? 0x1e293b : 0x1c2738,
      emissive: 0x0b1526,
      emissiveIntensity: 0.6,
      metalness: 0.1,
      roughness: 0.85,
    });
    const portModuleMat = new THREE.MeshStandardMaterial({
      color: light ? 0x64748b : 0x94a3b8,
      metalness: 0.82,
      roughness: 0.28,
    });
    const portPinMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xd97706,
      emissiveIntensity: 0.75,
      metalness: 0.9,
      roughness: 0.22,
    });
    const plateMat = new THREE.MeshStandardMaterial({
      color: light ? 0xc0cbd8 : 0x38465a,
      metalness: 0.62,
      roughness: 0.42,
    });
    const ledOnMat = new THREE.MeshBasicMaterial({ color: 0x22c55e });
    const ledAmberMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const ledOffMat = new THREE.MeshBasicMaterial({ color: hexToNumber(palette.three.ledOff) });
    const pickMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    disposables.push(
      portCageMat,
      portPlasticMat,
      portCageDarkMat,
      portCavityMat,
      portModuleMat,
      portPinMat,
      plateMat,
      ledOnMat,
      ledAmberMat,
      ledOffMat,
      pickMat
    );

    const geoCache = new Map<string, THREE.BufferGeometry>();
    const geoOf = (k: string, make: () => THREE.BufferGeometry) => {
      let g = geoCache.get(k);
      if (!g) {
        g = make();
        geoCache.set(k, g);
        disposables.push(g);
      }
      return g;
    };

    const optCache = new Map<string, ReturnType<typeof opticalModuleGeometries>>();
    const optOf = (kind: string, dims: ReturnType<typeof portMetrics>) => {
      let m = optCache.get(kind);
      if (!m) {
        m = opticalModuleGeometries(dims, kind);
        optCache.set(kind, m);
        disposables.push(m.module, m.bail, m.face);
      }
      return m;
    };

    const rearFace = rearZ - (W * 0.012) / 2;
    const mouthZ = rearFace - PORT_VISIBLE_DEPTH;
    const PITCH_K = 1.12;
    const pickMeshes: THREE.Mesh[] = [];
    const pickById = new Map<number, THREE.Mesh>();
    const portById = new Map<number, DevicePort>();
    const cardBoxByPortId = new Map<
      number,
      { cx: number; cy: number; w: number; h: number; d: number; rotZ: number }
    >();

    const hlHex = hexToNumber(palette.three.highlight);
    const hlHoverHex = hexToNumber(palette.three.highlightHover);
    const hoverBoxGeo = new THREE.BoxGeometry(1, 1, 1);
    const hoverEdgesGeo = new THREE.EdgesGeometry(hoverBoxGeo);
    const hoverFillMat = new THREE.MeshBasicMaterial({ color: hlHex, transparent: true, opacity: 0.25, depthWrite: false });
    const hoverLineMat = new THREE.LineBasicMaterial({ color: hlHex, transparent: true, opacity: 0.98 });
    const hoverGroup = new THREE.Group();
    hoverGroup.add(new THREE.Mesh(hoverBoxGeo, hoverFillMat), new THREE.LineSegments(hoverEdgesGeo, hoverLineMat));
    hoverGroup.visible = false;
    scene.add(hoverGroup);

    const cardFillMat = new THREE.MeshBasicMaterial({ color: hlHex, transparent: true, opacity: 0.2, depthWrite: false });
    const cardLineMat = new THREE.LineBasicMaterial({ color: hlHoverHex, transparent: true, opacity: 0.98 });
    const cardHighlightRoot = new THREE.Group();
    scene.add(cardHighlightRoot);
    disposables.push(hoverBoxGeo, hoverEdgesGeo, hoverFillMat, hoverLineMat, cardFillMat, cardLineMat);

    const renderNow = () => renderer.render(scene, camera);

    const syncHighlights = (pid: number | null | undefined, cardIds: number[] = activeCardIdsRef.current) => {
      while (cardHighlightRoot.children.length > 0) {
        cardHighlightRoot.remove(cardHighlightRoot.children[0]);
      }
      if (cardIds && cardIds.length > 0) {
        const seenBoxes = new Set<string>();
        for (const id of cardIds) {
          const box = cardBoxByPortId.get(id);
          if (!box) continue;
          const key = `${box.cx.toFixed(4)}:${box.cy.toFixed(4)}`;
          if (seenBoxes.has(key)) continue;
          seenBoxes.add(key);
          const g = new THREE.Group();
          g.add(
            new THREE.Mesh(hoverBoxGeo, cardFillMat),
            new THREE.LineSegments(hoverEdgesGeo, cardLineMat)
          );
          g.position.set(box.cx, box.cy, rearFace - box.d / 2 + 0.0005);
          if (box.rotZ) g.rotation.z = box.rotZ;
          g.scale.set(box.w, box.h, box.d);
          cardHighlightRoot.add(g);
        }
      }

      if (pid == null) {
        hoverGroup.visible = false;
        renderNow();
        return;
      }
      const pm = pickById.get(pid);
      if (!pm) {
        hoverGroup.visible = false;
        renderNow();
        return;
      }
      pm.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scl = new THREE.Vector3();
      pm.matrixWorld.decompose(pos, quat, scl);
      const dims = pm.userData.portDims as { w: number; h: number; d: number };
      hoverGroup.position.copy(pos);
      hoverGroup.quaternion.copy(quat);
      hoverGroup.scale.set(dims.w, dims.h, dims.d);
      hoverGroup.visible = true;
      renderNow();
    };
    syncHoverRef.current = (pid, cids) => syncHighlights(pid, cids);

    const renderSinglePort = (
      pt: DevicePort,
      px: number,
      py: number,
      fit: number,
      pw: number,
      ph: number,
      pickW: number,
      pickH: number,
      rotZ: number,
      cardBox: { cx: number; cy: number; w: number; h: number; d: number; rotZ: number }
    ) => {
      const pd = portMetrics(pt.kind);
      const isRj45 = pt.kind === 'rj45' || pt.kind === 'unknown';
      const cosR = Math.cos(rotZ);
      const sinR = Math.sin(rotZ);

      const place = (mesh: THREE.Mesh) => {
        mesh.scale.setScalar(fit);
        mesh.position.set(px, py, mouthZ);
        if (rotZ) mesh.rotation.z = rotZ;
        model.group.add(mesh);
      };

      place(
        new THREE.Mesh(
          geoOf(`${pt.kind}:cage`, () => cageGeometry(pd)),
          isRj45 ? [portPlasticMat, portCageMat] : [portCageMat, portCageDarkMat]
        )
      );
      place(new THREE.Mesh(geoOf(`${pt.kind}:cav`, () => cavityGeometry(pd, 0)), portCavityMat));

      if (isRj45) {
        place(new THREE.Mesh(geoOf('rj45:pins', () => rj45ContactGeometry(pd)), portPinMat));
        place(new THREE.Mesh(geoOf('rj45:notch', () => rj45NotchGeometry(pd)), portCavityMat));
      } else {
        place(new THREE.Mesh(geoOf(`${pt.kind}:latch`, () => cageLatchGeometry(pd)), portCageDarkMat));
      }

      const equipped = pt.link_status === 'up' || Boolean(pt.link);
      if (!isRj45 && equipped) {
        const opt = optOf(pt.kind, pd);
        place(new THREE.Mesh(opt.module, portModuleMat));
        place(new THREE.Mesh(opt.bail, portCageDarkMat));
        place(new THREE.Mesh(opt.face, portCavityMat));
      }

      const ledGeo = geoOf('led:small', () => new THREE.BoxGeometry(0.0011, 0.0011, 0.0009));
      const up = pt.link_status === 'up' || Boolean(pt.link);
      const lyBase = ph * 0.5 + 0.0012;
      for (const [dx, mat] of [
        [-pw * 0.3, up ? ledOnMat : ledOffMat],
        [pw * 0.3, up ? ledAmberMat : ledOffMat],
      ] as Array<[number, THREE.Material]>) {
        const led = new THREE.Mesh(ledGeo, mat);
        led.position.set(px + dx * cosR - lyBase * sinR, py + dx * sinR + lyBase * cosR, rearFace - 0.0007);
        if (rotZ) led.rotation.z = rotZ;
        model.group.add(led);
      }

      const pickBox = new THREE.Mesh(geoOf('port:pick', () => new THREE.BoxGeometry(1, 1, 1)), pickMat);
      pickBox.scale.set(pickW, pickH, 0.025);
      pickBox.position.set(px, py, mouthZ);
      if (rotZ) pickBox.rotation.z = rotZ;
      pickBox.userData.portId = pt.id;
      pickBox.userData.portDims = { w: pw * 1.06, h: ph * 1.06, d: PORT_VISIBLE_DEPTH + 0.004 };
      model.group.add(pickBox);
      pickMeshes.push(pickBox);
      pickById.set(pt.id, pickBox);
      portById.set(pt.id, pt);
      cardBoxByPortId.set(pt.id, cardBox);
    };

    if (isSwitch) {
      const sw = layoutSwitchPorts(ports, H, uCount);
      // 左侧 MGMT 带外管理口
      if (sw.mgmtPorts.length > 0) {
        const mpt = sw.mgmtPorts[0];
        const pd = portMetrics(mpt.kind);
        const mgmtBox = {
          cx: sw.mgmtCenterX,
          cy: 0,
          w: pd.w + 0.006,
          h: pd.h + 0.006,
          d: PORT_VISIBLE_DEPTH + 0.0045,
          rotZ: 0,
        };
        renderSinglePort(
          mpt,
          sw.mgmtCenterX,
          0,
          1,
          pd.w,
          pd.h,
          pd.w * 1.25,
          pd.h * 1.5,
          0,
          mgmtBox
        );
      }
      // 业务端口分段（左→右）
      for (const g of sw.groups) {
        const bracket = new THREE.Mesh(
          geoOf(`bracket:${g.bracketW.toFixed(4)}:${g.bracketH.toFixed(4)}:${g.portSpanW.toFixed(4)}:${g.portSpanH.toFixed(4)}`, () =>
            bracketGeometry(g.bracketW, g.bracketH, g.portSpanW + 0.0008, g.portSpanH + 0.0008)
          ),
          plateMat
        );
        bracket.position.set(g.centerX, g.centerY, rearFace - 0.0004);
        model.group.add(bracket);

        const cardBox = {
          cx: g.centerX,
          cy: g.centerY,
          w: g.bracketW + 0.003,
          h: g.bracketH + 0.0025,
          d: PORT_VISIBLE_DEPTH + 0.0045,
          rotZ: 0,
        };
        const groupW = g.pitch * g.cols;
        const leftStart = g.centerX + groupW / 2;
        g.ports.forEach((pt, idx) => {
          const subRow = idx % g.rows;
          const col = Math.floor(idx / g.rows);
          const px = leftStart - g.pitch * (col + 0.5);
          const py = g.centerY + ((g.rows - 1) / 2 - subRow) * g.vStep;
          renderSinglePort(
            pt,
            px,
            py,
            g.w / portMetrics(g.ports[0].kind).w,
            g.w,
            g.h,
            g.pitch * 0.98,
            Math.max(g.vStep * 0.92, g.h * 1.5),
            0,
            cardBox
          );
        });
      }
    } else if (rearLayout && serverSlotInfo) {
      for (const [slotId, sPorts] of serverSlotInfo.bySlot) {
        const slotSpec = findRearSlot(rearLayout, slotId);
        if (!slotSpec) continue;
        const sorted = [...sPorts].sort((a, b) => (a.seq || 0) - (b.seq || 0) || a.id - b.id);
        const slotCX = -slotSpec.x * W;
        const slotCY = slotSpec.y * H;
        const slotW = slotSpec.w * W;
        const slotH = slotSpec.h * H;
        const isVert = slotSpec.orientation === 'vertical';
        const rotZ = isVert ? Math.PI / 2 : 0;
        const frameW = (isVert ? slotH : slotW) - 0.004;
        const frameH = (isVert ? slotW : slotH) - 0.003;

        let maxNatW = 0;
        let maxNatH = 0;
        for (const sp of sorted) {
          const m = portMetrics(sp.kind);
          if (m.w > maxNatW) maxNatW = m.w;
          if (m.h > maxNatH) maxNatH = m.h;
        }
        let rows = 1;
        let cols = sorted.length;
        if (cols * maxNatW * PITCH_K > frameW && maxNatH * 2.5 <= frameH) {
          rows = 2;
          cols = Math.ceil(sorted.length / 2);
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
          plateMat
        );
        bracket.position.set(slotCX, slotCY, rearFace - 0.0004);
        if (rotZ) bracket.rotation.z = rotZ;
        model.group.add(bracket);

        const cardBox = {
          cx: slotCX,
          cy: slotCY,
          w: bracketW + 0.003,
          h: bracketH + 0.0025,
          d: PORT_VISIBLE_DEPTH + 0.0045,
          rotZ,
        };

        const cosR = Math.cos(rotZ);
        const sinR = Math.sin(rotZ);
        sorted.forEach((pt, idx) => {
          const subRow = Math.floor(idx / cols);
          const col = idx % cols;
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
            rotZ,
            cardBox
          );
        });
      }
    }

    syncHighlights(activeIdRef.current, activeCardIdsRef.current);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const hitPort = (e: PointerEvent | MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickMeshes, false);
      if (!hits.length) return null;
      const pid = hits[0].object.userData.portId as number;
      return portById.get(pid) || null;
    };

    const onMove = (e: PointerEvent) => {
      const pt = hitPort(e);
      if (pt) {
        const rect = renderer.domElement.getBoundingClientRect();
        renderer.domElement.style.cursor = 'pointer';
        setHoveredPort({ port: pt, x: e.clientX - rect.left, y: e.clientY - rect.top });
        syncHighlights(pt.id, activeCardIdsRef.current);
      } else {
        renderer.domElement.style.cursor = 'default';
        setHoveredPort(null);
        syncHighlights(activeIdRef.current, activeCardIdsRef.current);
      }
    };
    const onClick = (e: MouseEvent) => {
      const pt = hitPort(e);
      if (pt) onSelectRef.current?.(pt);
    };
    const onLeave = () => {
      setHoveredPort(null);
      syncHighlights(activeIdRef.current, activeCardIdsRef.current);
    };

    renderer.domElement.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('click', onClick);
    renderer.domElement.addEventListener('pointerleave', onLeave);

    const ro = new ResizeObserver(() => {
      const nw = container.clientWidth;
      const nh = container.clientHeight;
      if (!nw || !nh) return;
      renderer.setSize(nw, nh);
      fitRearView(nw, nh);
      renderNow();
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('click', onClick);
      renderer.domElement.removeEventListener('pointerleave', onLeave);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneSig, light]);

  return (
    <div className="mt-2 rounded border border-slate-800 bg-slate-950/60 overflow-hidden">
      <div className="flex items-center justify-between px-2.5 py-1.5 border-b border-slate-800/80 text-[11px]">
        <span className="text-slate-300 font-medium">
          3D 面板预览
          <span className="text-[10px] text-slate-500 ml-1.5">
            {isSwitch ? '1U 交换机（左侧 Console / MGMT）' : rearLayout?.label || ''}
          </span>
        </span>
      </div>
      <div className={`relative w-full ${isSwitch ? 'h-28' : uCount >= 4 ? 'h-56' : 'h-36'}`}>
        {webglFailed ? (
          <div className="h-full flex items-center justify-center text-[11px] text-slate-500">
            WebGL 不可用，无法渲染 3D 预览
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
        {hoveredPort && (
          <div
            className="pointer-events-none absolute z-10 px-2 py-1 rounded bg-slate-900/95 border border-sky-500/50 text-[10px] text-slate-100 shadow-lg whitespace-nowrap"
            style={{
              left: Math.min(hoveredPort.x + 10, 260),
              top: Math.max(6, hoveredPort.y - 28),
            }}
          >
            <span className="font-mono font-semibold text-sky-300">{hoveredPort.port.name}</span>
            {hoveredPort.port.slot && (
              <span className="ml-1.5 text-slate-400">[{hoveredPort.port.slot}]</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
