import { Device } from '../types';

export type RearSlotKind = 'lom' | 'ocp' | 'pcie' | 'bmc';
export type RearSlotOrientation = 'horizontal' | 'vertical';
export type RearDeviceType = 'server' | 'storage';

/**
 * 背面归一化坐标（从机柜背面正视设备，面向机柜前方）：
 * - x ∈ [-0.5, +0.5]：-0.5 为观察者左侧，+0.5 为观察者右侧
 * - y ∈ [-0.5, +0.5]：+0.5 为设备上沿，-0.5 为设备下沿
 * - 映射回设备局部坐标（设备正面 +Z、背面 -Z）：localX = -x * W, localY = y * H
 */
export interface RearSlotSpec {
  id: string;
  label: string;
  shortLabel: string;
  kind: RearSlotKind;
  x: number;
  y: number;
  w: number;
  h: number;
  orientation: RearSlotOrientation;
  riserGroup: string;
}

export interface RearModuleBox {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 视觉渲染变体（如电源风扇上下朝向、蜂窝风扇抽屉、控制器 USB/LED 块等） */
  variant?: string;
}

export interface ServerRearLayout {
  id: string;
  label: string;
  description: string;
  deviceType?: RearDeviceType;
  psus: RearModuleBox[];
  diskBays: RearModuleBox[];
  fanModules?: RearModuleBox[];
  ioBlocks: RearModuleBox[];
  slots: RearSlotSpec[];
}

/**
 * 标准三等分 2U 背板模板：
 * - 左 1/3：4 层（上 3 个 PCIe 槽 + 最下方左侧 USB/VGA 与右侧 BMC 管理网口）
 * - 中 1/3：4 层（4 个 PCIe 槽）
 * - 右 1/3：上半部分 2×2 四块系统盘（左右两列，每列上下两块），下半部分 2 个电源模块
 */
function makeThreeColumn2ULayout(id: string, label: string): ServerRearLayout {
  return {
    id,
    label,
    description: '三等分 2U 背板 · 左 3 PCIe+USB/BMC网口 · 中 4 PCIe · 右上 2×2 系统盘 / 右下双电源',
    psus: [
      { id: 'PSU1', label: 'PSU 1', x: 0.248, y: -0.235, w: 0.142, h: 0.42 },
      { id: 'PSU2', label: 'PSU 2', x: 0.402, y: -0.235, w: 0.142, h: 0.42 },
    ],
    diskBays: [
      // 左列上下两块系统盘
      { id: 'DISK1', label: '系统盘1', x: 0.248, y: 0.34, w: 0.142, h: 0.2 },
      { id: 'DISK2', label: '系统盘2', x: 0.248, y: 0.125, w: 0.142, h: 0.2 },
      // 右列上下两块系统盘
      { id: 'DISK3', label: '系统盘3', x: 0.402, y: 0.34, w: 0.142, h: 0.2 },
      { id: 'DISK4', label: '系统盘4', x: 0.402, y: 0.125, w: 0.142, h: 0.2 },
    ],
    ioBlocks: [
      { id: 'IO', label: 'USB / VGA', x: -0.398, y: -0.345, w: 0.148, h: 0.205 },
    ],
    slots: [
      // 左 1/3（上 3 槽）
      { id: 'R1-S1', label: '左区 槽1 (R1-S1)', shortLabel: 'R1-S1', kind: 'pcie', x: -0.325, y: 0.345, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '左区 PCIe' },
      { id: 'R1-S2', label: '左区 槽2 (R1-S2)', shortLabel: 'R1-S2', kind: 'pcie', x: -0.325, y: 0.115, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '左区 PCIe' },
      { id: 'R1-S3', label: '左区 槽3 (R1-S3)', shortLabel: 'R1-S3', kind: 'pcie', x: -0.325, y: -0.115, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '左区 PCIe' },
      // 左下角专用 BMC 管理网口槽位
      { id: 'BMC', label: 'BMC 管理网口 (左下)', shortLabel: 'BMC', kind: 'bmc', x: -0.249, y: -0.345, w: 0.144, h: 0.205, orientation: 'horizontal', riserGroup: '带外管理' },
      // 中 1/3（4 槽）
      { id: 'R2-S1', label: '中区 槽1 (R2-S1)', shortLabel: 'R2-S1', kind: 'pcie', x: 0.0, y: 0.345, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '中区 PCIe' },
      { id: 'R2-S2', label: '中区 槽2 (R2-S2)', shortLabel: 'R2-S2', kind: 'pcie', x: 0.0, y: 0.115, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '中区 PCIe' },
      { id: 'R2-S3', label: '中区 槽3 (R2-S3)', shortLabel: 'R2-S3', kind: 'pcie', x: 0.0, y: -0.115, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '中区 PCIe' },
      { id: 'R2-S4', label: '中区 槽4 (R2-S4)', shortLabel: 'R2-S4', kind: 'ocp', x: 0.0, y: -0.345, w: 0.295, h: 0.205, orientation: 'horizontal', riserGroup: '中区 PCIe' },
    ],
  };
}

export const SERVER_REAR_LAYOUTS: Record<string, ServerRearLayout> = {
  inspur_m5: makeThreeColumn2ULayout('inspur_m5', '浪潮 NF5280M5 (2U 三分)'),
  inspur_m6: makeThreeColumn2ULayout('inspur_m6', '浪潮 NF5280M6 (2U 三分)'),
  hygon: makeThreeColumn2ULayout('hygon', '海光 / 中科可控 (2U)'),
  xfusion: makeThreeColumn2ULayout('xfusion', '超聚变 2288H (2U)'),
  netrix: makeThreeColumn2ULayout('netrix', '宁畅 R620 (2U)'),
  huawei_kunpeng: makeThreeColumn2ULayout('huawei_kunpeng', '华为鲲鹏 TaiShan (2U)'),
  phytium: makeThreeColumn2ULayout('phytium', '飞腾 / 通用 (2U)'),
};

/** 宏杉双控 SAN 下控（B 控）相对上控（A 控）呈 180° 中心对称倒置 */
function mirrorStorageSlotToB(slot: RearSlotSpec): RearSlotSpec {
  const suffix = slot.id.replace(/^A-/, '');
  const id = `B-${suffix}`;
  return {
    ...slot,
    id,
    shortLabel: id,
    label: slot.label.replace('SP-1', 'SP-2').replace('A-', 'B-'),
    x: -slot.x,
    y: -slot.y,
    riserGroup: slot.riserGroup.replace('SP-1', 'SP-2'),
  };
}

function mirrorStorageBoxToB(box: RearModuleBox): RearModuleBox {
  const suffix = box.id.replace(/^A-/, '');
  return {
    ...box,
    id: `B-${suffix}`,
    label: box.label.replace('SP-1', 'SP-2'),
    x: -box.x,
    y: -box.y,
    variant: box.variant ? `${box.variant}_b` : undefined,
  };
}

function makeMacroSanMs5520G2Layout(id: string, label: string, description: string): ServerRearLayout {
  const ctrlAIo: RearModuleBox[] = [
    { id: 'A-USB', label: 'SP-1 USB', x: 0.095, y: 0.242, w: 0.036, h: 0.095, variant: 'san_usb' },
    { id: 'A-LED', label: 'SP-1 状态指示', x: 0.415, y: 0.325, w: 0.072, h: 0.23, variant: 'san_ctrl_leds' },
  ];
  const ctrlASlots: RearSlotSpec[] = [
    { id: 'A-S1', label: 'SP-1 槽位 1 (A-S1)', shortLabel: 'A-S1', kind: 'pcie', x: -0.285, y: 0.335, w: 0.145, h: 0.23, orientation: 'horizontal', riserGroup: 'SP-1 IO 槽' },
    { id: 'A-S2', label: 'SP-1 槽位 2 (A-S2)', shortLabel: 'A-S2', kind: 'pcie', x: -0.132, y: 0.335, w: 0.145, h: 0.23, orientation: 'horizontal', riserGroup: 'SP-1 IO 槽' },
    { id: 'A-S3', label: 'SP-1 槽位 3 (A-S3)', shortLabel: 'A-S3', kind: 'pcie', x: 0.025, y: 0.375, w: 0.155, h: 0.15, orientation: 'horizontal', riserGroup: 'SP-1 IO 槽' },
    { id: 'A-ONBOARD', label: 'SP-1 板载电口', shortLabel: 'A-ETH', kind: 'lom', x: -0.015, y: 0.242, w: 0.074, h: 0.1, orientation: 'horizontal', riserGroup: 'SP-1 板载' },
    { id: 'A-MGMT', label: 'SP-1 MGMT 管理口', shortLabel: 'A-MGMT', kind: 'bmc', x: 0.052, y: 0.242, w: 0.042, h: 0.1, orientation: 'horizontal', riserGroup: 'SP-1 管理' },
    { id: 'A-SAS', label: 'SP-1 扩展 SAS/QSFP', shortLabel: 'A-SAS', kind: 'ocp', x: 0.168, y: 0.325, w: 0.095, h: 0.22, orientation: 'horizontal', riserGroup: 'SP-1 级联' },
    { id: 'A-OPT', label: 'SP-1 板载光口', shortLabel: 'A-OPT', kind: 'lom', x: 0.30, y: 0.345, w: 0.105, h: 0.14, orientation: 'horizontal', riserGroup: 'SP-1 板载' },
  ];
  return {
    id,
    label,
    description,
    deviceType: 'storage',
    psus: [
      { id: 'PSU1', label: '左上电源 PSU 1', x: -0.422, y: 0.235, w: 0.104, h: 0.445, variant: 'psu_fan_top' },
      { id: 'PSU2', label: '右下电源 PSU 2', x: 0.422, y: -0.235, w: 0.104, h: 0.445, variant: 'psu_fan_bottom' },
    ],
    diskBays: [],
    fanModules: [
      { id: 'FAN1', label: '上 BBU / 风扇抽屉', x: 0.056, y: 0.09, w: 0.835, h: 0.158, variant: 'fan_h_bbu_v2_left' },
      { id: 'FAN2', label: '下 BBU / 风扇抽屉', x: -0.056, y: -0.09, w: 0.835, h: 0.158, variant: 'fan_h_bbu_v2_right' },
    ],
    ioBlocks: [...ctrlAIo, ...ctrlAIo.map(mirrorStorageBoxToB)],
    slots: [...ctrlASlots, ...ctrlASlots.map(mirrorStorageSlotToB)],
  };
}

function makeMacroSanMs2500G216ALayout(): ServerRearLayout {
  const ctrlAIo: RearModuleBox[] = [
    { id: 'A-HDL', label: 'SP-1 拉手预留区', x: -0.305, y: 0.325, w: 0.10, h: 0.23, variant: 'san_ctrl_blank' },
    { id: 'A-USB', label: 'SP-1 USB', x: 0.248, y: 0.258, w: 0.048, h: 0.09, variant: 'san_usb' },
    { id: 'A-LED', label: 'SP-1 状态指示', x: 0.426, y: 0.325, w: 0.072, h: 0.23, variant: 'san_ctrl_leds' },
  ];
  const ctrlASlots: RearSlotSpec[] = [
    { id: 'A-S1', label: 'SP-1 扩展槽 1 (A-S1)', shortLabel: 'A-S1', kind: 'pcie', x: -0.132, y: 0.325, w: 0.215, h: 0.23, orientation: 'horizontal', riserGroup: 'SP-1 扩展' },
    { id: 'A-SAS', label: 'SP-1 SAS 级联口', shortLabel: 'A-SAS', kind: 'ocp', x: 0.024, y: 0.325, w: 0.062, h: 0.23, orientation: 'vertical', riserGroup: 'SP-1 级联' },
    { id: 'A-ONBOARD', label: 'SP-1 6×RJ45 业务口', shortLabel: 'A-ETH', kind: 'lom', x: 0.140, y: 0.325, w: 0.145, h: 0.23, orientation: 'horizontal', riserGroup: 'SP-1 板载' },
    { id: 'A-MGMT', label: 'SP-1 MGMT 管理口', shortLabel: 'A-MGMT', kind: 'bmc', x: 0.248, y: 0.372, w: 0.054, h: 0.115, orientation: 'horizontal', riserGroup: 'SP-1 管理' },
    { id: 'A-OPT', label: 'SP-1 2×SFP+ 光口', shortLabel: 'A-OPT', kind: 'lom', x: 0.338, y: 0.358, w: 0.096, h: 0.135, orientation: 'horizontal', riserGroup: 'SP-1 板载' },
  ];
  return {
    id: 'macrosan_ms2500g2_16a',
    label: '宏杉 MS2500G2-16A (4U SAN)',
    description: '4U 双控对称 SAN · 左/右对角电源 · 中间双横向 BBU/风扇抽屉 · 每控 6电口+2光口+MGMT+SAS+扩展槽',
    deviceType: 'storage',
    psus: [
      { id: 'PSU1', label: '左上电源 PSU 1', x: -0.422, y: 0.235, w: 0.104, h: 0.445, variant: 'psu_grid_bottom' },
      { id: 'PSU2', label: '右下电源 PSU 2', x: 0.422, y: -0.235, w: 0.104, h: 0.445, variant: 'psu_grid_top' },
    ],
    diskBays: [],
    fanModules: [
      { id: 'FAN1', label: '上 BBU / 风扇抽屉', x: 0.056, y: 0.09, w: 0.835, h: 0.158, variant: 'fan_h_bbu_left' },
      { id: 'FAN2', label: '下 BBU / 风扇抽屉', x: -0.056, y: -0.09, w: 0.835, h: 0.158, variant: 'fan_h_bbu_right' },
    ],
    ioBlocks: [...ctrlAIo, ...ctrlAIo.map(mirrorStorageBoxToB)],
    slots: [...ctrlASlots, ...ctrlASlots.map(mirrorStorageSlotToB)],
  };
}

function makeMacroSanMs5520G3Layout(): ServerRearLayout {
  const ctrlAIo: RearModuleBox[] = [
    { id: 'A-USB', label: 'SP-1 USB', x: 0.154, y: 0.355, w: 0.032, h: 0.155, variant: 'san_usb' },
    { id: 'A-LED', label: 'SP-1 状态指示', x: 0.215, y: 0.145, w: 0.125, h: 0.18, variant: 'san_ctrl_leds' },
  ];
  const ctrlASlots: RearSlotSpec[] = [
    { id: 'A-S1', label: 'SP-1 槽位 1 / 互联 (A-S1)', shortLabel: 'A-S1', kind: 'pcie', x: -0.178, y: 0.145, w: 0.195, h: 0.195, orientation: 'horizontal', riserGroup: 'SP-1 IO 槽' },
    { id: 'A-S2', label: 'SP-1 上层槽 2 (A-S2)', shortLabel: 'A-S2', kind: 'pcie', x: 0.035, y: 0.355, w: 0.175, h: 0.195, orientation: 'horizontal', riserGroup: 'SP-1 IO 槽' },
    { id: 'A-S3', label: 'SP-1 下层槽 3 (A-S3)', shortLabel: 'A-S3', kind: 'pcie', x: 0.035, y: 0.145, w: 0.175, h: 0.195, orientation: 'horizontal', riserGroup: 'SP-1 IO 槽' },
    { id: 'A-MGMT', label: 'SP-1 MGMT 管理口', shortLabel: 'A-MGMT', kind: 'bmc', x: 0.205, y: 0.355, w: 0.056, h: 0.165, orientation: 'horizontal', riserGroup: 'SP-1 管理' },
  ];
  return {
    id: 'macrosan_ms5520g3',
    label: '宏杉 MS5520G3 (2U SAN)',
    description: '2U 双控对称 SAN · 两侧立式电源+竖向风扇 · 中间上下双控各 3×4 口扩展槽 + MGMT',
    deviceType: 'storage',
    psus: [
      { id: 'PSU1', label: '左电源 PSU 1', x: -0.425, y: 0.0, w: 0.095, h: 0.92, variant: 'psu_fan_top' },
      { id: 'PSU2', label: '右电源 PSU 2', x: 0.425, y: 0.0, w: 0.095, h: 0.92, variant: 'psu_fan_bottom' },
    ],
    diskBays: [],
    fanModules: [
      { id: 'FAN1', label: '左侧竖向风扇模块', x: -0.335, y: 0.0, w: 0.075, h: 0.92, variant: 'fan_v_narrow_left' },
      { id: 'FAN2', label: '右侧竖向风扇模块', x: 0.335, y: 0.0, w: 0.075, h: 0.92, variant: 'fan_v_narrow_right' },
    ],
    ioBlocks: [...ctrlAIo, ...ctrlAIo.map(mirrorStorageBoxToB)],
    slots: [...ctrlASlots, ...ctrlASlots.map(mirrorStorageSlotToB)],
  };
}

function makeMacroSanMs2500G212ELayout(): ServerRearLayout {
  const ctrlAIo: RearModuleBox[] = [
    { id: 'A-USB', label: 'SP-1 USB', x: 0.088, y: 0.295, w: 0.030, h: 0.19, variant: 'san_usb' },
    { id: 'A-LED', label: 'SP-1 状态指示', x: 0.218, y: 0.245, w: 0.048, h: 0.38, variant: 'san_ctrl_leds' },
  ];
  const ctrlASlots: RearSlotSpec[] = [
    { id: 'A-S1', label: 'SP-1 扩展槽 (A-S1)', shortLabel: 'A-S1', kind: 'pcie', x: -0.145, y: 0.245, w: 0.195, h: 0.38, orientation: 'horizontal', riserGroup: 'SP-1 扩展' },
    { id: 'A-SAS', label: 'SP-1 竖向 SAS 口', shortLabel: 'A-SAS', kind: 'ocp', x: -0.015, y: 0.245, w: 0.052, h: 0.38, orientation: 'vertical', riserGroup: 'SP-1 级联' },
    { id: 'A-MGMT', label: 'SP-1 双层电口/MGMT', shortLabel: 'A-MGMT', kind: 'bmc', x: 0.042, y: 0.245, w: 0.054, h: 0.38, orientation: 'vertical', riserGroup: 'SP-1 管理' },
    { id: 'A-OPT', label: 'SP-1 2×SFP+ 光口', shortLabel: 'A-OPT', kind: 'lom', x: 0.148, y: 0.305, w: 0.080, h: 0.22, orientation: 'horizontal', riserGroup: 'SP-1 板载' },
  ];
  return {
    id: 'macrosan_ms2500g2_12e',
    label: '宏杉 MS2500G2-12E (2U SAN)',
    description: '2U 双控对称 SAN · 两侧电网电源+宽幅蜂窝风扇 · 中间上下双控各 1扩展槽+SAS+双电口+2光口',
    deviceType: 'storage',
    psus: [
      { id: 'PSU1', label: '左电源 PSU 1', x: -0.422, y: 0.0, w: 0.10, h: 0.92, variant: 'psu_grid_top' },
      { id: 'PSU2', label: '右电源 PSU 2', x: 0.422, y: 0.0, w: 0.10, h: 0.92, variant: 'psu_grid_bottom' },
    ],
    diskBays: [],
    fanModules: [
      { id: 'FAN1', label: '左侧宽幅风扇模块', x: -0.312, y: 0.0, w: 0.115, h: 0.92, variant: 'fan_v_wide_left' },
      { id: 'FAN2', label: '右侧宽幅风扇模块', x: 0.312, y: 0.0, w: 0.115, h: 0.92, variant: 'fan_v_wide_right' },
    ],
    ioBlocks: [...ctrlAIo, ...ctrlAIo.map(mirrorStorageBoxToB)],
    slots: [...ctrlASlots, ...ctrlASlots.map(mirrorStorageSlotToB)],
  };
}

export const STORAGE_REAR_LAYOUTS: Record<string, ServerRearLayout> = {
  macrosan_ms2500g2_16a: makeMacroSanMs2500G216ALayout(),
  macrosan_ms5520g2: makeMacroSanMs5520G2Layout(
    'macrosan_ms5520g2',
    '宏杉 MS5520G2 (4U SAN)',
    '4U 双控对称 SAN · 对角风扇电源 · 双 BBU 抽屉 · 每控 3×IO槽 + 2电口/MGMT + SAS + 2光口'
  ),
  macrosan_msbk55d: makeMacroSanMs5520G2Layout(
    'macrosan_msbk55d',
    '宏杉 MSBK55D (4U 备份 SAN)',
    '4U 双控对称备份一体机 · 与 MS5520G2 同构（空扩展槽位以黑色挡板展示）'
  ),
  macrosan_ms5520g3: makeMacroSanMs5520G3Layout(),
  macrosan_ms2500g2_12e: makeMacroSanMs2500G212ELayout(),
};

export const ALL_REAR_LAYOUTS: Record<string, ServerRearLayout> = {
  ...SERVER_REAR_LAYOUTS,
  ...STORAGE_REAR_LAYOUTS,
};

export const SERVER_REAR_LAYOUT_OPTIONS = Object.values(SERVER_REAR_LAYOUTS).map((l) => ({
  id: l.id,
  label: l.label,
  description: l.description,
}));

export const STORAGE_REAR_LAYOUT_OPTIONS = Object.values(STORAGE_REAR_LAYOUTS).map((l) => ({
  id: l.id,
  label: l.label,
  description: l.description,
}));

export const ALL_REAR_LAYOUT_OPTIONS = Object.values(ALL_REAR_LAYOUTS).map((l) => ({
  id: l.id,
  label: l.label,
  description: l.description,
}));

export function resolveServerRearLayout(
  dev?:
    | Pick<Device, 'type' | 'model' | 'u_height' | 'sub_brand' | 'vendor' | 'rear_layout'>
    | { type?: string; model?: string; u_height?: number; sub_brand?: string; vendor?: string; rear_layout?: string }
    | null
): ServerRearLayout {
  const override = (dev?.rear_layout || '').trim();
  if (override && ALL_REAR_LAYOUTS[override]) {
    return ALL_REAR_LAYOUTS[override];
  }
  const sb = (dev?.sub_brand || '').toLowerCase();
  const model = (dev?.model || '').toLowerCase();
  const isStorage = dev?.type === 'storage' || sb === 'san' || sb === 'nas' || sb.startsWith('macrosan') || model.includes('ms2500') || model.includes('ms5520') || model.includes('msbk55');

  if (isStorage) {
    if (sb && STORAGE_REAR_LAYOUTS[sb]) {
      return STORAGE_REAR_LAYOUTS[sb];
    }
    if (model.includes('5520g3')) return STORAGE_REAR_LAYOUTS.macrosan_ms5520g3;
    if (model.includes('5520g2')) return STORAGE_REAR_LAYOUTS.macrosan_ms5520g2;
    if (model.includes('bk55')) return STORAGE_REAR_LAYOUTS.macrosan_msbk55d;
    if (model.includes('2500')) {
      if (model.includes('12e') || (dev?.u_height && dev.u_height <= 2)) {
        return STORAGE_REAR_LAYOUTS.macrosan_ms2500g2_12e;
      }
      return STORAGE_REAR_LAYOUTS.macrosan_ms2500g2_16a;
    }
    if (dev?.u_height && dev.u_height <= 2) {
      return STORAGE_REAR_LAYOUTS.macrosan_ms5520g3;
    }
    return STORAGE_REAR_LAYOUTS.macrosan_ms5520g2;
  }

  if (sb && SERVER_REAR_LAYOUTS[sb]) {
    return SERVER_REAR_LAYOUTS[sb];
  }
  const v = (dev?.vendor || '').toLowerCase();
  if (v.includes('华为') || v.includes('鲲鹏') || v.includes('taishan') || v.includes('huawei')) {
    return SERVER_REAR_LAYOUTS.huawei_kunpeng;
  }
  if (v.includes('飞腾') || v.includes('phytium')) {
    return SERVER_REAR_LAYOUTS.phytium;
  }
  if (v.includes('海光') || v.includes('可控') || v.includes('hygon')) {
    return SERVER_REAR_LAYOUTS.hygon;
  }
  if (v.includes('宁畅') || v.includes('netrix')) {
    return SERVER_REAR_LAYOUTS.netrix;
  }
  if (v.includes('超聚变') || v.includes('xfusion')) {
    return SERVER_REAR_LAYOUTS.xfusion;
  }
  if (v.includes('浪潮') || v.includes('inspur')) {
    return SERVER_REAR_LAYOUTS.inspur_m6;
  }
  return SERVER_REAR_LAYOUTS.phytium;
}

export function findRearSlot(layout: ServerRearLayout, slotId?: string): RearSlotSpec | undefined {
  if (!slotId) return undefined;
  return layout.slots.find((s) => s.id === slotId);
}

/** 根据端口/网卡命名习惯给出建议物理卡槽（普通网卡不占用专用 BMC 槽位） */
export function suggestSlotForCard(
  layout: ServerRearLayout,
  nameOrAdapter: string,
  occupiedSlots: Set<string>
): string {
  const s = (nameOrAdapter || '').toLowerCase().trim();

  // SP-B（第 2 控制器）归一化端口名：sp2_* 前缀统一落入 B-* 槽位
  if (s.startsWith('sp2_')) {
    const subName = s.slice(4);
    const tryPickB = (candidates: string[]) => {
      for (const cid of candidates) {
        if (findRearSlot(layout, cid) && !occupiedSlots.has(cid)) return cid;
      }
      return '';
    };
    if (subName.startsWith('dcport')) {
      const picked = tryPickB(['B-S1', 'B-SAS', 'B-S2']);
      if (picked) return picked;
    }
    if (subName.includes('mgmt') || subName === 'bmc') {
      const picked = tryPickB(['B-MGMT', 'B-ONBOARD']);
      if (picked) return picked;
    }
    const picked = tryPickB(['B-S1', 'B-S2', 'B-S3', 'B-ONBOARD', 'B-OPT', 'B-SAS']);
    if (picked) return picked;
  }

  // 宏杉 SAN 端口/网卡命名：eth_<ctrl>_<slot>_<port>、dcport*、eth_<ctrl>_0_mgmt/onboard/opt
  const sanMatch = s.match(/^eth_([12])_(\d+)(?:_([a-z0-9]+))?$/i);
  if (sanMatch) {
    const ctrl = sanMatch[1] === '2' ? 'B' : 'A';
    const slotNum = Number(sanMatch[2]);
    const sub = sanMatch[3] || '';
    const tryPick = (candidates: string[]) => {
      for (const cid of candidates) {
        if (findRearSlot(layout, cid) && !occupiedSlots.has(cid)) return cid;
      }
      return '';
    };
    if (slotNum === 0) {
      if (sub === 'mgmt' || sub === '0') {
        const picked = tryPick([`${ctrl}-MGMT`, `${ctrl}-ONBOARD`]);
        if (picked) return picked;
      } else if (sub === 'opt') {
        const picked = tryPick([`${ctrl}-OPT`, `${ctrl}-ONBOARD`, `${ctrl}-S1`]);
        if (picked) return picked;
      } else {
        const picked = tryPick([`${ctrl}-ONBOARD`, `${ctrl}-MGMT`, `${ctrl}-OPT`]);
        if (picked) return picked;
      }
    } else {
      const picked = tryPick([`${ctrl}-S${slotNum}`, `${ctrl}-S1`, `${ctrl}-S2`, `${ctrl}-S3`]);
      if (picked) return picked;
    }
  }
  if (s.startsWith('dcport')) {
    const picked = ['A-S1', 'A-SAS', 'B-S1', 'B-SAS'].find(
      (cid) => findRearSlot(layout, cid) && !occupiedSlots.has(cid)
    );
    if (picked) return picked;
  }

  const isBmc =
    s === 'bmc' ||
    s.includes('bmc') ||
    s.includes('ipmi') ||
    s.includes('idrac') ||
    s.includes('ilo') ||
    s.includes('mgmt');
  if (isBmc) {
    const bmcSlot = layout.slots.find((sl) => sl.kind === 'bmc' && !occupiedSlots.has(sl.id));
    if (bmcSlot) return bmcSlot.id;
  }

  const nonBmc = layout.slots.filter((sl) => sl.kind !== 'bmc');
  const isOnboard =
    s.startsWith('eno') ||
    s.startsWith('em') ||
    s.startsWith('ge') ||
    s.includes('lom') ||
    s.includes('ocp') ||
    s.includes('板载');

  if (isOnboard) {
    const onboard = nonBmc.find(
      (sl) => (sl.kind === 'lom' || sl.kind === 'ocp') && !occupiedSlots.has(sl.id)
    );
    if (onboard) return onboard.id;
  }
  const freePcie = nonBmc.find((sl) => sl.kind === 'pcie' && !occupiedSlots.has(sl.id));
  if (freePcie) return freePcie.id;
  const anyFree = nonBmc.find((sl) => !occupiedSlots.has(sl.id));
  return anyFree ? anyFree.id : nonBmc[0]?.id || '';
}

export function cardBaseName(name: string, adapter?: string): string {
  const n = name || '';
  let m = n.match(/^(.*?s\d+)f\d+(np\d+)?$/i);
  if (m) return m[1];
  m = n.match(/^(.*?)f\d+(np\d+)?$/i);
  if (m) return m[1];
  m = n.match(/^(eth_\d+_\d+)_\d+$/i);
  if (m) return m[1];
  m = n.match(/^([A-Za-z0-9_+\u4e00-\u9fa5-]+?)\d+$/);
  if (m && m[1]) return m[1];
  return adapter || n || 'NIC';
}

function slotGroupKeyForPort<
  T extends { name: string; kind: string; adapter?: string }
>(layout: ServerRearLayout, pt: T): string {
  if (layout.deviceType === 'storage') {
    const n = (pt.name || '').trim();
    const isSp2 = /^sp2_/i.test(n);
    const clean = isSp2 ? n.slice(4) : n;
    const m = clean.match(/^eth_([12])_(\d+)_(\d+)$/i);
    if (m) {
      const ctrl = isSp2 ? '2' : m[1];
      const slotNum = Number(m[2]);
      const portNum = Number(m[3]);
      if (slotNum === 0) {
        if (portNum === 0) return `eth_${ctrl}_0_mgmt`;
        if (portNum >= 7 || (pt.kind !== 'rj45' && findRearSlot(layout, `${ctrl === '2' ? 'B' : 'A'}-OPT`))) {
          return `eth_${ctrl}_0_opt`;
        }
        return `eth_${ctrl}_0_onboard`;
      }
      return `eth_${ctrl}_${slotNum}`;
    }
    if (/^sp2_dcport/i.test(n)) return 'sp2_dcport';
    if (/^dcport/i.test(n)) return 'dcport';
    if (isSp2) return `sp2_${cardBaseName(clean, pt.adapter)}`;
  }
  return cardBaseName(pt.name, pt.adapter);
}

/**
 * 将服务器/SAN端口按「已指定槽位优先 + 未指定网卡顺延落入空闲槽位」分配到背面物理槽位。
 * 专用 BMC/MGMT 端口固定归入对应管理槽位，内部互联口（如 SAN inner0）不自动占外部背板槽位。
 */
export function assignServerPortsToSlots<
  T extends { id: number; name: string; kind: string; speed_mbps: number; seq: number; adapter?: string; slot?: string }
>(
  layout: ServerRearLayout,
  ports: T[]
): { bySlot: Map<string, T[]>; overflow: T[]; occupiedSlots: Set<string> } {
  const bySlot = new Map<string, T[]>();
  const occupiedSlots = new Set<string>();
  const unassigned: T[] = [];

  for (const pt of ports) {
    const ptName = pt.name.trim();
    const slotSpec = pt.slot ? findRearSlot(layout, pt.slot) : undefined;
    if (slotSpec) {
      let arr = bySlot.get(slotSpec.id);
      if (!arr) {
        arr = [];
        bySlot.set(slotSpec.id, arr);
      }
      arr.push(pt);
      occupiedSlots.add(slotSpec.id);
    } else if (layout.deviceType === 'storage' && /^(?:sp2_)?inner\d*$/i.test(ptName)) {
      // 存储控制器内部心跳口（未手动指定槽位时）不在背面外观图中占位
      continue;
    } else if (/^(bmc|ipmi)$/i.test(ptName) && findRearSlot(layout, 'BMC')) {
      let arr = bySlot.get('BMC');
      if (!arr) {
        arr = [];
        bySlot.set('BMC', arr);
      }
      arr.push(pt);
      occupiedSlots.add('BMC');
    } else {
      unassigned.push(pt);
    }
  }

  if (unassigned.length > 0) {
    const groups = new Map<string, T[]>();
    for (const pt of unassigned) {
      const k = slotGroupKeyForPort(layout, pt);
      let arr = groups.get(k);
      if (!arr) {
        arr = [];
        groups.set(k, arr);
      }
      arr.push(pt);
    }
    const cardGroups = [...groups.entries()]
      .map(([key, list]) => {
        list.sort((a, b) => a.seq - b.seq || a.id - b.id);
        const minSeq = list[0]?.seq ?? 0;
        const isMgmt = /_(mgmt)$/i.test(key);
        const isOnboard = /^(eno|em|ge|lom|ocp|eth_[12]_0_)/i.test(key);
        return { key, list, minSeq, isMgmt, isOnboard };
      })
      .sort((a, b) => {
        if (a.isMgmt !== b.isMgmt) return a.isMgmt ? -1 : 1;
        if (a.isOnboard !== b.isOnboard) return a.isOnboard ? -1 : 1;
        return a.minSeq - b.minSeq || a.key.localeCompare(b.key);
      });

    const nonBmcSlots = layout.slots.filter((sl) => sl.kind !== 'bmc');
    const overflow: T[] = [];
    for (const cg of cardGroups) {
      const chosen = suggestSlotForCard(layout, cg.key, occupiedSlots);
      if (chosen && !occupiedSlots.has(chosen)) {
        occupiedSlots.add(chosen);
        bySlot.set(chosen, cg.list);
        continue;
      }
      const free = nonBmcSlots.find((sl) => !occupiedSlots.has(sl.id));
      if (!free) {
        overflow.push(...cg.list);
        continue;
      }
      occupiedSlots.add(free.id);
      bySlot.set(free.id, cg.list);
    }
    return { bySlot, overflow, occupiedSlots };
  }

  return { bySlot, overflow: [], occupiedSlots };
}
