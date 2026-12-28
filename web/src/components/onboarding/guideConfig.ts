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

export type TourStepAction =
  | 'topology:2d'
  | 'topology:2d-force'
  | 'topology:enter-edit'
  | 'topology:exit-edit-if-clean'
  | 'topology:open-first-rack'
  | 'topology:close-drawer'
  | 'topology:close-drawer-if-clean'
  | 'cabling:open-discover'
  | 'cabling:close-discover'
  | 'cabling:close-discover-if-clean'
  | 'users:open-create'
  | 'users:close-create'
  | 'users:close-create-if-clean';

export interface TourCommand {
  action: TourStepAction;
  nonce: number;
}

export interface TourStepConfig {
  id: string;
  target: string;
  title: string;
  description: string;
  tab?: GuideAppTab;
  stepAction?: TourStepAction;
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
      title: '系统管理员 · 沉浸式实操向导',
      subtitle: '自动跳转页面并深入功能内部，一步步带你完成全流程操作',
      description:
        '您拥有 RackOps 全部管理权限。点击引导后，系统不仅会跨页跳转，还会带你进入 2D 编辑布局态、机柜 U 位抽屉、LLDP 自动发现弹窗与新增成员表单，手把手演示每一步怎么点。',
      steps: [
        { title: '账号安全与 RBAC 分权', desc: '改密、查阅权限矩阵并打开新增成员弹窗演示角色与高敏权限配置。' },
        { title: '编辑机房布局完整流程', desc: '进入 2D 编辑态依次演示新增机排、删演示排、加/拖/删机柜与保存。' },
        { title: '机柜抽屉录入与管理设备', desc: '打开机柜抽屉演示 U 位视图、添加设备、编辑机柜、遥测终端与搜索。' },
        { title: '硬件采集与告警闭环', desc: '触发全机房一键采集，并跨页前往告警监控核查异常原因。' },
        { title: '网口自动发现与网络拓扑', desc: '打开 LLDP/MAC 发现弹窗演示补采与审核，再跳网络拓扑导出出图。' },
      ],
    };
  }

  if (user.role === 'operator') {
    return {
      role: 'operator',
      title: '运维工程师 · 沉浸式实操向导',
      subtitle: '自动深入高频运维界面，手把手走通完整作业流程',
      description:
        '您具备机房拓扑、设备维护、网口接线、告警处置与远程终端权限。开启向导后系统会直接带您进入机柜抽屉、LLDP 发现弹窗与告警视图，支持亲手点击高亮按钮或点「下一步」跟着演示走通全流程。',
      steps: [
        { title: '2D / 3D 视图与全局搜索', desc: '演示平面图/3D 切换与关键词秒级定位机柜和设备。' },
        { title: '机柜抽屉 U 位与设备管理', desc: '打开机柜抽屉依次演示 U 位拖拽、添加设备、硬件遥测与远程终端。' },
        { title: '网口自动发现与网络拓扑', desc: '打开自动发现弹窗演示补采 MAC 与预览审核，再跳网络拓扑出图。' },
        { title: '告警闭环与现场排障', desc: '演示告警状态页签筛选、刷新核验与机柜终端直连。' },
      ],
    };
  }

  return {
    role: 'viewer',
    title: '只读查看者 · 沉浸式浏览向导',
    subtitle: '自动进入机柜视图、网络拓扑与设备总览，一步步熟悉查阅与导出',
    description:
      '您可以随时巡览 2D / 3D 机房视图、打开机柜查看 U 位与硬件状态、查阅网络拓扑并导出设备台账。启动引导后系统会带您逐步体验每个查阅流程。',
    steps: [
      { title: '2D / 3D 与机柜 U 位视图', desc: '演示切换 2D/3D 并打开机柜抽屉查看只读 U 位、3D 透视与遥测详情。' },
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
        title: '账号安全与 RBAC 成员分权',
        summary: '修改默认管理员密码，并进入新增成员弹窗按角色与高敏权限创建同事账号。',
        tips: [
          '启动引导将依次带你查看改密入口、权限矩阵，并打开「新建成员」弹窗讲解角色与高敏权限点。',
          '也可点击「直接改密」立即修改密码，修改成功后本步骤自动标为完成。',
        ],
        completed: manualSet.has(ADMIN_ACCOUNT_SECURITY_STEP_ID),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: userBadge,
        tourId: 'checklist-admin-security',
        actions: [
          { label: '实操引导', type: 'start_tour', tourId: 'checklist-admin-security' },
          { label: '直接改密', type: 'open_change_password' },
        ],
      },
      {
        id: 'admin-room-layout',
        step: 2,
        title: '搭建真实机房布局（清理演示数据）',
        summary: '进入 2D 编辑布局完整体验新增机排、删演示排、加/拖/删机柜与保存修改。',
        tips: [
          '点击引导将直接带你进入 2D 编辑态，一步步演示新增机排、删除演示排、添加机柜、拖动/删除机柜、撤销重做与保存。',
          '系统自动检测：剩余演示设备为 0 且真实机柜数大于 0 时自动完成。',
        ],
        completed: Boolean(metrics && metrics.demoDeviceCount === 0 && metrics.totalRacks > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: layoutBadge,
        tourId: 'checklist-admin-layout',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-admin-layout' }],
      },
      {
        id: 'admin-real-devices',
        step: 3,
        title: '在机柜中录入与管理设备',
        summary: '打开机柜 U 位详情抽屉，走通添加设备、编辑机柜、硬件遥测、远程终端与全局搜索。',
        tips: [
          '点击引导会帮你打开机柜抽屉，逐步演示 U 位/3D 视图、两步添加设备、编辑机柜、设备详情面板与全局秒搜。',
          '系统自动检测：录入至少 1 台非演示真实设备后自动完成。',
        ],
        completed: Boolean(metrics && metrics.realDeviceCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: realDeviceBadge,
        tourId: 'checklist-admin-devices',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-admin-devices' }],
      },
      {
        id: 'admin-first-collect',
        step: 4,
        title: '完成首次硬件状态采集',
        summary: '对真实设备执行首次采集，并前往告警监控核查采集结果与异常原因。',
        tips: [
          '点击「一键采集」立即轮询全部真实设备（带 [demo] 演示设备会被自动跳过），异常可在告警监控核查。',
          '系统自动检测：至少 1 台真实设备成功产出采集时间戳后自动完成。',
        ],
        completed: Boolean(metrics && metrics.collectedRealCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: collectBadge,
        tourId: 'checklist-admin-collect',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-admin-collect' }],
      },
      {
        id: 'admin-ports-links',
        step: 5,
        title: '网口自动发现与网络拓扑生成',
        summary: '打开 LLDP/MAC 自动发现弹窗演示补采与预览审核，再跨页查看并导出网络拓扑。',
        tips: [
          '点击引导会带你打开自动发现窗口演示「补采缺失 MAC 并重扫」与候选连线审核，再自动跳网络拓扑演示布局与导出。',
          '系统自动检测：存在至少 1 条不涉及演示设备的真实连线后自动完成。',
        ],
        completed: Boolean(metrics && metrics.realLinkCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: linkBadge,
        tourId: 'checklist-admin-cabling',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-admin-cabling' }],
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
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-op-views' }],
      },
      {
        id: 'op-device-collect',
        step: 2,
        title: '掌握机柜 U 位管理、设备录入与详情控制台',
        summary: '打开机柜抽屉一步步熟悉 U 位视图、添加设备、编辑机柜、硬件遥测与远程终端。',
        tips: [
          '点击引导自动打开机柜抽屉，依次带你熟悉 U 位拖拽移位、两步添加设备与设备详情面板。',
          '修改设备 IP 或凭据后先点「连通性校验」，确认无误再触发「一键采集」。',
        ],
        completed: manualSet.has('op-device-collect'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: devBadge,
        tourId: 'checklist-op-device-collect',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-op-device-collect' }],
      },
      {
        id: 'op-cabling-nettopo',
        step: 3,
        title: '掌握网口自动发现与网络拓扑出图',
        summary: '打开 LLDP/MAC 自动发现弹窗演示补采与审核，再跨页到网络拓扑核对并导出。',
        tips: [
          '操作顺序：交换机配 SSH → 网口接线打开自动发现补采 MAC 与预览应用 → 到「网络拓扑」检查互联图。',
          '网口详情中的对端链接可一键跳转 3D 视图并高亮该条跳线两端。',
        ],
        completed: manualSet.has('op-cabling-nettopo'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: linkBadge,
        tourId: 'checklist-op-cabling',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-op-cabling' }],
      },
      {
        id: 'op-alerts-console',
        step: 4,
        title: '掌握告警处置与 WebSSH / Telnet 远程终端',
        summary: '快速定位告警根因并执行忽略/恢复处置，必要时进入机柜详情直连终端排查。',
        tips: [
          '在「告警监控」按活跃/已恢复/已忽略页签和等级、类型筛选异常，处理完可即时刷新核验。',
          '引导最后会带你打开机柜抽屉定位右侧设备详情中的 WebSSH / Telnet 远程终端入口。',
        ],
        completed: manualSet.has('op-alerts-console'),
        autoDetected: false,
        canManualToggle: true,
        tourId: 'checklist-op-alerts',
        actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-op-alerts' }],
      },
    ];
  }

  return [
    {
      id: 'viewer-views-3d',
      step: 1,
      title: '熟悉 2D / 3D 视图与机柜只读 U 位抽屉',
      summary: '体验 2D/3D 切换并打开机柜详情抽屉，查看 U 位分布、3D 透视与设备硬件遥测。',
      tips: [
        '点击引导将带你切换视角并打开机柜抽屉，逐项认识只读 U 位图、设备遥测与全局搜索。',
        '3D 全景操作：左键拖动旋转、右键拖动平移、滚轮缩放、左键点设备看详情、右键点设备显示跳线。',
      ],
      completed: manualSet.has('viewer-views-3d'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-views',
      actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-viewer-views' }],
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
      actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-viewer-search' }],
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
      actions: [{ label: '实操引导', type: 'start_tour', tourId: 'checklist-viewer-topo-export' }],
    },
  ];
}

const ALL_MODULE_GUIDES: ModuleGuideItem[] = [
  {
    id: 'topology',
    title: '机房拓扑透视',
    purpose: '通过 2D 机房平面图、机排正视图和 3D 全景模型管理机柜布局、U 位资产与硬件运行态势。',
    tips: [
      '2D「编辑布局」支持拖拽机排/机柜、添加/删除机柜、Ctrl+Z/Y 撤销重做，改完必须点「保存修改」落库。',
      '点击机柜打开 U 位抽屉可添加设备、拖拽调 U 位、查看带外温度与磁盘健康并直连 WebSSH/BMC。',
      '3D 全景下左键旋转、右键平移、滚轮缩放；右键点击设备可高亮其全部跳线。',
    ],
    tourId: 'module-topology',
    actionLabel: '实操引导',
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
    actionLabel: '实操引导',
  },
  {
    id: 'cabling',
    title: '网口接线',
    purpose: '统一管理服务器、交换机、存储的物理端口、MAC 地址与线缆连接，提供 LLDP/MAC 自动发现。',
    tips: [
      '标准顺序：交换机配 SSH/Telnet → 打开「自动发现连线 (LLDP/MAC)」补采 MAC 并预览审核 → 批量写入。',
      '支持按状态、网口类型、速率与外部端点快速筛选，并可一键导出 CSV 清单。',
      '列表中的定位按钮可直接跳转到 3D 视图并聚焦该条跳线及两端设备。',
    ],
    tourId: 'module-cabling',
    actionLabel: '实操引导',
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
    actionLabel: '实操引导',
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
    actionLabel: '实操引导',
  },
  {
    id: 'audit',
    title: '审计追踪',
    permission: 'audit:read',
    purpose: '全量记录用户登录登出、拓扑变更、资产增删、高敏凭据读取与权限修改操作。',
    tips: [
      '支持按操作人/IP 关键词、动作类型、目标类型、结果状态与时间区间组合过滤。',
      '读取设备明文凭据、重置成员密码、强制下线等敏感操作均带有来源 IP 与详情留痕。',
      '排查误操作或变更回溯时，可展开对应记录核对变更摘要。',
    ],
    tourId: 'module-audit',
    actionLabel: '实操引导',
  },
  {
    id: 'users',
    title: '成员管理',
    permission: 'user:manage',
    purpose: '维护团队成员账号生命周期、角色授权、细粒度权限微调、密码重置与强制下线。',
    tips: [
      '点击「权限矩阵」可一眼核对系统管理员、运维工程师、只读查看者三大角色的模块权限边界。',
      '点击「新建成员」打开表单可选择预设角色并按需叠加细粒度自定义权限（注意高敏凭据权限）。',
      '回收权限或成员离职时，禁用账号并点击「强制下线」可令旧登录令牌立即失效。',
    ],
    tourId: 'module-users',
    actionLabel: '实操引导',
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
    actionLabel: '实操引导',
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
        '请按顺序操作：① 先给交换机配置好 SSH/Telnet 凭据；② 在「网口接线」点击「自动发现连线 (LLDP/MAC)」先补采缺失 MAC 并重扫，再预览确认写入连线。',
        '若目标交换机未开启 LLDP 或部分口连向机房外设备，可在网口接线页手工补充连线，并检查网络拓扑页是否启用了过严的筛选条件。',
      ],
      relatedAction: {
        label: canCablingWrite ? '启动网口发现实操引导' : '查看网口与网络拓扑引导',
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
        ? { label: '启动编辑布局完整引导', type: 'start_tour', tourId: 'checklist-admin-layout' }
        : undefined,
    },
    {
      id: 'faq-clean-demo',
      question: '如何手动清理系统自带的演示机房数据？',
      answers: [
        '为避免误删已录入的真实资产，平台不提供一键清空按钮，推荐通过 2D 布局编辑安全清理。',
        '进入「机房拓扑」2D 平面图 → 点击工具栏「编辑布局」→ 点击演示机排橙色标签右侧红色 × 删除整排（或单独删机柜）→ 新增您的真实机排 → 点击「保存修改」生效。',
      ],
      relatedAction: canTopologyWrite
        ? { label: '启动布局清理实操引导', type: 'start_tour', tourId: 'checklist-admin-layout' }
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

/** 流程 A：编辑机房布局完整实操流程 */
function buildLayoutEditFlowSteps(): TourStepConfig[] {
  return [
    {
      id: 'layout-step-enter',
      tab: 'topology',
      stepAction: 'topology:2d',
      permission: 'topology:write',
      target: '[data-tour="layout-enter-edit"]',
      title: '点击进入 2D 编辑布局',
      description:
        '点击「编辑布局」进入 2D 布局编辑态，可调整机排位置、添加或删除机柜、以及清理自带演示机排。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮的「编辑布局」进入，或点「下一步」自动进入编辑界面',
    },
    {
      id: 'layout-step-add-row',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-add-row"]',
      title: '在编辑态新增机排',
      description:
        '需要新增一排机柜时点击右上角「新增机排」，可设置排名称、编号前缀（如 C）、机柜数量、默认 U 高与正面朝向。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-row-label',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-row-label"]',
      title: '移动整排 / 删除整排（清理演示机排）',
      description:
        '按住橙色机排标签拖拽可整排按网格吸附移动；点击标签右侧红色 × 可删除整排——清理自带演示机排就点这里！',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-add-rack',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-add-rack"]',
      title: '如何添加机柜',
      description:
        '点击任意机排末尾的绿色虚线「+ 添加机柜」框，即可在该排尾部快速追加一台 42U 机柜（本地草稿，随时可撤销）。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '你现在就可以点击试试追加机柜，或直接点「下一步」继续看',
    },
    {
      id: 'layout-step-drag-rack',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-rack-card"]',
      title: '如何拖动单个机柜',
      description: '按住任意机柜卡片拖动，可在机排内（甚至跨排）按整格吸附灵活调整机柜位置。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-delete-rack',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-delete-rack"]',
      title: '如何删除单个机柜',
      description: '点击机柜卡片右上角红色 × 并在确认框中确认，即可从当前布局草稿中移除该机柜（保存后生效）。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-undo-redo',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-undo-redo"]',
      title: '撤销 / 重做防误操作',
      description: '编辑期间删错机柜或拖歪位置不用慌，随时点击「撤销 / 重做」（或按 Ctrl+Z / Ctrl+Y）快速回退。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-save-discard',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-save-discard"]',
      title: '保存修改或放弃修改（最关键！）',
      description:
        '所有编辑仅暂存在本地草稿中，务必点击蓝色「保存修改」一次性落库生效；若本次只是跟着向导体验，点「放弃修改」或直接点「完成」即可安全退出。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

/** 流程 B：机柜抽屉内录入与管理设备完整实操流程 */
function buildRackDeviceFlowSteps(): TourStepConfig[] {
  return [
    {
      id: 'device-step-open-rack',
      tab: 'topology',
      stepAction: 'topology:2d',
      target: '[data-tour="first-rack-card"]',
      title: '点击机柜打开 U 位管理抽屉',
      description: '在 2D 机房平面图中单击任意机柜卡片，即可滑出该机柜的 42U 标尺与设备详情抽屉。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮机柜打开，或点「下一步」自动帮你打开第一个机柜',
    },
    {
      id: 'device-step-rack-view-tabs',
      tab: 'topology',
      stepAction: 'topology:open-first-rack',
      target: '[data-tour="rack-view-tabs"]',
      title: '认识「U 位视图 / 3D 透视」与拖拽移位',
      description:
        '左侧展示 42U 标尺与设备堆叠，可随时切到机柜 3D 透视；管理员/运维员按住设备行首 U 标签可上下拖拽直接换 U 位（冲突自动拦截）。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击切换 U位视图 / 3D透视 体验，再点「下一步」',
    },
    {
      id: 'device-step-add-device',
      tab: 'topology',
      stepAction: 'topology:open-first-rack',
      permission: 'device:write',
      target: '[data-tour="rack-add-device"]',
      title: '点击「添加设备」两步录入资产与凭据',
      description:
        '点击「添加设备」采用两步录入法：① 选设备 U 高度并在机柜条上点选空 U 位（冲突实时标红）；② 填管理 IP、BMC IP 与 SSH/Redfish 凭据，建议先点「连通性校验」再保存。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'device-step-edit-rack',
      tab: 'topology',
      stepAction: 'topology:open-first-rack',
      permission: 'topology:write',
      target: '[data-tour="rack-edit-btn"]',
      title: '编辑机柜属性（名称 / 总 U 数）',
      description: '点击「编辑机柜」可修改机柜名称、总容量 U 数（如 42U / 47U）以及机柜说明备注。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'device-step-detail-panel',
      tab: 'topology',
      stepAction: 'topology:open-first-rack',
      target: '[data-tour="rack-device-detail"]',
      title: '查看设备详情、硬件遥测、远程终端与网口',
      description:
        '点击左侧任意设备后，右侧可查看温度/电源/磁盘遥测、按需探测 OS 环境、一键打开 WebSSH/Telnet 终端或直达 BMC，并可管理物理网卡与跳线。',
      placement: 'left',
      interactionMode: 'info',
    },
    {
      id: 'device-step-global-search',
      tab: 'topology',
      stepAction: 'topology:close-drawer',
      target: '[data-tour="global-search"]',
      title: '回到机房视图全局秒搜定位',
      description:
        '设备录入后，随时在全局搜索输入名称、IP、型号、序列号、使用人或标签即可定位；2D 直接打开机柜，3D 直接高亮设备块。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

/** 流程 C：网口自动发现与网络拓扑生成完整实操流程 */
function buildCablingAndNettopoSteps(): TourStepConfig[] {
  return [
    {
      id: 'cabling-step-discover-btn',
      tab: 'cabling',
      stepAction: 'cabling:close-discover',
      permission: 'cabling:write',
      target: '[data-tour="cabling-discover"]',
      title: '点击「自动发现连线 (LLDP/MAC)」',
      description:
        '给交换机和服务器配好 SSH/BMC 凭据后，点击这里打开只读自动发现窗口（绝不会修改现网交换机配置）。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮按钮打开，或点「下一步」自动帮你打开自动发现窗口',
    },
    {
      id: 'cabling-step-discover-header',
      tab: 'cabling',
      stepAction: 'cabling:open-discover',
      permission: 'cabling:write',
      target: '[data-tour="discover-header-actions"]',
      title: '检查主机 MAC 就绪度与补采/重扫',
      description:
        '若上方提示部分主机缺业务网卡或 BMC MAC，先点这里「补采缺失 MAC 并重扫」，系统会并发同步端口 MAC 后重新只读抓取交换机 LLDP 与 MAC 表。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'cabling-step-discover-body',
      tab: 'cabling',
      stepAction: 'cabling:open-discover',
      permission: 'cabling:write',
      target: '[data-tour="discover-body"]',
      title: '预览审核候选连线并确认应用',
      description:
        '这里按「可新增 / 冲突（勾选将覆盖）/ 已一致」分类展示匹配到的物理连线。逐条勾选核对无误后，点右下角「确认生成网线」批量落库。',
      placement: 'top',
      interactionMode: 'info',
    },
    {
      id: 'cabling-step-nettopo-layout',
      tab: 'nettopo',
      target: '[data-tour="nettopo-layout"]',
      title: '跨页前往「网络拓扑」切换布局视角',
      description:
        '连线落库后自动在此生成网络拓扑图，可一键切换「拓扑视图 / 机柜分组」与「直线 / 折线」，点击任意节点还能反向定位到 3D 机柜跳线。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击切换拓扑视图/机柜分组或直线/折线体验',
    },
    {
      id: 'cabling-step-nettopo-export',
      tab: 'nettopo',
      target: '[data-tour="nettopo-export"]',
      title: '导出高清拓扑图（SVG / PNG）',
      description: '支持一键导出矢量 SVG 或高清 PNG 拓扑图，方便写入机房交付文档与汇报材料。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

/** 流程 D：账号安全与 RBAC 成员分权完整实操流程 */
function buildUsersRbacSteps(includePasswordStep: boolean): TourStepConfig[] {
  const steps: TourStepConfig[] = [];
  if (includePasswordStep) {
    steps.push({
      id: 'security-step-user-menu',
      target: '[data-tour="user-menu"]',
      title: '修改默认管理员密码',
      description:
        '首次部署默认账号为 admin / admin123，请点击右上角个人菜单选择「修改密码」立即更换强密码。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击右上角账号按钮展开菜单，或点「下一步」前往成员管理',
    });
  }
  steps.push(
    {
      id: 'security-step-users-matrix',
      tab: 'users',
      stepAction: 'users:close-create',
      permission: 'user:manage',
      target: '[data-tour="users-matrix"]',
      title: '查看 RBAC 角色与权限矩阵',
      description:
        '点击「权限矩阵」可总览系统管理员、运维工程师、只读查看者 3 种预设角色的默认权限边界。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'security-step-users-create',
      tab: 'users',
      stepAction: 'users:close-create',
      permission: 'user:manage',
      target: '[data-tour="users-create"]',
      title: '点击「新建成员」创建同事账号',
      description: '点击「新建成员」进入账号创建弹窗，为团队同事分配独立账号与岗位权限。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮的「新建成员」，或点「下一步」自动帮你打开创建弹窗',
    },
    {
      id: 'security-step-user-form-role',
      tab: 'users',
      stepAction: 'users:open-create',
      permission: 'user:manage',
      target: '[data-tour="user-form-role"]',
      title: '在弹窗中配置角色与高敏权限点',
      description:
        '选择预设角色后可开启「自定义权限」按需勾选细粒度权限点；注意「设备凭据访问（查看明文 SSH/BMC 密码）」为高敏权限，仅建议授给核心管理员，填完点「确认创建」即可生效。',
      placement: 'top',
      interactionMode: 'info',
    }
  );
  return steps;
}

export function getTourScenario(user: User, tourId: string = FULL_WALKTHROUGH_TOUR_ID): GuideTourScenario {
  const build = (id: string, title: string, steps: TourStepConfig[]): GuideTourScenario => ({
    id,
    title,
    steps: filterByPermission(user, steps),
  });

  switch (tourId) {
    case 'checklist-admin-security':
      return build(tourId, '实操引导 · 账号安全与 RBAC 分权', buildUsersRbacSteps(true));

    case 'checklist-admin-layout':
      return build(tourId, '实操引导 · 2D 编辑机房布局完整流程', buildLayoutEditFlowSteps());

    case 'checklist-admin-devices':
    case 'checklist-op-device-collect':
      return build(tourId, '实操引导 · 机柜抽屉录入与管理设备', buildRackDeviceFlowSteps());

    case 'checklist-admin-collect':
      return build(tourId, '实操引导 · 硬件状态采集与告警闭环', [
        {
          id: 'collect-trigger',
          tab: 'topology',
          stepAction: 'topology:2d',
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '触发全机房一键采集',
          description:
            '系统默认每 5 分钟自动轮询真实设备，也可点击「一键采集」立即刷新在线状态、电源、温度与硬件健康（带 [demo] 演示设备会自动跳过）。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击「一键采集」触发采集，或点「下一步」前往告警监控核查结果',
        },
        {
          id: 'collect-alerts-check',
          tab: 'alerts',
          target: '[data-tour="alerts-tabs"]',
          title: '在告警监控核查采集与异常状态',
          description:
            '若设备出现凭据错误、网络不可达、高温或硬件告警，这里会按严重等级和故障类型聚合展示具体报错原因。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'collect-alerts-refresh',
          tab: 'alerts',
          target: '[data-tour="alerts-refresh"]',
          title: '刷新核验最新采集告警',
          description: '等待采集完成或修复故障后，点击「刷新」立即确认异常是否已消除。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击「刷新」体验，或点「完成」结束引导',
        },
      ]);

    case 'checklist-admin-cabling':
    case 'checklist-op-cabling':
      return build(tourId, '实操引导 · 网口自动发现与网络拓扑', buildCablingAndNettopoSteps());

    case 'checklist-op-views':
      return build(tourId, '实操引导 · 2D / 3D 视图与全局搜索', [
        {
          id: 'op-view-switch',
          tab: 'topology',
          stepAction: 'topology:2d',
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

    case 'checklist-op-alerts':
      return build(tourId, '实操引导 · 告警处置与远程终端', [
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
          actionHint: '可直接点击高亮的「刷新」按钮，或点「下一步」查看机柜远程终端入口',
        },
        {
          id: 'op-alerts-open-rack',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="first-rack-card"]',
          title: '进入机柜打开设备详情',
          description: '定位到告警设备所在机柜并单击打开 U 位抽屉，即可发起远程排障。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击机柜卡片，或点「下一步」自动帮你打开机柜抽屉',
        },
        {
          id: 'op-alerts-detail-console',
          tab: 'topology',
          stepAction: 'topology:open-first-rack',
          target: '[data-tour="rack-device-detail"]',
          title: '在设备详情拉起 WebSSH / Telnet 终端',
          description: '点选左侧任意设备后，在右侧设备详情面板点击终端按钮即可直接在浏览器内打开 WebSSH / Telnet 会话。',
          placement: 'left',
          interactionMode: 'info',
        },
      ]);

    case 'checklist-viewer-views':
      return build(tourId, '实操引导 · 2D / 3D 与只读机柜抽屉', [
        {
          id: 'viewer-view-switch',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 全景',
          description:
            '2D 适合俯视全局和进入机排视角；3D 支持左键拖动旋转、右键拖动平移、滚轮缩放、左键点设备看详情、右键点设备看跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
        },
        {
          id: 'viewer-open-rack',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="first-rack-card"]',
          title: '点击机柜查看只读 U 位视图',
          description: '单击任意机柜卡片即可展开机柜详情抽屉查看内部设备与温度状态。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击高亮机柜，或点「下一步」自动帮你打开',
        },
        {
          id: 'viewer-rack-view-tabs',
          tab: 'topology',
          stepAction: 'topology:open-first-rack',
          target: '[data-tour="rack-view-tabs"]',
          title: '浏览机柜 U 位视图与 3D 透视',
          description: '可随时在 2D U 位标尺图与机柜 3D 立体透视间切换，直观核对设备安装位置。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-rack-detail',
          tab: 'topology',
          stepAction: 'topology:open-first-rack',
          target: '[data-tour="rack-device-detail"]',
          title: '查看设备硬件遥测、配置与网口',
          description: '点击左侧任意设备即可在右侧查阅硬件配置、进风/CPU 温度、在线状态与物理网口对端。',
          placement: 'left',
          interactionMode: 'info',
        },
        {
          id: 'viewer-global-search-after',
          tab: 'topology',
          stepAction: 'topology:close-drawer',
          target: '[data-tour="global-search"]',
          title: '回到机房用全局搜索秒定位',
          description: '输入设备名、IP、型号、序列号 SN、使用人或标签即可快速找到设备所在机柜。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'checklist-viewer-search':
      return build(tourId, '实操引导 · 全局搜索快速定位', [
        {
          id: 'viewer-search-box',
          tab: 'topology',
          stepAction: 'topology:2d',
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
      return build(tourId, '实操引导 · 网络拓扑与设备导出', [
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
      if (hasPermission(user, 'topology:write')) {
        return build(tourId, '模块引导 · 机房拓扑与编辑布局', [
          {
            id: 'mod-topo-view',
            tab: 'topology',
            stepAction: 'topology:2d',
            target: '[data-tour="view-switch"]',
            title: '2D 平面图与 3D 全景切换',
            description: '2D 平面图适合规划布局与点击机柜，3D 全景支持立体漫游与右键查看单设备跳线。',
            placement: 'bottom',
            interactionMode: 'info',
            actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」进入编辑布局演示',
          },
          ...buildLayoutEditFlowSteps(),
        ]);
      }
      return build(tourId, '模块引导 · 机房拓扑透视', [
        {
          id: 'mod-topo-ro-view',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '2D 平面图与 3D 全景切换',
          description: '2D 适合俯视布局与点击机柜，3D 支持旋转/平移/缩放与右键查看单设备跳线。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        ...buildRackDeviceFlowSteps(),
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
      return build(tourId, '模块引导 · 网口接线与自动发现', [
        {
          id: 'mod-cabling-filters',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
          target: '[data-tour="cabling-filters"]',
          title: '多维检索与过滤物理连线',
          description: '按设备/端口关键词、在用/预留/故障状态、网口类型、速率以及是否只看外部端点精准筛选接线。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-discover-btn',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
          permission: 'cabling:write',
          target: '[data-tour="cabling-discover"]',
          title: '打开自动发现连线 (LLDP/MAC)',
          description: '给交换机配好 SSH/Telnet 后点击这里进入只读发现预览窗口。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击高亮按钮打开，或点「下一步」自动帮你打开',
        },
        {
          id: 'mod-cabling-discover-header',
          tab: 'cabling',
          stepAction: 'cabling:open-discover',
          permission: 'cabling:write',
          target: '[data-tour="discover-header-actions"]',
          title: '补采缺失 MAC 并重新扫描',
          description: '若主机缺少网卡或 BMC MAC，点此先并发补采 MAC 再重新抓取交换机 LLDP 与 MAC 表。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-discover-body',
          tab: 'cabling',
          stepAction: 'cabling:open-discover',
          permission: 'cabling:write',
          target: '[data-tour="discover-body"]',
          title: '勾选核对候选连线后批量应用',
          description: '按可新增/冲突/已一致逐条核对匹配结果，确认后点击右下角按钮批量写入连线。',
          placement: 'top',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-export',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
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
      return build(tourId, '模块引导 · 成员管理与 RBAC 分权', buildUsersRbacSteps(false));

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
            stepAction: 'topology:2d',
            target: '[data-tour="view-switch"]',
            title: '切换 2D 平面图与 3D 全景',
            description:
              '2D 适合俯视机房与点击机柜查看 U 位；3D 支持左键旋转、右键平移、滚轮缩放，右键点设备查看其跳线。',
            placement: 'bottom',
            interactionMode: 'info',
            actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
          },
          {
            id: 'full-viewer-rack',
            tab: 'topology',
            stepAction: 'topology:2d',
            target: '[data-tour="first-rack-card"]',
            title: '点击机柜查看 U 位与遥测',
            description: '点击任意机柜卡片可展开只读 U 位抽屉查看设备分布与实时健康状态。',
            placement: 'bottom',
            interactionMode: 'click-next',
            actionHint: '可直接点击机柜打开，或点「下一步」自动帮你打开',
          },
          {
            id: 'full-viewer-rack-tabs',
            tab: 'topology',
            stepAction: 'topology:open-first-rack',
            target: '[data-tour="rack-view-tabs"]',
            title: '机柜 U 位图与 3D 透视',
            description: '在机柜内部可随时切换 U 位标尺与 3D 透视，并在右侧查看选中设备的详细遥测与网口。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-global-search',
            tab: 'topology',
            stepAction: 'topology:close-drawer',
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
            description: '后续随时点击顶栏「操作向导」查看上手清单、按模块开启实操引导或查阅常见排错 FAQ。',
            placement: 'bottom',
            interactionMode: 'info',
          },
        ]);
      }

      return build(FULL_WALKTHROUGH_TOUR_ID, '全流程跨页核心导览', [
        {
          id: 'full-view-switch',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '2D 平面图与 3D 全景切换',
          description:
            '2D 平面图适合规划布局与点击进入机排/机柜；3D 全景支持立体浏览与右键设备查看跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D 体验，再点「下一步」',
        },
        {
          id: 'full-layout-enter',
          tab: 'topology',
          stepAction: 'topology:2d',
          permission: 'topology:write',
          target: '[data-tour="layout-enter-edit"]',
          title: '进入 2D 编辑布局规划机房',
          description:
            '点击「编辑布局」即可拖拽机排/机柜、添加或删除机柜及清理演示排（在「上手清单」中还可运行 8 步完整编辑实操引导）。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-open-rack',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="first-rack-card"]',
          title: '打开机柜管理 U 位与设备',
          description: '单击任意机柜可滑出 U 位管理抽屉，完成两步录入设备、拖拽调位与远程终端排障。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击机柜打开抽屉，或点「下一步」自动帮你打开预览',
        },
        {
          id: 'full-rack-add-device',
          tab: 'topology',
          stepAction: 'topology:open-first-rack',
          permission: 'device:write',
          target: '[data-tour="rack-add-device"]',
          title: '在机柜抽屉内两步添加设备',
          description: '抽屉内可先选空 U 位再录入管理 IP/BMC 凭据，并直接做连通性校验；右侧实时展示硬件遥测与网口。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-global-collect',
          tab: 'topology',
          stepAction: 'topology:close-drawer',
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '一键采集全机房状态',
          description:
            '触发后台立即轮询全部真实设备的在线状态、电源、进风口温度与硬件健康（演示设备自动跳过）。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-cabling-discover',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
          permission: 'cabling:write',
          target: '[data-tour="cabling-discover"]',
          title: '自动发现连线 (LLDP/MAC)',
          description:
            '已自动跳转到「网口接线」：交换机配好 SSH/Telnet 后，点击这里可先补采 MAC 再运行 LLDP/MAC 自动发现并核对写入。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-nettopo-layout',
          tab: 'nettopo',
          target: '[data-tour="nettopo-layout"]',
          title: '网络拓扑自动出图与视图切换',
          description:
            '已自动跳转到「网络拓扑」：根据网口接线自动绘制互联拓扑，支持切换「拓扑视图 / 机柜分组」和「直线 / 折线」并导出 SVG/PNG。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '设备总览筛选与导出 Excel',
          description: '已自动跳转到「设备总览」：多维筛选资产后一键导出 .xlsx 台账报表。',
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
          title: '随时启动各环节实操引导',
          description:
            '后续随时点击顶栏「操作向导」，在「上手清单」或「分模块指南」中点任意任务即可手把手带您走通完整内部操作流程。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);
    }
  }
}

export function tourDisruptsTopologyEdit(steps: TourStepConfig[]): boolean {
  return steps.some(
    (step) =>
      step.stepAction === 'topology:2d' ||
      step.stepAction === 'topology:open-first-rack' ||
      (step.tab !== undefined && step.tab !== 'topology')
  );
}
