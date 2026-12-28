import { CablingLinkRow, Device, Permission, Role, RoomRow, User } from '../../types';
import { hasPermission } from '../../utils/permissions';

export type GuideAppTab =
  | 'topology'
  | 'nettopo'
  | 'cabling'
  | 'devices'
  | 'alerts'
  | 'audit'
  | 'users'
  | 'tags';

export const GUIDE_TAB_LABEL: Record<GuideAppTab, string> = {
  topology: '机房拓扑',
  nettopo: '网络拓扑',
  cabling: '网口接线',
  devices: '设备总览',
  alerts: '告警监控',
  audit: '审计追踪',
  users: '成员管理',
  tags: '标签管理',
};

export interface GuideStorageState {
  welcomeDismissed: boolean;
  manualDoneIds: string[];
  tourCompleted: boolean;
}

export interface GuideProgressMetrics {
  rowCount: number;
  totalRacks: number;
  totalDevices: number;
  demoDeviceCount: number;
  realDeviceCount: number;
  collectedRealCount: number;
  realLinkCount: number;
  totalLinkCount: number;
  userCount: number | null;
  fetchedAt: number;
}

export type GuideActionType = 'open_change_password' | 'switch_tab' | 'start_tour';

export interface GuideAction {
  label: string;
  type: GuideActionType;
  tab?: GuideAppTab;
  tourId?: string;
}

export interface ChecklistItemView {
  id: string;
  step: number;
  title: string;
  summary: string;
  tips: string[];
  completed: boolean;
  autoDetected: boolean;
  canManualToggle: boolean;
  metricBadge?: string;
  tourId: string;
  actions: GuideAction[];
}

export interface WelcomeConfig {
  role: Role;
  title: string;
  subtitle: string;
  description: string;
  steps: { title: string; desc: string }[];
}

export interface ModuleGuideItem {
  id: GuideAppTab;
  title: string;
  permission?: Permission;
  purpose: string;
  tips: string[];
  tourId: string;
  actionLabel: string;
}

export interface GuideFaqItem {
  id: string;
  question: string;
  answers: string[];
  relatedAction?: GuideAction;
}

export type TourInteractionMode = 'info' | 'click-next' | 'click-finish';

export interface TourStepConfig {
  id: string;
  target: string;
  title: string;
  description: string;
  tab?: GuideAppTab;
  requireTopology2D?: boolean;
  placement?: 'bottom' | 'top' | 'left' | 'right';
  permission?: Permission;
  interactionMode?: TourInteractionMode;
  actionHint?: string;
}

export interface GuideTourScenario {
  id: string;
  title: string;
  steps: TourStepConfig[];
}

export const FULL_WALKTHROUGH_TOUR_ID = 'full-walkthrough';
export const ADMIN_ACCOUNT_SECURITY_STEP_ID = 'admin-account-security';

export function getGuideStorageKey(userId: number): string {
  return `rackops_guide_v1_u${userId}`;
}

export function getDefaultGuideState(): GuideStorageState {
  return {
    welcomeDismissed: false,
    manualDoneIds: [],
    tourCompleted: false,
  };
}

export function loadGuideState(userId: number): GuideStorageState {
  try {
    const raw = localStorage.getItem(getGuideStorageKey(userId));
    if (!raw) return getDefaultGuideState();
    const parsed = JSON.parse(raw) as Partial<GuideStorageState>;
    return {
      welcomeDismissed: Boolean(parsed.welcomeDismissed),
      manualDoneIds: Array.isArray(parsed.manualDoneIds)
        ? parsed.manualDoneIds.filter((item): item is string => typeof item === 'string')
        : [],
      tourCompleted: Boolean(parsed.tourCompleted),
    };
  } catch {
    return getDefaultGuideState();
  }
}

export function saveGuideState(userId: number, state: GuideStorageState): void {
  try {
    localStorage.setItem(getGuideStorageKey(userId), JSON.stringify(state));
  } catch {
    /* 隐私模式或存储配额受限时忽略写入失败 */
  }
}

export function isDemoDevice(device: Pick<Device, 'notes'>): boolean {
  return (device.notes || '').includes('[demo]');
}

export function computeGuideMetrics(
  rows: RoomRow[],
  devices: Device[],
  links: CablingLinkRow[],
  users: User[] | null
): GuideProgressMetrics {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeDevices = Array.isArray(devices) ? devices : [];
  const safeLinks = Array.isArray(links) ? links : [];

  const totalRacks = safeRows.reduce((sum, r) => sum + (r.racks?.length || 0), 0);
  const demoDeviceIds = new Set<number>();
  let realDeviceCount = 0;
  let collectedRealCount = 0;

  for (const d of safeDevices) {
    if (isDemoDevice(d)) {
      demoDeviceIds.add(d.id);
    } else {
      realDeviceCount += 1;
      if (d.telemetry?.last_collected_at) {
        collectedRealCount += 1;
      }
    }
  }

  const realLinkCount = safeLinks.filter((l) => {
    if (demoDeviceIds.has(l.a_device_id)) return false;
    if (l.b_device_id != null && demoDeviceIds.has(l.b_device_id)) return false;
    return true;
  }).length;

  return {
    rowCount: safeRows.length,
    totalRacks,
    totalDevices: safeDevices.length,
    demoDeviceCount: demoDeviceIds.size,
    realDeviceCount,
    collectedRealCount,
    realLinkCount,
    totalLinkCount: safeLinks.length,
    userCount: Array.isArray(users) ? users.length : null,
    fetchedAt: Date.now(),
  };
}

export function getWelcomeConfig(user: User): WelcomeConfig {
  if (user.role === 'admin') {
    return {
      role: 'admin',
      title: '系统管理员 · 交互式跨页上手向导',
      subtitle: '自动跳转目标页面 + 高亮气泡手把手带你完成 5 步落地',
      description:
        '您拥有 RackOps 全部管理权限。启动交互式引导后，系统会自动带您穿梭机房拓扑、网口接线、网络拓扑、设备总览与告警监控，高亮区域均支持直接真实点击操作。',
      steps: [
        { title: '账号安全与成员协作', desc: '高亮引导修改默认密码、查阅权限矩阵并新建同事账号。' },
        { title: '搭建真实机房布局', desc: '直达 2D 工具栏引导新建机排、清理演示机排并保存布局。' },
        { title: '录入真实机房设备', desc: '引导点击机柜抽屉两步录入设备，配合连通性校验与搜索定位。' },
        { title: '完成首次硬件采集', desc: '高亮触发「一键采集」，并自动跳告警监控核查结果。' },
        { title: '同步网口与自动接线', desc: '跨页串联 LLDP/MAC 自动发现连线 → 网络拓扑自动出图。' },
      ],
    };
  }

  if (user.role === 'operator') {
    return {
      role: 'operator',
      title: '运维工程师 · 交互式跨页上手向导',
      subtitle: '自动跳转高频运维页面 + 可点击高亮气泡快速熟悉工作流',
      description:
        '您具备机房拓扑、设备维护、网口接线、告警处置与远程终端权限。开启引导后系统会自动跳转各核心页面并高亮关键操作入口，点高亮按钮即可立即上手。',
      steps: [
        { title: '2D / 3D 视图与全局搜索', desc: '高亮体验平面图/3D 切换与关键词秒级定位资产。' },
        { title: 'U 位管理与状态采集', desc: '直达机柜抽屉 U 位管理与全机房一键采集入口。' },
        { title: '网口同步与自动发现', desc: '跨页演示 LLDP/MAC 自动发现连线与网络拓扑出图。' },
        { title: '告警闭环与远程终端', desc: '高亮告警状态页签筛选、刷新核验与机柜终端排障入口。' },
      ],
    };
  }

  return {
    role: 'viewer',
    title: '只读查看者 · 交互式跨页上手向导',
    subtitle: '自动跳转核心浏览页面 + 高亮气泡带你熟悉定位与导出',
    description:
      '您可以随时巡览 2D / 3D 机房视图、检索资产位置、查看网络拓扑并导出设备台账。启动交互式引导即可自动跨页高亮每个常用功能入口。',
    steps: [
      { title: '2D 平面图与 3D 全景交互', desc: '高亮 2D/3D 切换与机房画布，掌握旋转/平移与右键看跳线。' },
      { title: '全局搜索一键定位', desc: '高亮全局搜索框，按设备名/IP/型号/SN/使用人/标签秒定位。' },
      { title: '网络拓扑与表格导出', desc: '自动跳转网络拓扑导出 SVG/PNG，再跳设备总览导出 Excel。' },
    ],
  };
}

export function getChecklistItems(
  user: User,
  metrics: GuideProgressMetrics | null,
  state: GuideStorageState
): ChecklistItemView[] {
  const manualSet = new Set(state.manualDoneIds);

  if (user.role === 'admin') {
    const userBadge =
      metrics && metrics.userCount !== null
        ? metrics.userCount > 1
          ? `已有 ${metrics.userCount} 名成员`
          : '当前仅 1 名成员'
        : undefined;

    const layoutBadge = metrics
      ? `${metrics.rowCount} 排 / ${metrics.totalRacks} 机柜 · 剩余 ${metrics.demoDeviceCount} 台演示设备`
      : undefined;

    const realDeviceBadge = metrics ? `真实设备 ${metrics.realDeviceCount} 台` : undefined;

    const collectBadge = metrics
      ? `已采集 ${metrics.collectedRealCount} / ${metrics.realDeviceCount} 台`
      : undefined;

    const linkBadge = metrics ? `真实接线 ${metrics.realLinkCount} 条` : undefined;

    return [
      {
        id: ADMIN_ACCOUNT_SECURITY_STEP_ID,
        step: 1,
        title: '账号安全与成员协作',
        summary: '修改默认管理员密码，并按团队分工创建运维工程师或只读账号。',
        tips: [
          '点击「气泡引导」将依次高亮右上角账号菜单、成员管理权限矩阵与新建成员按钮。',
          '也可点击「直接改密」立即修改密码，修改成功后本步骤自动标为完成。',
        ],
        completed: manualSet.has(ADMIN_ACCOUNT_SECURITY_STEP_ID),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: userBadge,
        tourId: 'checklist-admin-security',
        actions: [
          { label: '气泡引导', type: 'start_tour', tourId: 'checklist-admin-security' },
          { label: '直接改密', type: 'open_change_password' },
        ],
      },
      {
        id: 'admin-room-layout',
        step: 2,
        title: '搭建真实机房布局（清理演示数据）',
        summary: '手动清理带 [demo] 标记的演示机排并规划真实机排与机柜。',
        tips: [
          '进入 2D「编辑布局」手动删除/修改演示机排，再「新建机排」规划真实机柜，改完务必点「保存修改」。',
          '系统自动检测：剩余演示设备为 0 且真实机柜数大于 0 时自动完成。',
        ],
        completed: Boolean(metrics && metrics.demoDeviceCount === 0 && metrics.totalRacks > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: layoutBadge,
        tourId: 'checklist-admin-layout',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-admin-layout' }],
      },
      {
        id: 'admin-real-devices',
        step: 3,
        title: '录入真实机房设备',
        summary: '在真实机柜中按 U 位录入服务器、交换机、存储等核心资产。',
        tips: [
          '在机柜抽屉使用两步录入法先选空 U 位再填 IP 与凭据，保存前先点击「连通性校验」。',
          '系统自动检测：录入至少 1 台非演示真实设备后自动完成。',
        ],
        completed: Boolean(metrics && metrics.realDeviceCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: realDeviceBadge,
        tourId: 'checklist-admin-devices',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-admin-devices' }],
      },
      {
        id: 'admin-first-collect',
        step: 4,
        title: '完成首次硬件状态采集',
        summary: '对真实设备执行首次采集，点亮在线状态、温度与硬件健康监控。',
        tips: [
          '点击「一键采集」立即轮询全部真实设备（带 [demo] 演示设备会被自动跳过），异常可在告警监控核查。',
          '系统自动检测：至少 1 台真实设备成功产出采集时间戳后自动完成。',
        ],
        completed: Boolean(metrics && metrics.collectedRealCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: collectBadge,
        tourId: 'checklist-admin-collect',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-admin-collect' }],
      },
      {
        id: 'admin-ports-links',
        step: 5,
        title: '同步网口与自动发现接线',
        summary: '拉取物理网口与 MAC 地址，自动发现设备连线并生成网络拓扑图。',
        tips: [
          '推荐顺序：交换机配 SSH/Telnet → 网口接线「自动发现连线 (LLDP/MAC)」内先同步网口再自动发现 → 网络拓扑自动出图。',
          '系统自动检测：存在至少 1 条不涉及演示设备的真实连线后自动完成。',
        ],
        completed: Boolean(metrics && metrics.realLinkCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: linkBadge,
        tourId: 'checklist-admin-cabling',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-admin-cabling' }],
      },
    ];
  }

  if (user.role === 'operator') {
    const devBadge = metrics
      ? `真实设备 ${metrics.realDeviceCount} 台 · 已采集 ${metrics.collectedRealCount} 台`
      : undefined;
    const linkBadge = metrics ? `真实接线 ${metrics.realLinkCount} 条` : undefined;

    return [
      {
        id: 'op-views-search',
        step: 1,
        title: '熟悉 2D / 3D 视图与全局搜索定位',
        summary: '掌握机房平面图、机排视角、3D 立体漫游与顶部快速搜索。',
        tips: [
          '2D 平面图点机排标签进机排正视图，点机柜开 U 位抽屉；3D 下左键旋转、右键平移、右键设备看跳线。',
          '全局搜索支持设备名、管理 IP、BMC IP、型号、序列号 SN、使用人与标签。',
        ],
        completed: manualSet.has('op-views-search'),
        autoDetected: false,
        canManualToggle: true,
        tourId: 'checklist-op-views',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-op-views' }],
      },
      {
        id: 'op-device-collect',
        step: 2,
        title: '掌握设备 U 位管理与状态采集',
        summary: '完成设备上下架、U 位拖拽调整、跨机柜迁移与硬件遥测采集。',
        tips: [
          '在机柜抽屉内按住设备左侧 U 位标签可拖拽调位，或通过「迁移」跨机柜调整位置并选择是否保留连线。',
          '修改设备 IP 或凭据后先点「连通性校验」，确认无误再触发「一键采集」。',
        ],
        completed: manualSet.has('op-device-collect'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: devBadge,
        tourId: 'checklist-op-device-collect',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-op-device-collect' }],
      },
      {
        id: 'op-cabling-nettopo',
        step: 3,
        title: '掌握网口同步、LLDP 自动发现与网络拓扑',
        summary: '按标准流程同步网口与 MAC，自动发现接线并在网络拓扑中核对。',
        tips: [
          '操作顺序：交换机配 SSH → 网口接线同步网口与 LLDP/MAC 自动发现 → 到「网络拓扑」检查互联图。',
          '网口详情中的对端链接可一键跳转 3D 视图并高亮该条跳线两端。',
        ],
        completed: manualSet.has('op-cabling-nettopo'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: linkBadge,
        tourId: 'checklist-op-cabling',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-op-cabling' }],
      },
      {
        id: 'op-alerts-console',
        step: 4,
        title: '掌握告警处置与 WebSSH / Telnet 远程终端',
        summary: '快速定位告警根因并执行忽略/恢复处置，必要时直连终端排查。',
        tips: [
          '在「告警监控」按活跃/已恢复/已忽略页签和等级、类型筛选异常，处理完可即时刷新核验。',
          '打开机柜设备详情点击终端入口即可在浏览器内发起 WebSSH / Telnet 会话。',
        ],
        completed: manualSet.has('op-alerts-console'),
        autoDetected: false,
        canManualToggle: true,
        tourId: 'checklist-op-alerts',
        actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-op-alerts' }],
      },
    ];
  }

  return [
    {
      id: 'viewer-views-3d',
      step: 1,
      title: '熟悉 2D 平面图、机排视角与 3D 全景交互',
      summary: '掌握三种视角切换及 3D 交互手势，直观查看机柜与线缆布局。',
      tips: [
        '2D 平面图点击机排名称进入机排视角，点击机柜打开 U 位与设备详情抽屉。',
        '3D 全景操作：左键拖动旋转、右键拖动平移、滚轮缩放、左键点设备看详情、右键点设备显示该设备跳线。',
      ],
      completed: manualSet.has('viewer-views-3d'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-views',
      actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-viewer-views' }],
    },
    {
      id: 'viewer-global-search',
      step: 2,
      title: '使用全局搜索快速定位设备',
      summary: '通过关键词秒级定位任意资产所在的机排、机柜与精确 U 位。',
      tips: [
        '在机房拓扑右上角输入设备名、管理 IP、BMC IP、型号、序列号 SN、使用人或标签名。',
        '点击搜索结果后，2D 模式会自动打开对应机柜并高亮设备，3D 模式会直接高亮设备块。',
      ],
      completed: manualSet.has('viewer-global-search'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-search',
      actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-viewer-search' }],
    },
    {
      id: 'viewer-topo-export',
      step: 3,
      title: '查阅网络拓扑与导出设备总览表格',
      summary: '按网络平面查阅设备互联结构，并在设备总览中筛选导出资产清单。',
      tips: [
        '在「网络拓扑」支持切换布局与连线样式，一键导出 SVG/PNG，点选节点可反向跳转 2D/3D 机柜。',
        '在「设备总览」支持多维组合筛选、自定义列并导出 Excel (.xlsx) 表格。',
      ],
      completed: manualSet.has('viewer-topo-export'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-topo-export',
      actions: [{ label: '气泡引导', type: 'start_tour', tourId: 'checklist-viewer-topo-export' }],
    },
  ];
}

const ALL_MODULE_GUIDES: ModuleGuideItem[] = [
  {
    id: 'topology',
    title: '机房拓扑透视',
    purpose: '通过 2D 机房平面图、机排正视图和 3D 全景模型管理机柜布局、U 位资产与硬件运行态势。',
    tips: [
      '2D「编辑布局」采用草稿模式，支持 Ctrl+Z / Ctrl+Y 撤销重做，改动后必须点击「保存修改」才会持久化。',
      '点击机排标签进入机排正视图，点击机柜打开详情抽屉；拖住设备行首 U 位标签可直接上下调位。',
      '3D 全景下左键旋转、右键平移、滚轮缩放；默认不画全量跳线，右键点击设备即可高亮其全部连线。',
      '顶栏「一键采集」会轮询全部真实设备，备注带 [demo] 的演示设备会被自动跳过。',
    ],
    tourId: 'module-topology',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'nettopo',
    title: '网络拓扑',
    purpose: '基于物理网口与接线关系自动绘制设备互联拓扑，支持按网段与网络平面聚焦排查。',
    tips: [
      '连线数据源自「网口接线」，若拓扑为空请先为交换机配置凭据并完成网口同步与自动发现。',
      '支持一键切换「拓扑视图 / 机柜分组」与「直线 / 折线」，并可导出高清 SVG / PNG 图片。',
      '支持按机排、机柜、设备类型、网段与标签筛选，点击任意节点可反向定位机柜抽屉或 3D 视图。',
    ],
    tourId: 'module-nettopo',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'cabling',
    title: '网口接线',
    purpose: '统一管理服务器、交换机、存储的物理端口、MAC 地址与线缆连接，提供 LLDP/MAC 自动发现。',
    tips: [
      '标准顺序：交换机配 SSH/Telnet → 点击「自动发现连线 (LLDP/MAC)」同步网口并发现连线 → 核对写入。',
      '支持按状态、网口类型、速率与外部端点快速筛选，并可一键导出 CSV 清单。',
      '列表中的定位按钮可直接跳转到 3D 视图并聚焦该条跳线及两端设备。',
    ],
    tourId: 'module-cabling',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'devices',
    title: '设备总览',
    purpose: '以全量资产表格集中展示设备位置、IP、硬件配置、采集健康状态、标签与使用人，支持导出 Excel。',
    tips: [
      '支持按机排、类型、在线状态、标签和关键词多维组合筛选，也可自定义展示列与列宽。',
      '点击「导出 Excel (.xlsx)」可将当前筛选结果一键导出用于台账核对与项目汇报。',
      '点击任意行中的定位按钮可直接跳转对应机柜抽屉或 3D 视图。',
    ],
    tourId: 'module-devices',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'alerts',
    title: '告警监控',
    purpose: '汇总设备离线、进风/核心高温、硬件异常、采集失败与故障链路告警，支持分级闭环处置。',
    tips: [
      '通过「活跃告警 / 已恢复 / 已忽略」页签及等级、类型、机排筛选快速聚焦当前故障。',
      '有告警处置权限的成员可「忽略」维护期一般告警或标记「已恢复」，后续均可撤销。',
      '采集类报错建议跳转设备详情使用「连通性校验」排查 SSH / BMC。',
    ],
    tourId: 'module-alerts',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'audit',
    title: '审计追踪',
    permission: 'audit:read',
    purpose: '全量记录用户登录登出、拓扑变更、资产增删、高敏凭据读取与权限修改操作。',
    tips: [
      '支持按操作人/关键词、动作类型、目标类型、结果状态与时间区间组合过滤。',
      '读取设备明文凭据、重置成员密码、强制下线等敏感操作均带有来源 IP 与详情留痕。',
      '排查误操作或变更回溯时，可展开对应记录核对变更摘要。',
    ],
    tourId: 'module-audit',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'users',
    title: '成员管理',
    permission: 'user:manage',
    purpose: '维护团队成员账号生命周期、角色授权、细粒度权限微调、密码重置与强制下线。',
    tips: [
      '点击「权限矩阵」可一眼核对系统管理员、运维工程师、只读查看者三大角色的模块权限边界。',
      '点击「新建成员」创建账号时可叠加细粒度自定义权限覆盖。',
      '回收权限或成员离职时，禁用账号并点击「强制下线」可令旧登录令牌立即失效。',
    ],
    tourId: 'module-users',
    actionLabel: '进入并开启气泡引导',
  },
  {
    id: 'tags',
    title: '标签管理',
    purpose: '按业务系统、环境、集群或责任组维护彩色标签，实现跨机柜多维资产归类。',
    tips: [
      '建议约定简洁规范的标签命名（如 生产网、AI训练、核心存储），避免同义重复标签。',
      '标签列表展示关联设备数量，删除前请确认不再用于日常筛选或报表导出。',
      '为设备打标后，可在机房全局搜索、网络拓扑与设备总览中按标签快速聚焦目标资产。',
    ],
    tourId: 'module-tags',
    actionLabel: '进入并开启气泡引导',
  },
];

export function getModuleGuides(user: User): ModuleGuideItem[] {
  return ALL_MODULE_GUIDES.filter((item) => !item.permission || hasPermission(user, item.permission));
}

export function getGuideFaqs(user: User): GuideFaqItem[] {
  const canTopologyWrite = hasPermission(user, 'topology:write');
  const canCablingWrite = hasPermission(user, 'cabling:write');

  return [
    {
      id: 'faq-collect-unknown',
      question: '一键采集无数据，或设备状态一直显示「未知」怎么排查？',
      answers: [
        '检查设备备注（notes）中是否带有 [demo] 标记：系统采集器会自动跳过演示设备，不会对其发起真实轮询。',
        '打开设备编辑弹窗，确认管理 IP / BMC IP、端口与凭据填写正确，点击「连通性校验」查看具体握手耗时或报错。',
        '确认 RackOps 服务端主机到目标设备 SSH(22) / Redfish(443) / IPMI(623) 网络可达，并在「告警监控」查看详细采集报错。',
      ],
      relatedAction: { label: '启动告警排查引导', type: 'start_tour', tourId: 'module-alerts' },
    },
    {
      id: 'faq-nettopo-empty',
      question: '网络拓扑图为空，或缺少部分设备的连线怎么办？',
      answers: [
        '网络拓扑根据「网口接线」数据生成，仅录入设备但尚未建立接线关系时不会出现连线。',
        '请按顺序操作：① 先给交换机配置好 SSH/Telnet 凭据；② 在「网口接线」点击「自动发现连线 (LLDP/MAC)」先同步网口与 MAC，再发现并确认写入连线。',
        '若目标交换机未开启 LLDP 或部分口连向机房外设备，可在网口接线页手工补充连线，并检查网络拓扑页是否启用了过严的筛选条件。',
      ],
      relatedAction: {
        label: canCablingWrite ? '启动网口发现引导' : '查看网口与网络拓扑引导',
        type: 'start_tour',
        tourId: 'checklist-admin-cabling',
      },
    },
    {
      id: 'faq-bmc-unreachable',
      question: '温度和硬件状态能正常采集，为什么点「打开 BMC」浏览器打不开？',
      answers: [
        '硬件采集是由 RackOps 服务端直接访问目标 BMC，而「打开 BMC」是由您当前电脑的浏览器直接打开 BMC Web 地址。',
        '当服务端部署在机房管理网段、而办公电脑未打通带外管理网路由时，就会出现「能采到数据但浏览器打不开」的情况。',
        '请先确认办公电脑已连通带外管理网（或接入对应 VPN / 代理），并注意浏览器对自签名 HTTPS 证书或非标端口的拦截提示。',
      ],
    },
    {
      id: 'faq-2d-reset',
      question: '在 2D 平面图拖完机排/机柜位置，刷新页面后怎么还原了？',
      answers: [
        '2D 布局编辑采用安全草稿机制：拖动机排、增删机柜或调整位置在保存前仅暂存于本地，可随时按 Ctrl+Z / Ctrl+Y 撤销重做。',
        '完成所有调整后，必须点击工具栏中的「保存修改」按钮将布局提交落库；未保存前刷新页面或切换视图会丢弃草稿。',
      ],
      relatedAction: canTopologyWrite
        ? { label: '启动布局编辑引导', type: 'start_tour', tourId: 'checklist-admin-layout' }
        : undefined,
    },
    {
      id: 'faq-clean-demo',
      question: '如何手动清理系统自带的演示机房数据？',
      answers: [
        '为避免误删已录入的真实资产，平台不提供一键清空按钮，推荐通过 2D 布局编辑安全清理。',
        '进入「机房拓扑」2D 平面图 → 点击工具栏「编辑布局」→ 手动删除带 [demo] 演示设备的机排或机柜（或改名后逐台删除演示设备）→ 新建您的真实机排 → 点击「保存修改」生效。',
      ],
      relatedAction: canTopologyWrite
        ? { label: '启动布局清理引导', type: 'start_tour', tourId: 'checklist-admin-layout' }
        : undefined,
    },
    {
      id: 'faq-webssh-fail',
      question: 'WebSSH / Telnet 远程终端连不上或打开后立刻断开？',
      answers: [
        '确认当前账号具备「远程控制台 (console:webssh)」权限，且目标设备已填写管理 IP、终端协议（SSH / Telnet）、端口与有效登录凭据。',
        '在设备编辑弹窗点击「连通性校验」，确认 RackOps 服务端可以直通设备 SSH/Telnet 端口且鉴权成功。',
        '若前置了 Nginx 等反向代理，请确认已正确配置 WebSocket 转发（Upgrade 与 Connection: upgrade 请求头），否则终端会话会握手失败。',
      ],
    },
  ];
}

function filterByPermission(user: User, steps: TourStepConfig[]): TourStepConfig[] {
  return steps.filter((step) => !step.permission || hasPermission(user, step.permission));
}

function buildCablingAndNettopoSteps(): TourStepConfig[] {
  return [
    {
      id: 'cabling-discover',
      tab: 'cabling',
      permission: 'cabling:write',
      target: '[data-tour="cabling-discover"]',
      title: '同步网口与 LLDP/MAC 自动发现',
      description:
        '给交换机配好 SSH/Telnet 凭据后点击这里：弹窗内支持先一键同步主机与交换机网口/MAC，再运行 LLDP/MAC 自动发现并核对写入连线。',
      placement: 'bottom',
      interactionMode: 'click-finish',
      actionHint: '可直接点击高亮按钮打开自动发现弹窗，或点「下一步」继续预览',
    },
    {
      id: 'cabling-export',
      tab: 'cabling',
      target: '[data-tour="cabling-export"]',
      title: '导出网口接线清单 CSV',
      description: '完成接线核对后，可随时将当前筛选出的全部接线记录导出为 CSV 表格用于机房理线。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'nettopo-layout',
      tab: 'nettopo',
      target: '[data-tour="nettopo-layout"]',
      title: '查看自动生成的网络拓扑',
      description:
        '接线写入后这里会自动出图；可一键切换「拓扑视图 / 机柜分组」与「直线 / 折线」，点选设备节点还能反向跳回机柜。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击切换视图/线型体验，再点「下一步」',
    },
    {
      id: 'nettopo-export',
      tab: 'nettopo',
      target: '[data-tour="nettopo-export"]',
      title: '导出高清拓扑图 (SVG / PNG)',
      description: '支持将当前网络拓扑一键导出为矢量 SVG 或高清 PNG 图片，便于汇报与文档存档。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

export function getTourScenario(user: User, tourId: string = FULL_WALKTHROUGH_TOUR_ID): GuideTourScenario {
  const build = (id: string, title: string, steps: TourStepConfig[]): GuideTourScenario => ({
    id,
    title,
    steps: filterByPermission(user, steps),
  });

  switch (tourId) {
    case 'checklist-admin-security':
      return build(tourId, '上手引导 · 账号安全与成员协作', [
        {
          id: 'security-user-menu',
          target: '[data-tour="user-menu"]',
          title: '点击右上角账号菜单修改密码',
          description:
            '点开右上角账号下拉菜单选择「修改密码」更新默认管理员密码；修改成功后上手清单第 1 步会自动标绿。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击右上角账号按钮展开菜单，或点「下一步」前往成员管理',
        },
        {
          id: 'security-users-matrix',
          tab: 'users',
          permission: 'user:manage',
          target: '[data-tour="users-matrix"]',
          title: '查阅角色与高敏权限矩阵',
          description:
            '点击「权限矩阵」可清晰核对系统管理员、运维工程师、只读查看者的模块权限以及高敏凭据访问边界。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '可直接点击「权限矩阵」打开查看，或点「下一步」看新建成员入口',
        },
        {
          id: 'security-users-create',
          tab: 'users',
          permission: 'user:manage',
          target: '[data-tour="users-create"]',
          title: '新建团队成员账号',
          description: '点击「新建成员」为同事创建运维或只读账号，支持按需分配细粒度自定义权限。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮的「新建成员」即可开始创建同事账号',
        },
      ]);

    case 'checklist-admin-layout':
      return build(tourId, '上手引导 · 搭建真实机房布局', [
        {
          id: 'layout-new-row',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'topology:write',
          target: '[data-tour="layout-new-row"]',
          title: '新建真实机排与机柜',
          description: '点击「新建机排」配置机排名称、机柜编号前缀、机柜数量、默认 U 高与正面朝向。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '可直接点击「新建机排」立即创建，或点「下一步」查看如何清理演示机排',
        },
        {
          id: 'layout-enter-edit',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'topology:write',
          target: '[data-tour="layout-enter-edit"]',
          title: '进入 2D 编辑布局（清理演示机排）',
          description:
            '点击「编辑布局」后可拖动机排/机柜位置，也可手动删除带 [demo] 设备的演示机排。调整完毕后务必点击「保存修改」才会落库！',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮的「编辑布局」即可进入布局编辑模式',
        },
      ]);

    case 'checklist-admin-devices':
      return build(tourId, '上手引导 · 录入真实机房设备', [
        {
          id: 'devices-topology-canvas',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="topology-canvas"]',
          title: '点击机柜卡片打开 U 位抽屉',
          description:
            '在 2D 平面图中点击任意真实机柜打开 U 位抽屉，点击空 U 位新增设备并填写管理 IP / BMC IP 与凭据，保存前建议点击「连通性校验」。',
          placement: 'top',
          interactionMode: 'info',
          actionHint: '可直接点击高亮机房图中的机柜体验，或点「下一步」继续预览搜索与导出',
        },
        {
          id: 'devices-global-search',
          tab: 'topology',
          target: '[data-tour="global-search"]',
          title: '全局搜索快速定位已录入设备',
          description: '设备上架后，可随时按设备名、IP、型号、SN、使用人或标签秒级定位机柜与 U 位。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'devices-list-filters',
          tab: 'devices',
          target: '[data-tour="devices-filters"]',
          title: '在设备总览按多维度检索资产',
          description: '支持按关键词、机排、设备类型、在线状态和业务标签组合筛选全机房设备。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'devices-list-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '导出 Excel (.xlsx) 资产台账',
          description: '点击「导出 Excel (.xlsx)」一键下载当前筛选结果用于盘点或汇报。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击即可导出表格，或点「完成」结束引导',
        },
      ]);

    case 'checklist-admin-collect':
      return build(tourId, '上手引导 · 完成首次硬件状态采集', [
        {
          id: 'collect-trigger',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '触发全机房一键采集',
          description:
            '系统默认每 5 分钟自动轮询真实设备，也可点击「一键采集」立即刷新在线状态、电源、温度与硬件健康（带 [demo] 演示设备会自动跳过）。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '可直接点击「一键采集」立即触发，或点「下一步」查看告警核查入口',
        },
        {
          id: 'collect-alerts-check',
          tab: 'alerts',
          target: '[data-tour="alerts-tabs"]',
          title: '在告警监控核查采集与异常状态',
          description:
            '若设备出现凭据错误、网络不可达、高温或硬件告警，这里会集中呈现具体报错原因，便于快速定位修复。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'checklist-admin-cabling':
    case 'checklist-op-cabling':
      return build(tourId, '上手引导 · 同步网口与自动发现接线', buildCablingAndNettopoSteps());

    case 'checklist-op-views':
      return build(tourId, '上手引导 · 2D / 3D 视图与全局搜索', [
        {
          id: 'op-view-switch',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 全景',
          description:
            '2D 平面图可点机排进入机排正视图、点机柜打开 U 位抽屉；3D 全景支持左键旋转、右键平移、滚轮缩放，右键点设备显示该设备跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
        },
        {
          id: 'op-global-search',
          tab: 'topology',
          target: '[data-tour="global-search"]',
          title: '全局搜索一键定位资产',
          description: '输入设备名、管理 IP、BMC IP、厂商型号、SN、使用人或标签，点击结果立即定位。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'checklist-op-device-collect':
      return build(tourId, '上手引导 · 设备 U 位管理与状态采集', [
        {
          id: 'op-topology-canvas',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="topology-canvas"]',
          title: '打开机柜抽屉管理设备与 U 位',
          description:
            '点击任意机柜打开 U 位抽屉，可新增/编辑设备、拖拽行首 U 位编号调位、跨机柜迁移以及执行连通性校验。',
          placement: 'top',
          interactionMode: 'info',
          actionHint: '可直接点击下方机柜卡片体验 U 位抽屉，或点「下一步」看全机房采集',
        },
        {
          id: 'op-global-collect',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '一键采集全机房硬件状态',
          description: '设备上下架或更新凭据后，点击「一键采集」立即刷新全机房最新遥测状态。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击可立即触发采集，或点「完成」结束引导',
        },
      ]);

    case 'checklist-op-alerts':
      return build(tourId, '上手引导 · 告警处置与远程终端', [
        {
          id: 'op-alerts-tabs',
          tab: 'alerts',
          target: '[data-tour="alerts-tabs"]',
          title: '切换告警状态页签与多维筛选',
          description:
            '在「活跃告警 / 已恢复 / 已忽略」间切换，并结合严重级别、告警类型和机排快速锁定故障设备与链路。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'op-alerts-refresh',
          tab: 'alerts',
          target: '[data-tour="alerts-refresh"]',
          title: '刷新核验告警处置结果',
          description: '处理完现场故障或重新采集后，点击「刷新」核实告警是否已恢复消除。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击高亮的「刷新」按钮，或点「下一步」查看远程终端入口',
        },
        {
          id: 'op-alerts-console',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="topology-canvas"]',
          title: '从机柜设备详情拉起 WebSSH / Telnet',
          description: '点击目标设备所在机柜卡片，在设备详情中即可一键打开浏览器内 WebSSH / Telnet 远程终端。',
          placement: 'top',
          interactionMode: 'info',
          actionHint: '可直接点击对应机柜查看终端入口，或点「完成」结束引导',
        },
      ]);

    case 'checklist-viewer-views':
      return build(tourId, '上手引导 · 2D 平面图与 3D 全景交互', [
        {
          id: 'viewer-view-switch',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 全景',
          description:
            '2D 适合俯视全局和进入机排视角；3D 支持左键拖动旋转、右键拖动平移、滚轮缩放、左键点设备看详情、右键点设备看跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
        },
        {
          id: 'viewer-topology-canvas',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="topology-canvas"]',
          title: '点击机排与机柜查看设备详情',
          description: '点击机排名称进入机排正视图，点击机柜卡片查看 U 位分布、温度与健康状态。',
          placement: 'top',
          interactionMode: 'info',
          actionHint: '可直接点击下方机柜或机排体验浏览，或点「完成」结束引导',
        },
      ]);

    case 'checklist-viewer-search':
      return build(tourId, '上手引导 · 全局搜索快速定位', [
        {
          id: 'viewer-search-box',
          tab: 'topology',
          target: '[data-tour="global-search"]',
          title: '全局搜索秒级定位任意设备',
          description:
            '输入设备名、管理 IP、BMC IP、厂商型号、序列号 SN、使用人或标签名，点击下拉匹配项即可高亮并打开对应机柜。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击搜索框即可开始输入关键词体验定位',
        },
      ]);

    case 'checklist-viewer-topo-export':
      return build(tourId, '上手引导 · 网络拓扑与设备导出', [
        {
          id: 'viewer-nettopo-layout',
          tab: 'nettopo',
          target: '[data-tour="nettopo-layout"]',
          title: '切换网络拓扑视图与连线样式',
          description: '支持切换「拓扑视图 / 机柜分组」与「直线 / 折线」，点选节点可反向定位机柜。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-nettopo-export',
          tab: 'nettopo',
          target: '[data-tour="nettopo-export"]',
          title: '导出 SVG / PNG 拓扑图',
          description: '可将当前筛选的网络拓扑一键导出为矢量 SVG 或高清 PNG。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-devices-filters',
          tab: 'devices',
          target: '[data-tour="devices-filters"]',
          title: '在设备总览多维筛选资产',
          description: '按关键词、机排、设备类型、在线状态与标签筛选目标资产。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '导出 Excel (.xlsx) 资产表格',
          description: '点击「导出 Excel (.xlsx)」一键下载当前筛选结果用于汇报与盘点。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮按钮即可导出表格，或点「完成」结束引导',
        },
      ]);

    case 'module-topology':
      return build(tourId, '模块引导 · 机房拓扑透视', [
        {
          id: 'mod-topo-view',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="view-switch"]',
          title: '2D 平面图与 3D 全景切换',
          description: '2D 平面图适合规划布局与点击机柜，3D 全景支持立体漫游与右键查看单设备跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
        },
        {
          id: 'mod-topo-layout',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'topology:write',
          target: '[data-tour="layout-edit"]',
          title: '编辑布局与新建机排',
          description: '在此进入 2D 草稿编辑（支持拖拽、清理演示机排与 Ctrl+Z/Y 撤销重做）或新建真实机排，改完务必点「保存修改」。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-topo-collect',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '一键采集全机房状态',
          description: '立即触发全部真实设备的在线状态、温度与硬件健康轮询（演示设备自动跳过）。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '可直接点击立即触发采集，或点「下一步」看全局搜索',
        },
        {
          id: 'mod-topo-search',
          tab: 'topology',
          target: '[data-tour="global-search"]',
          title: '全局资产快速定位',
          description: '按设备名、IP、型号、SN、使用人或标签快速定位机柜与设备。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-nettopo':
      return build(tourId, '模块引导 · 网络拓扑', [
        {
          id: 'mod-nettopo-layout',
          tab: 'nettopo',
          target: '[data-tour="nettopo-layout"]',
          title: '切换布局视图与连线样式',
          description: '一键切换「拓扑视图 / 机柜分组」与「直线 / 折线」，便于按逻辑层级或物理机柜梳理互联结构。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换视图或线型体验，再点「下一步」',
        },
        {
          id: 'mod-nettopo-export',
          tab: 'nettopo',
          target: '[data-tour="nettopo-export"]',
          title: '导出 SVG / PNG 拓扑图',
          description: '支持将当前画布导出为高清矢量 SVG 或 PNG 图像用于汇报存档。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-cabling':
      return build(tourId, '模块引导 · 网口接线', [
        {
          id: 'mod-cabling-filters',
          tab: 'cabling',
          target: '[data-tour="cabling-filters"]',
          title: '多维检索与过滤物理连线',
          description: '按设备/端口关键词、在用/预留/故障状态、网口类型、速率以及是否只看外部端点精准筛选接线。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-discover',
          tab: 'cabling',
          permission: 'cabling:write',
          target: '[data-tour="cabling-discover"]',
          title: '自动发现连线 (LLDP/MAC)',
          description: '给交换机配好 SSH/Telnet 后点击这里，可先一键同步网口与 MAC，再运行 LLDP/MAC 自动发现并核对写入。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮按钮可立即打开自动发现弹窗，或点「下一步」看导出入口',
        },
        {
          id: 'mod-cabling-export',
          tab: 'cabling',
          target: '[data-tour="cabling-export"]',
          title: '导出接线清单 CSV',
          description: '一键将当前筛选后的网口接线表导出为 CSV 文件用于现场理线核对。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-devices':
      return build(tourId, '模块引导 · 设备总览', [
        {
          id: 'mod-devices-filters',
          tab: 'devices',
          target: '[data-tour="devices-filters"]',
          title: '多维搜索与筛选设备资产',
          description: '按关键词、机排、设备类型、在线状态和标签快速检索全机房设备，右侧还支持自定义列与拖拽列宽。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '导出 Excel (.xlsx) 表格',
          description: '一键将当前筛选结果导出为 Excel 资产台账。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击可立即导出表格，或点「完成」结束引导',
        },
      ]);

    case 'module-alerts':
      return build(tourId, '模块引导 · 告警监控', [
        {
          id: 'mod-alerts-tabs',
          tab: 'alerts',
          target: '[data-tour="alerts-tabs"]',
          title: '告警状态页签与分级筛选',
          description: '在「活跃告警 / 已恢复 / 已忽略」页签间切换，结合严重级别、故障类型与机排快速定位异常。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-alerts-refresh',
          tab: 'alerts',
          target: '[data-tour="alerts-refresh"]',
          title: '即时刷新告警列表',
          description: '故障处理或采集完成后，点击「刷新」立即核验告警最新状态。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击「刷新」体验，或点「完成」结束引导',
        },
      ]);

    case 'module-audit':
      return build(tourId, '模块引导 · 审计追踪', [
        {
          id: 'mod-audit-filters',
          tab: 'audit',
          permission: 'audit:read',
          target: '[data-tour="audit-filters"]',
          title: '审计检索与时间范围过滤',
          description: '支持按操作人/IP 关键词、操作行为、目标对象类型、成功/失败状态及自定义时间范围精准溯源。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-users':
      return build(tourId, '模块引导 · 成员管理', [
        {
          id: 'mod-users-matrix',
          tab: 'users',
          permission: 'user:manage',
          target: '[data-tour="users-matrix"]',
          title: '查看角色与模块权限矩阵',
          description: '点击「权限矩阵」总览三大内置角色的能力范围以及高敏凭据访问权限边界。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '可直接点击打开权限矩阵弹窗，或点「下一步」看新建成员按钮',
        },
        {
          id: 'mod-users-create',
          tab: 'users',
          permission: 'user:manage',
          target: '[data-tour="users-create"]',
          title: '新建团队成员账号',
          description: '点击「新建成员」配置账号、角色与可选的细粒度自定义权限。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮按钮即可打开新建成员弹窗',
        },
      ]);

    case 'module-tags':
      return build(tourId, '模块引导 · 标签管理', [
        {
          id: 'mod-tags-header',
          tab: 'tags',
          target: '[data-tour="tags-header"]',
          title: '用彩色业务标签归类资产',
          description: '标签会以彩色徽标展示在机柜 U 位视图中，并可用于机房全局搜索、网络拓扑与设备总览的快速筛选。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-tags-create',
          tab: 'tags',
          permission: 'tag:write',
          target: '[data-tour="tags-create"]',
          title: '新建自定义业务标签',
          description: '点击「新建标签」设置标签名称与徽标颜色（如 生产环境、核心交换、AI计算）。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮的「新建标签」即可立即创建',
        },
      ]);

    case FULL_WALKTHROUGH_TOUR_ID:
    default: {
      if (user.role === 'viewer') {
        return build(FULL_WALKTHROUGH_TOUR_ID, '全流程跨页核心导览', [
          {
            id: 'full-view-switch',
            tab: 'topology',
            requireTopology2D: true,
            target: '[data-tour="view-switch"]',
            title: '切换 2D 平面图与 3D 全景',
            description:
              '2D 适合俯视机房与点击机柜查看 U 位；3D 支持左键旋转、右键平移、滚轮缩放，右键点设备查看其跳线。',
            placement: 'bottom',
            interactionMode: 'info',
            actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
          },
          {
            id: 'full-global-search',
            tab: 'topology',
            target: '[data-tour="global-search"]',
            title: '全局搜索一键定位资产',
            description: '输入设备名、管理 IP、BMC IP、型号、SN、使用人或标签，点击结果直接高亮并定位机柜。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-nettopo-layout',
            tab: 'nettopo',
            target: '[data-tour="nettopo-layout"]',
            title: '网络拓扑视图与连线样式',
            description: '已自动跳转到「网络拓扑」，可切换「拓扑视图 / 机柜分组」与「直线 / 折线」查看互联关系。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-nettopo-export',
            tab: 'nettopo',
            target: '[data-tour="nettopo-export"]',
            title: '导出高清网络拓扑图',
            description: '支持一键将当前网络拓扑导出为 SVG 或 PNG 图片用于汇报与归档。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-devices-filters',
            tab: 'devices',
            target: '[data-tour="devices-filters"]',
            title: '多维筛选全机房设备',
            description: '已自动跳转到「设备总览」，可按关键词、机排、设备类型、在线状态与标签筛选资产。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-devices-export',
            tab: 'devices',
            target: '[data-tour="devices-export"]',
            title: '导出 Excel (.xlsx) 资产表格',
            description: '点击即可将当前筛选后的设备清单导出为 Excel 表格。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-guide-trigger',
            target: '[data-tour="guide-trigger"]',
            title: '随时重新打开操作向导',
            description: '后续随时点击顶栏「操作向导」查看上手清单、按模块开启气泡引导或查阅常见排错 FAQ。',
            placement: 'bottom',
            interactionMode: 'info',
          },
        ]);
      }

      return build(FULL_WALKTHROUGH_TOUR_ID, '全流程跨页核心导览', [
        {
          id: 'full-view-switch',
          tab: 'topology',
          requireTopology2D: true,
          target: '[data-tour="view-switch"]',
          title: '2D 平面图与 3D 全景切换',
          description:
            '2D 平面图适合规划布局与点击进入机排/机柜；3D 全景支持立体浏览与右键设备查看跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
        },
        {
          id: 'full-layout-edit',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'topology:write',
          target: '[data-tour="layout-edit"]',
          title: '编辑布局与新建机排',
          description:
            '进入「编辑布局」可拖动机排/机柜或清理演示机排，也可点击「新建机排」规划真实机柜；改完务必点击「保存修改」。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-global-collect',
          tab: 'topology',
          requireTopology2D: true,
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '一键采集全机房状态',
          description:
            '触发后台立即轮询全部真实设备的在线状态、电源、进风口温度与硬件健康（演示设备自动跳过）。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-global-search',
          tab: 'topology',
          target: '[data-tour="global-search"]',
          title: '全局搜索一键定位资产',
          description: '输入设备名、管理 IP、BMC IP、型号、序列号 SN、使用人或标签即可秒级定位机柜与设备。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-cabling-discover',
          tab: 'cabling',
          permission: 'cabling:write',
          target: '[data-tour="cabling-discover"]',
          title: '自动发现连线 (LLDP/MAC)',
          description:
            '已自动跳转到「网口接线」：交换机配好 SSH/Telnet 后，点击这里可一键同步网口并运行 LLDP/MAC 自动发现连线。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-nettopo-layout',
          tab: 'nettopo',
          target: '[data-tour="nettopo-layout"]',
          title: '网络拓扑自动出图与视图切换',
          description:
            '已自动跳转到「网络拓扑」：根据网口接线自动绘制互联拓扑，支持切换「拓扑视图 / 机柜分组」和「直线 / 折线」。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-nettopo-export',
          tab: 'nettopo',
          target: '[data-tour="nettopo-export"]',
          title: '导出 SVG / PNG 拓扑图',
          description: '支持将当前筛选的网络拓扑导出为矢量 SVG 或高清 PNG。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-devices-filters',
          tab: 'devices',
          target: '[data-tour="devices-filters"]',
          title: '设备总览多维筛选',
          description: '已自动跳转到「设备总览」：按关键词、机排、设备类型、在线状态和标签快速盘点全机房资产。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '导出 Excel (.xlsx) 资产台账',
          description: '一键将当前筛选出的设备列表导出为 Excel 表格用于盘点与汇报。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-alerts-tabs',
          tab: 'alerts',
          target: '[data-tour="alerts-tabs"]',
          title: '告警状态追踪与闭环处置',
          description:
            '已自动跳转到「告警监控」：按「活跃告警 / 已恢复 / 已忽略」与告警等级、类型聚焦排查异常设备与故障链路。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-guide-trigger',
          target: '[data-tour="guide-trigger"]',
          title: '随时重新打开操作向导',
          description:
            '后续随时点击顶栏「操作向导」，可查看上手清单进度、针对单个任务或模块启动专属气泡引导，或查阅常见排错 FAQ。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);
    }
  }
}

export function tourDisruptsTopologyEdit(steps: TourStepConfig[]): boolean {
  return steps.some(
    (step) => Boolean(step.requireTopology2D) || (step.tab !== undefined && step.tab !== 'topology')
  );
}
