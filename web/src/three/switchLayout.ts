import { portMetrics } from './ports';

export interface SwitchPortGroupLayout<T> {
  key: string;
  ports: T[];
  rows: number;
  cols: number;
  w: number;
  h: number;
  pitch: number;
  vStep: number;
  centerX: number; // 设备局部 X 坐标（背面正视：+X 在左，-X 在右）
  centerY: number;
  bracketW: number;
  bracketH: number;
  portSpanW: number;
  portSpanH: number;
}

export interface SwitchPortsLayout<T> {
  mgmtPorts: T[];
  mgmtCenterX: number; // 左侧 MGMT 管理口位置
  groups: SwitchPortGroupLayout<T>[];
}

export function switchCardKey(name: string, adapter?: string): string {
  const n = name || '';
  let m = n.match(/^(.*?)f\d+np\d+$/);
  if (m) return m[1];
  m = n.match(/^(.*?)f\d+$/);
  if (m) return m[1];
  m = n.match(/^(.*)_\d+$/);
  if (m) return m[1];
  m = n.match(/^(.*?)\d+$/);
  if (m && m[1]) return m[1];
  return adapter || n || 'port';
}

/**
 * 1U 交换机背面端口布局（从左到右）：
 * - 左侧固定留出 Console + MGMT 带外管理区（x ∈ [+0.175, +0.236]）
 * - 其余宽度（x ∈ [-0.233, +0.168]，宽 0.401m）按电/光口分组紧排（1~2 行）
 */
export function layoutSwitchPorts<
  T extends { id: number; name: string; kind: string; speed_mbps: number; seq: number; adapter?: string; slot?: string }
>(ports: T[], devH: number, uCount = 1): SwitchPortsLayout<T> {
  const mgmtPorts: T[] = [];
  const bizPorts: T[] = [];

  for (const pt of ports) {
    const isMgmt = pt.slot === 'MGMT' || pt.name.trim().toUpperCase() === 'MGMT';
    if (isMgmt) mgmtPorts.push(pt);
    else bizPorts.push(pt);
  }
  mgmtPorts.sort((a, b) => a.seq - b.seq || a.id - b.id);

  // MGMT 放在左侧管理区右半位（Console 在其左侧 +0.222）
  const mgmtCenterX = 0.194;

  if (bizPorts.length === 0) {
    return { mgmtPorts, mgmtCenterX, groups: [] };
  }

  // 按 seq 顺序按物理封装形态（RJ45 电口 / SFP 系列光口 / QSFP 高速光口 / FC LC）划分连续分区，
  // 同一光口排内即使混插 10G/25G 或零星 1G 电口模块，也保持物理槽位连续不拆组
  bizPorts.sort((a, b) => a.seq - b.seq || a.id - b.id);

  const formFactorOf = (kind: string): string => {
    switch (kind) {
      case 'rj45':
        return 'rj45';
      case 'sfp':
      case 'sfp_plus':
      case 'sfp28':
        return 'sfp';
      case 'qsfp':
      case 'qsfp28':
      case 'qsfp_dd':
        return 'qsfp';
      case 'lc':
      case 'fc':
        return 'lc';
      default:
        return kind || 'other';
    }
  };

  interface PortRun {
    cardKey: string;
    kind: string;
    formFactor: string;
    key: string;
    ports: T[];
  }
  const runs: PortRun[] = [];
  for (const pt of bizPorts) {
    const cardKey = switchCardKey(pt.name, pt.adapter);
    const ff = formFactorOf(pt.kind);
    const key = `${cardKey}#${ff}`;
    const prev = runs[runs.length - 1];
    if (prev && prev.key === key) {
      prev.ports.push(pt);
    } else {
      runs.push({ cardKey, kind: pt.kind, formFactor: ff, key, ports: [pt] });
    }
  }

  // 合并被两侧同形态分区夹住的零星异形态口（<=3 口，如万兆光口排内插了千兆电口模块），避免拆出乱序分组
  const mergedRuns: PortRun[] = [];
  for (let i = 0; i < runs.length; i++) {
    const cur = runs[i];
    const prev = mergedRuns[mergedRuns.length - 1];
    const next = runs[i + 1];
    if (
      prev &&
      next &&
      cur.ports.length <= 3 &&
      prev.cardKey === cur.cardKey &&
      prev.key === next.key
    ) {
      prev.ports.push(...cur.ports, ...next.ports);
      i += 1;
    } else if (prev && prev.key === cur.key) {
      prev.ports.push(...cur.ports);
    } else {
      mergedRuns.push({ ...cur, ports: [...cur.ports] });
    }
  }

  const groupList = mergedRuns.map((run) => {
    run.ports.sort((a, b) => a.seq - b.seq || a.id - b.id);
    return {
      key: `${run.key}@${run.ports[0].seq}`,
      ports: run.ports,
      size: portMetrics(run.kind),
      minSeq: run.ports[0].seq || 0,
      firstId: run.ports[0].id || 0,
    };
  });

  const PITCH_K = 1.12;
  const maxPortRows = uCount >= 4 ? 4 : 2;
  const laneH = devH;
  const usableLeft = 0.165; // +X 在观察者左侧，紧挨 MGMT 管理区右侧
  const usableRight = -0.233; // -X 在观察者右侧
  const usableW = usableLeft - usableRight; // 0.398m

  const metrics = groupList.map((g) => {
    const vStep = g.size.h * 1.55;
    const rowsFit = Math.max(1, Math.min(maxPortRows, Math.floor((laneH - g.size.h * 0.3) / vStep)));
    // 交换机常规采用双行上下对排（1在上、2在下），>=2 口且高度允许时默认按 2 行排布
    const initRows = g.ports.length >= 2 && rowsFit >= 2 ? 2 : 1;
    return {
      ...g,
      rows: initRows,
      rowsFit,
      cols: Math.ceil(g.ports.length / initRows),
      vStep,
      pitch: g.size.w * PITCH_K,
    };
  });

  const widthOf = (m: { cols: number; pitch: number }) => m.cols * m.pitch;
  const groupGap = 0.008;
  const totalWidth = () =>
    metrics.reduce((sum, m) => sum + widthOf(m), 0) + groupGap * Math.max(0, metrics.length - 1);

  while (totalWidth() > usableW) {
    const cand = metrics.reduce(
      (a, b) => (b.rows < b.rowsFit && widthOf(b) > widthOf(a) ? b : a),
      metrics[0]
    );
    if (!cand || cand.rows >= cand.rowsFit) break;
    cand.rows += 1;
    cand.cols = Math.ceil(cand.ports.length / cand.rows);
  }

  const fit = Math.min(1, usableW / Math.max(totalWidth(), 0.001));
  const laneWidth =
    metrics.reduce((sum, m) => sum + widthOf(m) * fit, 0) +
    groupGap * Math.max(0, metrics.length - 1);

  // 业务口在右侧区域居中，从左（+X）向右（-X）依次排开
  const zoneCenterX = (usableLeft + usableRight) / 2;
  let cursorLeft = zoneCenterX + laneWidth / 2;

  const groups: SwitchPortGroupLayout<T>[] = metrics.map((m) => {
    const w = m.size.w * fit;
    const h = m.size.h * fit;
    const vStep = Math.min(m.vStep * fit, laneH / Math.max(m.rows, 1));
    const pitch = w * PITCH_K;
    const groupW = pitch * m.cols;
    const centerX = cursorLeft - groupW / 2;
    const portSpanW = Math.max(w, groupW - (pitch - w));
    const portSpanH = Math.max(h, (m.rows - 1) * vStep + h);
    const bracketW = portSpanW + 0.0048;
    const bracketH = Math.min(devH - 0.002, portSpanH + 0.0048);

    cursorLeft -= groupW + groupGap;
    return {
      key: m.key,
      ports: m.ports,
      rows: m.rows,
      cols: m.cols,
      w,
      h,
      pitch,
      vStep,
      centerX,
      centerY: 0,
      bracketW,
      bracketH,
      portSpanW,
      portSpanH,
    };
  });

  return { mgmtPorts, mgmtCenterX, groups };
}
