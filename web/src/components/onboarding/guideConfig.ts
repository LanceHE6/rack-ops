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
  | 'topology:open-row-modal'
  | 'topology:close-row-modal-if-clean'
  | 'topology:open-first-rack'
  | 'topology:close-drawer'
  | 'topology:close-drawer-if-clean'
  | 'topology:open-placement'
  | 'topology:open-device-basic'
  | 'topology:open-device-network'
  | 'topology:close-device-submodals-if-clean'
  | 'topology:select-first-device'
  | 'cabling:open-discover'
  | 'cabling:close-discover'
  | 'cabling:close-discover-if-clean'
  | 'alerts:open-first-detail'
  | 'alerts:close-detail'
  | 'alerts:close-detail-if-clean'
  | 'tags:open-create'
  | 'tags:close-create'
  | 'tags:close-create-if-clean'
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
      title: '管理员上手向导',
      description: '按以下顺序完成账号安全、机房布局、设备录入与监控配置。',
      steps: [
        { title: '账号安全与成员权限', desc: '修改默认密码，查看权限矩阵并创建团队账号。' },
        { title: '编辑机房布局', desc: '新增机排、清理演示数据、调整机柜位置并保存。' },
        { title: '添加与管理机柜设备', desc: '选择 U 位上架设备，配置管理 IP、凭据并校验连接。' },
        { title: '硬件采集与告警处置', desc: '触发全机房采集，在告警详情中排查与处理异常。' },
        { title: '网口发现与网络拓扑', desc: '通过 LLDP/MAC 发现连线，在网络拓扑中追踪路径并导出。' },
      ],
    };
  }

  if (user.role === 'operator') {
    return {
      role: 'operator',
      title: '运维上手向导',
      description: '快速熟悉视图切换、设备上架、接线发现与告警处置流程。',
      steps: [
        { title: '2D / 3D 视图与全局搜索', desc: '切换平面图与 3D 视图，按关键词快速定位机柜和设备。' },
        { title: '添加设备与机柜运维', desc: '选择 U 位并配置凭据，在抽屉中调整 U 位与管理网口。' },
        { title: '网口发现与网络拓扑', desc: '补采 MAC 并预览生成连线，在网络拓扑中追踪路径并导出。' },
        { title: '告警处置与远程终端', desc: '处理告警并定位故障机柜，通过 WebSSH / Telnet 排查。' },
      ],
    };
  }

  return {
    role: 'viewer',
    title: '快速浏览向导',
    description: '快速熟悉 2D / 3D 机房浏览、设备搜索与台账导出。',
    steps: [
      { title: '2D / 3D 与机柜视图', desc: '切换平面图与 3D 视图，打开机柜查看 U 位与硬件状态。' },
      { title: '全局搜索定位', desc: '按设备名、IP、型号、SN、使用人或标签快速定位资产。' },
      { title: '网络拓扑与表格导出', desc: '追踪链路并导出 SVG / PNG，或在设备总览导出 Excel。' },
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
      ? `${metrics.rowCount} 排 ${metrics.totalRacks} 机柜，剩余 ${metrics.demoDeviceCount} 台演示设备`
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
        title: '账号安全与成员权限',
        summary: '修改默认管理员密码，为团队成员分配角色与权限。',
        tips: ['点击「直接改密」修改密码，成功后本步骤自动标为完成。'],
        completed: manualSet.has(ADMIN_ACCOUNT_SECURITY_STEP_ID),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: userBadge,
        tourId: 'checklist-admin-security',
        actions: [
          { label: '引导', type: 'start_tour', tourId: 'checklist-admin-security' },
          { label: '直接改密', type: 'open_change_password' },
        ],
      },
      {
        id: 'admin-room-layout',
        step: 2,
        title: '搭建真实机房布局',
        summary: '清理演示机排，按实际机房规划创建机排与机柜并保存。',
        tips: ['剩余演示设备为 0 且机柜数大于 0 时自动完成。'],
        completed: Boolean(metrics && metrics.demoDeviceCount === 0 && metrics.totalRacks > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: layoutBadge,
        tourId: 'checklist-admin-layout',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-admin-layout' }],
      },
      {
        id: 'admin-real-devices',
        step: 3,
        title: '添加与管理机房设备',
        summary: '选择 U 位录入真实设备，配置管理 IP、凭据并校验连接。',
        tips: ['录入至少 1 台非演示设备后自动完成。'],
        completed: Boolean(metrics && metrics.realDeviceCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: realDeviceBadge,
        tourId: 'checklist-admin-devices',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-admin-devices' }],
      },
      {
        id: 'admin-first-collect',
        step: 4,
        title: '硬件状态采集与告警处置',
        summary: '触发全机房一键采集，在告警监控中核查报错并处理异常。',
        tips: ['至少 1 台真实设备完成采集后自动完成。'],
        completed: Boolean(metrics && metrics.collectedRealCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: collectBadge,
        tourId: 'checklist-admin-collect',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-admin-collect' }],
      },
      {
        id: 'admin-ports-links',
        step: 5,
        title: '网口自动发现与网络拓扑',
        summary: '通过 LLDP/MAC 自动发现物理连线，在网络拓扑中追踪与导出。',
        tips: ['建立至少 1 条真实设备连线后自动完成。'],
        completed: Boolean(metrics && metrics.realLinkCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: linkBadge,
        tourId: 'checklist-admin-cabling',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-admin-cabling' }],
      },
    ];
  }

  if (user.role === 'operator') {
    const devBadge = metrics
      ? `真实设备 ${metrics.realDeviceCount} 台，已采集 ${metrics.collectedRealCount} 台`
      : undefined;
    const linkBadge = metrics ? `真实接线 ${metrics.realLinkCount} 条` : undefined;

    return [
      {
        id: 'op-views-search',
        step: 1,
        title: '2D / 3D 视图与全局搜索',
        summary: '切换机房平面图、机排视图和 3D 视图，按关键词定位设备。',
        tips: ['全局搜索支持设备名、管理 IP、BMC IP、型号、序列号 SN、使用人与标签。'],
        completed: manualSet.has('op-views-search'),
        autoDetected: false,
        canManualToggle: true,
        tourId: 'checklist-op-views',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-op-views' }],
      },
      {
        id: 'op-device-collect',
        step: 2,
        title: '添加设备、U 位调位与单机运维',
        summary: '选择 U 位录入设备、调整 U 位，并在机柜抽屉管理终端与网口。',
        tips: ['修改设备 IP 或凭据后先点击「校验连接」，确认通过再执行「一键采集」。'],
        completed: manualSet.has('op-device-collect'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: devBadge,
        tourId: 'checklist-op-device-collect',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-op-device-collect' }],
      },
      {
        id: 'op-cabling-nettopo',
        step: 3,
        title: '网口自动发现与网络拓扑',
        summary: '通过 LLDP/MAC 发现物理连线，并在网络拓扑中核对与导出。',
        tips: ['操作顺序：交换机配置 SSH → 自动发现补采 MAC 并应用 → 在「网络拓扑」追踪与导出。'],
        completed: manualSet.has('op-cabling-nettopo'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: linkBadge,
        tourId: 'checklist-op-cabling',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-op-cabling' }],
      },
      {
        id: 'op-alerts-console',
        step: 4,
        title: '告警处置与远程终端',
        summary: '在告警详情中执行恢复、忽略或 3D 定位，并通过 WebSSH / Telnet 排查。',
        tips: ['在「告警监控」打开告警详情可标记恢复、忽略一般告警或定位故障机柜。'],
        completed: manualSet.has('op-alerts-console'),
        autoDetected: false,
        canManualToggle: true,
        tourId: 'checklist-op-alerts',
        actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-op-alerts' }],
      },
    ];
  }

  return [
    {
      id: 'viewer-views-3d',
      step: 1,
      title: '2D / 3D 视图与机柜只读抽屉',
      summary: '切换 2D / 3D 视图并打开机柜抽屉，查看 U 位分布、设备遥测与网口。',
      tips: ['3D 视图支持左键旋转、右键平移、滚轮缩放，左键点击设备看详情，右键查看跳线。'],
      completed: manualSet.has('viewer-views-3d'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-views',
      actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-viewer-views' }],
    },
    {
      id: 'viewer-global-search',
      step: 2,
      title: '使用全局搜索定位设备',
      summary: '按关键词快速定位设备所在的机排、机柜与 U 位。',
      tips: ['支持搜索设备名、管理 IP、BMC IP、型号、序列号 SN、使用人与标签。'],
      completed: manualSet.has('viewer-global-search'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-search',
      actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-viewer-search' }],
    },
    {
      id: 'viewer-topo-export',
      step: 3,
      title: '网络拓扑与设备表格导出',
      summary: '在网络拓扑追踪路径并导出图片，在设备总览筛选并导出 Excel。',
      tips: ['网络拓扑支持导出 SVG / PNG，设备总览支持按筛选结果导出 Excel。'],
      completed: manualSet.has('viewer-topo-export'),
      autoDetected: false,
      canManualToggle: true,
      tourId: 'checklist-viewer-topo-export',
      actions: [{ label: '引导', type: 'start_tour', tourId: 'checklist-viewer-topo-export' }],
    },
  ];
}

const ALL_MODULE_GUIDES: ModuleGuideItem[] = [
  {
    id: 'topology',
    title: '机房拓扑',
    purpose: '通过 2D 机房平面图、机排正视图和 3D 视图管理机柜布局、U 位资产与硬件运行状态。',
    tips: [
      '2D「编辑布局」支持新增机排、拖拽机排或机柜、增删机柜与撤销重做，完成后需点击「保存修改」生效。',
      '点击机柜打开 U 位抽屉可添加设备、拖拽调整 U 位、查看带外温度与磁盘健康并直连 WebSSH / BMC。',
      '3D 视图下左键旋转、右键平移、滚轮缩放；右键点击设备可高亮其全部跳线。',
    ],
    tourId: 'module-topology',
    actionLabel: '引导',
  },
  {
    id: 'nettopo',
    title: '网络拓扑',
    purpose: '基于物理网口与接线关系绘制设备互联拓扑，支持搜索、路径追踪、多选聚焦与导出。',
    tips: [
      '连线数据源自「网口接线」，若拓扑为空请先为交换机配置凭据并完成网口同步与自动发现。',
      '支持搜索节点、两点最短物理路径追踪、切换「拓扑视图 / 机柜分组」与「直线 / 折线」。',
      '支持导出 SVG / PNG 图片，点选节点可反向定位机柜抽屉或 3D 视图。',
    ],
    tourId: 'module-nettopo',
    actionLabel: '引导',
  },
  {
    id: 'cabling',
    title: '网口接线',
    purpose: '管理服务器、交换机、存储的物理端口、MAC 地址与线缆连接，提供 LLDP/MAC 自动发现。',
    tips: [
      '标准顺序：交换机配置 SSH/Telnet → 打开「自动发现连线」补采 MAC、预览审核并应用保存。',
      '支持按状态、网口类型、速率与外部端点筛选，并可导出 CSV 清单。',
      '列表中的定位按钮可跳转到 3D 视图并聚焦该条跳线及两端设备。',
    ],
    tourId: 'module-cabling',
    actionLabel: '引导',
  },
  {
    id: 'devices',
    title: '设备总览',
    purpose: '以资产表格集中展示设备位置、IP、硬件配置、采集健康状态、标签与使用人，支持导出 Excel。',
    tips: [
      '支持按机排、类型、在线状态、标签和关键词组合筛选，可自定义展示列与列宽。',
      '每行操作列支持直达机柜详情抽屉、跨机柜迁移以及 3D 机柜高亮定位。',
      '点击「导出 Excel」可将当前筛选结果导出用于台账核对。',
    ],
    tourId: 'module-devices',
    actionLabel: '引导',
  },
  {
    id: 'alerts',
    title: '告警监控',
    purpose: '汇总设备离线、进风/核心高温、硬件异常、采集失败与故障链路告警，支持详情诊断与处置。',
    tips: [
      '通过「活跃告警 / 已恢复 / 已忽略」页签及等级、类型、机排筛选聚焦当前故障。',
      '点击告警行打开详情可查看温度/磁盘明细，执行「标记恢复」「忽略一般告警」（严重告警不可忽略）或 3D 定位。',
      '采集类报错建议进入设备编辑页使用「校验连接」排查 SSH / BMC。',
    ],
    tourId: 'module-alerts',
    actionLabel: '引导',
  },
  {
    id: 'audit',
    title: '审计追踪',
    permission: 'audit:read',
    purpose: '记录用户登录登出、拓扑变更、资产增删、高敏凭据读取与权限修改操作。',
    tips: [
      '支持按操作人/IP 关键词、动作类型、目标类型、结果状态与时间区间组合过滤。',
      '读取设备明文凭据、重置成员密码、强制下线等敏感操作均带有来源 IP 与详情留痕。',
      '排查误操作或变更回溯时，可展开对应记录核对变更摘要。',
    ],
    tourId: 'module-audit',
    actionLabel: '引导',
  },
  {
    id: 'users',
    title: '成员管理',
    permission: 'user:manage',
    purpose: '维护团队成员账号、角色授权、自定义权限、密码重置与强制下线。',
    tips: [
      '点击「权限矩阵」可核对系统管理员、运维工程师、只读查看者三种角色的默认权限边界。',
      '点击「新建成员」填写基本信息后，可选择角色并按需开启自定义权限（注意高敏凭据权限）。',
      '回收权限或成员离职时，禁用账号并点击「强制下线」可使旧登录令牌立即失效。',
    ],
    tourId: 'module-users',
    actionLabel: '引导',
  },
  {
    id: 'tags',
    title: '标签管理',
    purpose: '按业务系统、环境、集群或责任组维护彩色标签，实现跨机柜资产归类。',
    tips: [
      '点击「新建标签」设置标签名与颜色（如 生产网、AI训练、核心存储），支持实时预览效果。',
      '标签列表展示关联设备数量，删除前请确认不再用于日常筛选或导出。',
      '为设备打标后，可在机房全局搜索、网络拓扑与设备总览中按标签快速筛选。',
    ],
    tourId: 'module-tags',
    actionLabel: '引导',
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
        '检查设备备注中是否带有 [demo] 标记：系统采集器会自动跳过演示设备，不会发起真实轮询。',
        '打开设备编辑弹窗切到「网络与带外管理配置」，确认管理 IP / BMC IP、端口与凭据填写正确，点击「校验连接」查看握手耗时或报错。',
        '确认 RackOps 服务端主机到目标设备 SSH(22) / Redfish(443) / IPMI(623) 网络可达，并在「告警监控」详情中查看完整报错。',
      ],
      relatedAction: { label: '查看告警排查引导', type: 'start_tour', tourId: 'module-alerts' },
    },
    {
      id: 'faq-nettopo-empty',
      question: '网络拓扑图为空，或缺少部分设备的连线怎么办？',
      answers: [
        '网络拓扑根据「网口接线」数据生成，仅录入设备但尚未建立接线关系时不会出现连线。',
        '请按顺序操作：① 为交换机配置 SSH/Telnet 凭据；② 在「网口接线」点击「自动发现连线」补采缺失 MAC 并重扫，再预览确认应用保存。',
        '若目标交换机未开启 LLDP 或部分端口连向机房外设备，可在网口接线页手工补充连线，并检查网络拓扑页的筛选条件。',
      ],
      relatedAction: {
        label: canCablingWrite ? '查看网口发现引导' : '查看网口与网络拓扑引导',
        type: 'start_tour',
        tourId: 'checklist-admin-cabling',
      },
    },
    {
      id: 'faq-bmc-unreachable',
      question: '温度和硬件状态能正常采集，为什么点「打开 BMC」浏览器打不开？',
      answers: [
        '硬件采集由 RackOps 服务端直接访问目标 BMC，而「打开 BMC」由当前电脑的浏览器直接访问 BMC Web 地址。',
        '当服务端部署在机房管理网段、而办公电脑未打通带外管理网路由时，会出现「能采到数据但浏览器打不开」的情况。',
        '请先确认办公电脑已连通带外管理网（或接入对应 VPN / 代理），并注意浏览器对自签名 HTTPS 证书或非标端口的拦截提示。',
      ],
    },
    {
      id: 'faq-2d-reset',
      question: '在 2D 平面图拖完机排/机柜位置，刷新页面后怎么还原了？',
      answers: [
        '2D 布局编辑采用草稿机制：拖动机排、增删机柜或调整位置在保存前仅暂存于本地，可按 Ctrl+Z / Ctrl+Y 撤销重做。',
        '完成调整后，需点击工具栏「保存修改」提交保存；未保存前刷新页面或切换视图会丢弃草稿。',
      ],
      relatedAction: canTopologyWrite
        ? { label: '查看编辑布局引导', type: 'start_tour', tourId: 'checklist-admin-layout' }
        : undefined,
    },
    {
      id: 'faq-clean-demo',
      question: '如何清理系统自带的演示机房数据？',
      answers: [
        '为避免误删已录入的真实资产，平台不提供一键清空按钮，建议通过 2D 布局编辑逐排清理。',
        '进入「机房拓扑」2D 平面图 → 点击工具栏「编辑布局」→ 点击演示机排标签右侧红色 × 删除整排（或单独删机柜）→ 新增真实机排 → 点击「保存修改」生效。',
      ],
      relatedAction: canTopologyWrite
        ? { label: '查看布局清理引导', type: 'start_tour', tourId: 'checklist-admin-layout' }
        : undefined,
    },
    {
      id: 'faq-webssh-fail',
      question: 'WebSSH / Telnet 远程终端连不上或打开后立刻断开？',
      answers: [
        '确认当前账号具备「远程控制台 (console:webssh)」权限，且目标设备已填写管理 IP、终端协议（SSH / Telnet）、端口与有效登录凭据。',
        '在设备编辑弹窗点击「校验连接」，确认 RackOps 服务端可以直通设备 SSH/Telnet 端口且鉴权成功。',
        '若前置了 Nginx 等反向代理，请确认已配置 WebSocket 转发（Upgrade 与 Connection: upgrade 请求头），否则终端会话会握手失败。',
      ],
    },
  ];
}

function filterByPermission(user: User, steps: TourStepConfig[]): TourStepConfig[] {
  return steps.filter((step) => !step.permission || hasPermission(user, step.permission));
}

/** 流程 A：编辑机房布局流程（新增机排弹窗 + 2D 编辑态全操作） */
function buildLayoutEditFlowSteps(): TourStepConfig[] {
  return [
    {
      id: 'layout-step-enter',
      tab: 'topology',
      stepAction: 'topology:2d',
      permission: 'topology:write',
      target: '[data-tour="layout-enter-edit"]',
      title: '进入 2D 编辑布局',
      description:
        '点击「编辑布局」进入 2D 布局编辑态，可新增机排、调整机排或机柜位置、增删机柜以及清理演示机排。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮的「编辑布局」，或点击「下一步」自动进入',
    },
    {
      id: 'layout-step-add-row-btn',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-add-row"]',
      title: '点击「新增机排」',
      description: '需要新增一排机柜时点击右上角「新增机排」打开配置弹窗（草稿模式下新建不会立即保存）。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮的「新增机排」，或点击「下一步」自动打开表单',
    },
    {
      id: 'layout-step-row-modal-form',
      tab: 'topology',
      stepAction: 'topology:open-row-modal',
      permission: 'topology:write',
      target: '[data-tour="row-config-form"]',
      title: '填写机排名称、前缀、数量与朝向',
      description:
        '设置排名称（如 C排）、机柜前缀（如 C，生成 C01/C02）、机柜数量、默认 U 高、冷热通道与正面朝向，填完后点击「创建并生成机柜」。',
      placement: 'right',
      interactionMode: 'info',
      actionHint: '如仅预览，可直接点击「下一步」收起空表单，不会改动现有数据',
    },
    {
      id: 'layout-step-row-label',
      tab: 'topology',
      stepAction: 'topology:close-row-modal-if-clean',
      permission: 'topology:write',
      target: '[data-tour="edit-row-label"]',
      title: '移动或删除整排（清理演示机排）',
      description:
        '按住机排标签拖拽可整排按网格吸附移动；点击标签右侧红色 × 可删除整排，用于清理演示机排。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-add-rack',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-add-rack"]',
      title: '向机排添加单个机柜',
      description:
        '点击任意机排末尾的绿色虚线「+ 添加机柜」框，可在该排尾部追加一台 42U 机柜（本地草稿，可撤销）。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击尝试追加机柜，或点击「下一步」继续',
    },
    {
      id: 'layout-step-drag-rack',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-rack-card"]',
      title: '拖动机柜调整位置',
      description: '按住任意机柜卡片拖动，可在机排内或跨排按网格吸附调整机柜位置。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-delete-rack',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-delete-rack"]',
      title: '删除单个机柜',
      description: '点击机柜卡片右上角红色 × 并确认，可从当前布局草稿中移除该机柜（保存后生效）。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-undo-redo',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-undo-redo"]',
      title: '撤销与重做',
      description: '编辑期间若误删机柜或位置有误，可点击「撤销 / 重做」（或按 Ctrl+Z / Ctrl+Y）回退。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'layout-step-save-discard',
      tab: 'topology',
      stepAction: 'topology:enter-edit',
      permission: 'topology:write',
      target: '[data-tour="edit-save-discard"]',
      title: '保存或放弃修改',
      description:
        '所有编辑暂存在本地草稿中，需点击「保存修改」提交生效；若仅预览，点击「放弃修改」或直接点击「完成」即可退出。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

/** 流程 B：新增与管理设备流程（PlacementModal + DeviceModal 两步弹窗 + 抽屉运维与网口） */
function buildRackDeviceFlowSteps(): TourStepConfig[] {
  return [
    {
      id: 'device-step-open-rack',
      tab: 'topology',
      stepAction: 'topology:2d',
      target: '[data-tour="first-rack-card"]',
      title: '第 1 步：点击机柜打开 U 位抽屉',
      description: '在 2D 机房平面图中单击任意机柜卡片，展开该机柜的 42U 标尺与设备详情抽屉。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮机柜，或点击「下一步」自动打开第一个机柜',
    },
    {
      id: 'device-step-click-add',
      tab: 'topology',
      stepAction: 'topology:open-first-rack',
      permission: 'device:write',
      target: '[data-tour="rack-add-device"]',
      title: '第 2 步：点击「添加设备」',
      description: '采用两步录入：先选择设备高度与 U 位槽位，再填写设备基础信息、管理 IP 与凭据。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮的「添加设备」，或点击「下一步」自动打开选 U 位弹窗',
    },
    {
      id: 'device-step-placement-height',
      tab: 'topology',
      stepAction: 'topology:open-placement',
      permission: 'device:write',
      target: '[data-tour="placement-height"]',
      title: '选 U 位（1/3）：选择设备高度',
      description: '按设备规格选择 1U / 2U / 4U / 6U / 8U 快捷按钮，或在右侧输入框填写自定义 U 数。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击高度选项查看联动效果，再点击「下一步」',
    },
    {
      id: 'device-step-placement-ruler',
      tab: 'topology',
      stepAction: 'topology:open-placement',
      permission: 'device:write',
      target: '[data-tour="placement-ruler"]',
      title: '选 U 位（2/3）：在槽位条上点选空 U 位',
      description:
        '点击槽位条上的空闲位置，蓝色虚线框表示可用、红色表示与现有设备冲突；也可用右侧上下箭头逐 U 微调。',
      placement: 'right',
      interactionMode: 'info',
    },
    {
      id: 'device-step-placement-confirm',
      tab: 'topology',
      stepAction: 'topology:open-placement',
      permission: 'device:write',
      target: '[data-tour="placement-confirm"]',
      title: '选 U 位（3/3）：确认安装位置',
      description: '确认所选 U 位无冲突后，点击「确定并填写设备信息」带上起始 U 位和高度进入详细表单。',
      placement: 'top',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮确认按钮，或点击「下一步」自动进入设备信息弹窗',
    },
    {
      id: 'device-step-modal-basic',
      tab: 'topology',
      stepAction: 'topology:open-device-basic',
      permission: 'device:write',
      target: '[data-tour="device-modal-basic"]',
      title: '填信息（1/3）：基础资产、版型模板与标签',
      description:
        '选择设备类型（服务器/交换机/存储）后，品牌与型号会自动联动过滤；填写设备名称、背面版型模板、使用人并选择标签。',
      placement: 'right',
      interactionMode: 'info',
    },
    {
      id: 'device-step-modal-network',
      tab: 'topology',
      stepAction: 'topology:open-device-network',
      permission: 'device:write',
      target: '[data-tour="device-modal-network"]',
      title: '填信息（2/3）：管理 IP、凭据与校验连接',
      description:
        '已切到「网络与带外管理配置」：填写管理 IP、SSH/Telnet 凭据及带外 BMC 信息。保存前建议先点击右上角「校验连接」验证端口与凭据。',
      placement: 'right',
      interactionMode: 'info',
    },
    {
      id: 'device-step-modal-submit',
      tab: 'topology',
      stepAction: 'topology:open-device-network',
      permission: 'device:write',
      target: '[data-tour="device-modal-submit"]',
      title: '填信息（3/3）：确认添加入柜',
      description:
        '核对信息无误后点击「确认添加」完成上架；若仅预览，直接点击「下一步」会自动收起空表单，不改动现有数据。',
      placement: 'top',
      interactionMode: 'info',
    },
    {
      id: 'device-step-rack-view-tabs',
      tab: 'topology',
      stepAction: 'topology:select-first-device',
      target: '[data-tour="rack-view-tabs"]',
      title: 'U 位拖拽调位与 3D 机柜视图',
      description:
        '已回到机柜抽屉：左侧可在「U位视图 / 3D视图」间切换；有写权限时按住设备行首 U 标签可上下拖拽调整 U 位（冲突自动拦截）。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'device-step-rack-ports-ops',
      tab: 'topology',
      stepAction: 'topology:select-first-device',
      target: '[data-tour="rack-device-ports"]',
      title: '单机网口同步与手动接线',
      description:
        '选中设备后在右侧「网口」面板可同步网卡/MAC 或自动探测网口，也可手工添加网卡、维护跳线并点击对端跳转 3D 高亮线缆。',
      placement: 'left',
      interactionMode: 'info',
    },
    {
      id: 'device-step-rack-ops',
      tab: 'topology',
      stepAction: 'topology:select-first-device',
      target: '[data-tour="rack-device-ops"]',
      title: '单机远程运维：WebSSH / Telnet / BMC / 3D 查看',
      description:
        '在「远程交互控制台」可打开 WebSSH / Telnet 终端、进入带外 BMC 控制台或在 3D 视图中定位该设备；顶部支持立即探测、编辑与跨机柜迁移。',
      placement: 'left',
      interactionMode: 'info',
    },
    {
      id: 'device-step-global-search',
      tab: 'topology',
      stepAction: 'topology:close-drawer',
      target: '[data-tour="global-search"]',
      title: '全局搜索定位设备',
      description:
        '设备上架后，可在全局搜索输入设备名、IP、型号、序列号、使用人或标签快速定位；2D 打开对应机柜，3D 高亮目标设备。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

/** 流程 C：网口自动发现与网络拓扑生成流程（含弹窗底部应用保存 + 网络拓扑路径追踪与导出） */
function buildCablingAndNettopoSteps(): TourStepConfig[] {
  return [
    {
      id: 'cabling-step-discover-btn',
      tab: 'cabling',
      stepAction: 'cabling:close-discover',
      permission: 'cabling:write',
      target: '[data-tour="cabling-discover"]',
      title: '点击「自动发现连线」',
      description:
        '为交换机和服务器配置好 SSH/BMC 凭据后，点击此处打开只读自动发现窗口（不会修改交换机配置）。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮按钮，或点击「下一步」自动打开自动发现窗口',
    },
    {
      id: 'cabling-step-discover-header',
      tab: 'cabling',
      stepAction: 'cabling:open-discover',
      permission: 'cabling:write',
      target: '[data-tour="discover-header-actions"]',
      title: '检查主机 MAC 就绪度与补采重扫',
      description:
        '若部分主机缺少业务网卡或 BMC MAC，先点击「补采缺失 MAC 并重扫」，并发同步端口 MAC 后重新只读抓取交换机 LLDP 与 MAC 表。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'cabling-step-discover-body',
      tab: 'cabling',
      stepAction: 'cabling:open-discover',
      permission: 'cabling:write',
      target: '[data-tour="discover-body"]',
      title: '预览审核候选物理连线',
      description:
        '按「可新增 / 冲突 / 已一致」分类展示匹配到的物理连线，可按页签筛选、逐条勾选或调整线缆类型。',
      placement: 'top',
      interactionMode: 'info',
    },
    {
      id: 'cabling-step-discover-footer',
      tab: 'cabling',
      stepAction: 'cabling:open-discover',
      permission: 'cabling:write',
      target: '[data-tour="discover-footer"]',
      title: '确认应用写入连线',
      description:
        '核对已选条数与冲突替换提示后，点击右下角「确认生成网线」批量写入；若仅预览，点击「下一步」或取消关闭，不会修改数据。',
      placement: 'top',
      interactionMode: 'info',
    },
    {
      id: 'cabling-step-nettopo-search',
      tab: 'nettopo',
      target: '[data-tour="nettopo-search-path"]',
      title: '网络拓扑搜索与路径追踪',
      description:
        '连线保存后自动在此展示：可搜索定位节点，点击「路径追踪」查询两台设备间的最短物理路径，或使用「多选聚焦」查看局部子网。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'cabling-step-nettopo-layout',
      tab: 'nettopo',
      target: '[data-tour="nettopo-layout"]',
      title: '切换布局视角与连线风格',
      description:
        '支持切换「拓扑视图 / 机柜分组」与「直线 / 折线」，点击任意节点或连线可反向定位到 3D 机柜跳线。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击切换视图或连线样式体验',
    },
    {
      id: 'cabling-step-nettopo-export',
      tab: 'nettopo',
      target: '[data-tour="nettopo-export"]',
      title: '导出拓扑图（SVG / PNG）',
      description: '支持导出矢量 SVG 或 PNG 拓扑图，用于机房交付文档与归档。',
      placement: 'bottom',
      interactionMode: 'info',
    },
  ];
}

/** 流程 D：账号安全与成员权限管理流程（新建成员弹窗分两步：基本账号 + 角色与高敏权限） */
function buildUsersRbacSteps(includePasswordStep: boolean): TourStepConfig[] {
  const steps: TourStepConfig[] = [];
  if (includePasswordStep) {
    steps.push({
      id: 'security-step-user-menu',
      target: '[data-tour="user-menu"]',
      title: '修改默认管理员密码',
      description:
        '首次部署默认账号为 admin / admin123，请点击右上角个人菜单选择「修改密码」及时更换新密码。',
      placement: 'bottom',
      interactionMode: 'info',
      actionHint: '可直接点击右上角账号按钮展开菜单，或点击「下一步」前往成员管理',
    });
  }
  steps.push(
    {
      id: 'security-step-users-matrix',
      tab: 'users',
      stepAction: 'users:close-create',
      permission: 'user:manage',
      target: '[data-tour="users-matrix"]',
      title: '查看角色与权限矩阵',
      description:
        '点击「权限矩阵」可总览系统管理员、运维工程师、只读查看者三种角色的默认权限边界。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'security-step-users-create',
      tab: 'users',
      stepAction: 'users:close-create',
      permission: 'user:manage',
      target: '[data-tour="users-create"]',
      title: '点击「新建成员」',
      description: '点击「新建成员」打开创建弹窗，为团队成员分配独立账号与岗位权限。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击高亮的「新建成员」，或点击「下一步」自动打开创建弹窗',
    },
    {
      id: 'security-step-user-form-basic',
      tab: 'users',
      stepAction: 'users:open-create',
      permission: 'user:manage',
      target: '[data-tour="user-form-basic"]',
      title: '新建成员（1/2）：填写账号、姓名、部门与初始密码',
      description:
        '填写登录账号、姓名/昵称、所属部门，选择角色（管理员 / 运维工程师 / 只读查看者）并设置至少 6 位初始密码。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'security-step-user-form-role',
      tab: 'users',
      stepAction: 'users:open-create',
      permission: 'user:manage',
      target: '[data-tour="user-form-role"]',
      title: '新建成员（2/2）：配置模块权限与高敏凭据边界',
      description:
        '默认沿用所选角色权限，也可开启「自定义权限」按需勾选；「设备凭据访问（查看明文 SSH/BMC 密码）」为高敏权限，建议仅授予管理员。',
      placement: 'top',
      interactionMode: 'info',
    }
  );
  return steps;
}

/** 告警监控流程（含告警详情弹窗） */
function buildAlertsFlowSteps(includeCollectStep: boolean, includeRackConsoleStep: boolean): TourStepConfig[] {
  const steps: TourStepConfig[] = [];
  if (includeCollectStep) {
    steps.push({
      id: 'collect-trigger',
      tab: 'topology',
      stepAction: 'topology:2d',
      permission: 'device:write',
      target: '[data-tour="global-collect"]',
      title: '触发全机房一键采集',
      description:
        '系统默认每 5 分钟自动轮询真实设备，也可点击「一键采集」立即刷新在线状态、电源、温度与硬件健康（带 [demo] 演示设备自动跳过）。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击「一键采集」，或点击「下一步」前往告警监控核查结果',
    });
  }
  steps.push(
    {
      id: 'alerts-step-tabs',
      tab: 'alerts',
      stepAction: 'alerts:close-detail',
      target: '[data-tour="alerts-tabs"]',
      title: '按状态页签与多维条件筛选告警',
      description:
        '在「活跃告警 / 已恢复 / 已忽略」间切换，并结合严重等级、故障类型（离线/高温/硬件/凭据/链路）与机排筛选故障节点。',
      placement: 'bottom',
      interactionMode: 'info',
    },
    {
      id: 'alerts-step-detail-actions',
      tab: 'alerts',
      stepAction: 'alerts:open-first-detail',
      target: '[data-tour="alert-detail-actions"]',
      title: '在告警详情中执行恢复、忽略或 3D 定位',
      description:
        '点击任意告警行可查看温度与磁盘明细；底部支持「标记恢复」「忽略一般告警」（严重告警不可忽略），以及跳转设备详情或「3D 定位」。（当前无告警时本步自动跳过）',
      placement: 'top',
      interactionMode: 'info',
    },
    {
      id: 'alerts-step-refresh',
      tab: 'alerts',
      stepAction: 'alerts:close-detail-if-clean',
      target: '[data-tour="alerts-refresh"]',
      title: '刷新核验告警状态',
      description: '故障修复或新一轮采集完成后，点击「刷新」确认告警是否已恢复。',
      placement: 'bottom',
      interactionMode: 'click-next',
      actionHint: '可直接点击「刷新」，或点击下方继续',
    }
  );
  if (includeRackConsoleStep) {
    steps.push(
      {
        id: 'alerts-step-open-rack',
        tab: 'topology',
        stepAction: 'topology:2d',
        target: '[data-tour="first-rack-card"]',
        title: '进入故障设备所在机柜',
        description: '找到告警设备所在机柜并单击打开 U 位抽屉，发起远程排障。',
        placement: 'bottom',
        interactionMode: 'click-next',
        actionHint: '可直接点击机柜卡片，或点击「下一步」自动打开机柜抽屉',
      },
      {
        id: 'alerts-step-rack-ops',
        tab: 'topology',
        stepAction: 'topology:select-first-device',
        target: '[data-tour="rack-device-ops"]',
        title: '打开 WebSSH / Telnet 终端或 BMC 控制台',
        description: '在右侧「远程交互控制台」打开 WebSSH / Telnet 终端或带外 BMC 界面进行现场排障。',
        placement: 'left',
        interactionMode: 'info',
      }
    );
  }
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
      return build(tourId, '账号安全与成员权限', buildUsersRbacSteps(true));

    case 'checklist-admin-layout':
      return build(tourId, '编辑机房布局', buildLayoutEditFlowSteps());

    case 'checklist-admin-devices':
    case 'checklist-op-device-collect':
      return build(tourId, '添加与管理机柜设备', buildRackDeviceFlowSteps());

    case 'checklist-admin-collect':
      return build(tourId, '硬件采集与告警处置', buildAlertsFlowSteps(true, false));

    case 'checklist-admin-cabling':
    case 'checklist-op-cabling':
      return build(tourId, '网口自动发现与网络拓扑', buildCablingAndNettopoSteps());

    case 'checklist-op-views':
      return build(tourId, '2D / 3D 视图与全局搜索', [
        {
          id: 'op-view-switch',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 视图',
          description:
            '2D 平面图可点击机排进入机排正视图、点击机柜打开 U 位抽屉；3D 视图支持左键旋转、右键平移、滚轮缩放，右键点击设备查看跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D，再点击「下一步」',
        },
        {
          id: 'op-global-search',
          tab: 'topology',
          target: '[data-tour="global-search"]',
          title: '全局搜索定位资产',
          description: '输入设备名、管理 IP、BMC IP、型号、SN、使用人或标签，点击结果立即定位。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'checklist-op-alerts':
      return build(tourId, '告警处置与远程终端', buildAlertsFlowSteps(false, true));

    case 'checklist-viewer-views':
      return build(tourId, '2D / 3D 与机柜视图', [
        {
          id: 'viewer-view-switch',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 视图',
          description:
            '2D 适合俯视布局和进入机排视角；3D 支持左键旋转、右键平移、滚轮缩放，左键点击设备看详情、右键看跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D，再点击「下一步」',
        },
        {
          id: 'viewer-open-rack',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="first-rack-card"]',
          title: '点击机柜查看 U 位视图',
          description: '单击任意机柜卡片展开机柜详情抽屉，查看内部设备与温度状态。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击高亮机柜，或点击「下一步」自动打开',
        },
        {
          id: 'viewer-rack-view-tabs',
          tab: 'topology',
          stepAction: 'topology:select-first-device',
          target: '[data-tour="rack-view-tabs"]',
          title: '浏览机柜 U 位视图与 3D 视图',
          description: '可在 2D U 位标尺图与机柜 3D 视图间切换，核对设备安装位置。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-rack-ports',
          tab: 'topology',
          stepAction: 'topology:select-first-device',
          target: '[data-tour="rack-device-ports"]',
          title: '查看设备硬件状态与物理网口',
          description: '点击左侧任意设备可在右侧查看温度、磁盘状态与物理网口跳线，点击对端可跳转到 3D 高亮连线。',
          placement: 'left',
          interactionMode: 'info',
        },
        {
          id: 'viewer-global-search-after',
          tab: 'topology',
          stepAction: 'topology:close-drawer',
          target: '[data-tour="global-search"]',
          title: '使用全局搜索定位设备',
          description: '输入设备名、IP、型号、序列号 SN、使用人或标签即可快速找到设备所在机柜。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'checklist-viewer-search':
      return build(tourId, '全局搜索定位', [
        {
          id: 'viewer-search-box',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="global-search"]',
          title: '全局搜索定位设备',
          description:
            '输入设备名、管理 IP、BMC IP、型号、序列号 SN、使用人或标签名，点击下拉匹配项即可定位并打开对应机柜。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击搜索框输入关键词体验定位',
        },
      ]);

    case 'checklist-viewer-topo-export':
      return build(tourId, '网络拓扑与设备导出', [
        {
          id: 'viewer-nettopo-search',
          tab: 'nettopo',
          target: '[data-tour="nettopo-search-path"]',
          title: '搜索节点与最短路径追踪',
          description: '在网络拓扑中搜索设备节点，点击「路径追踪」查看两点间最短物理跳线，或使用「多选聚焦」过滤子网。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-nettopo-layout',
          tab: 'nettopo',
          target: '[data-tour="nettopo-layout"]',
          title: '切换视图与连线样式',
          description: '支持切换「拓扑视图 / 机柜分组」与「直线 / 折线」，点选节点可反向定位机柜。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-nettopo-export',
          tab: 'nettopo',
          target: '[data-tour="nettopo-export"]',
          title: '导出 SVG / PNG 拓扑图',
          description: '将当前筛选的网络拓扑导出为 SVG 或 PNG 图片。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-devices-filters',
          tab: 'devices',
          target: '[data-tour="devices-filters"]',
          title: '在设备总览多维筛选资产',
          description: '按关键词、机排、设备类型、在线状态与标签筛选设备。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'viewer-devices-row-actions',
          tab: 'devices',
          target: '[data-tour="devices-row-actions"]',
          title: '跳转到 2D 详情或 3D 定位',
          description: '点击任意行右侧「详情」或「3D 定位」跳转到对应机柜，并可通过返回按钮回到设备总览。',
          placement: 'left',
          interactionMode: 'info',
        },
        {
          id: 'viewer-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '导出 Excel 资产表格',
          description: '点击「导出 Excel」下载当前筛选结果用于台账核对。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击高亮按钮导出表格，或点击「完成」结束引导',
        },
      ]);

    case 'module-topology':
      if (hasPermission(user, 'topology:write')) {
        return build(tourId, '机房拓扑与编辑布局', [
          {
            id: 'mod-topo-view',
            tab: 'topology',
            stepAction: 'topology:2d',
            target: '[data-tour="view-switch"]',
            title: '切换 2D 平面图与 3D 视图',
            description: '2D 平面图适合规划布局与点击机柜，3D 视图支持旋转缩放与右键查看单设备跳线。',
            placement: 'bottom',
            interactionMode: 'info',
            actionHint: '可直接点击切换 2D / 3D，再点击「下一步」进入编辑布局演示',
          },
          ...buildLayoutEditFlowSteps(),
        ]);
      }
      return build(tourId, '机房拓扑', [
        {
          id: 'mod-topo-ro-view',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 视图',
          description: '2D 适合俯视布局与点击机柜，3D 支持旋转、平移、缩放与右键查看单设备跳线。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        ...buildRackDeviceFlowSteps(),
      ]);

    case 'module-nettopo':
      return build(tourId, '网络拓扑', [
        {
          id: 'mod-nettopo-search-path',
          tab: 'nettopo',
          target: '[data-tour="nettopo-search-path"]',
          title: '搜索、路径追踪与多选聚焦',
          description:
            '输入设备名或 IP 定位节点；点击「路径追踪」查询两台设备间的最短物理连线路径；「多选聚焦」可仅展示局部拓扑。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-nettopo-layout',
          tab: 'nettopo',
          target: '[data-tour="nettopo-layout"]',
          title: '切换布局视图与连线样式',
          description: '支持切换「拓扑视图 / 机柜分组」与「直线 / 折线」，便于按逻辑层级或机柜查看互联关系。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换视图或线型，再点击「下一步」',
        },
        {
          id: 'mod-nettopo-export',
          tab: 'nettopo',
          target: '[data-tour="nettopo-export"]',
          title: '导出 SVG / PNG 拓扑图',
          description: '将当前画布导出为矢量 SVG 或 PNG 图像。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-cabling':
      return build(tourId, '网口接线与自动发现', [
        {
          id: 'mod-cabling-filters',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
          target: '[data-tour="cabling-filters"]',
          title: '检索与过滤物理连线',
          description: '按设备/端口关键词、状态、网口类型、速率及外部端点筛选接线。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-discover-btn',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
          permission: 'cabling:write',
          target: '[data-tour="cabling-discover"]',
          title: '打开自动发现连线',
          description: '交换机配置好 SSH/Telnet 后，点击此处进入只读发现预览窗口。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击高亮按钮，或点击「下一步」自动打开',
        },
        {
          id: 'mod-cabling-discover-header',
          tab: 'cabling',
          stepAction: 'cabling:open-discover',
          permission: 'cabling:write',
          target: '[data-tour="discover-header-actions"]',
          title: '补采缺失 MAC 并重新扫描',
          description: '若主机缺少网卡或 BMC MAC，先并发补采 MAC 再重新抓取交换机 LLDP 与 MAC 表。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-discover-body',
          tab: 'cabling',
          stepAction: 'cabling:open-discover',
          permission: 'cabling:write',
          target: '[data-tour="discover-body"]',
          title: '勾选核对候选连线',
          description: '按可新增、冲突、已一致逐条核对匹配结果，并可调整线缆类型。',
          placement: 'top',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-discover-footer',
          tab: 'cabling',
          stepAction: 'cabling:open-discover',
          permission: 'cabling:write',
          target: '[data-tour="discover-footer"]',
          title: '确认生成网线',
          description: '核对无误后点击右下角按钮批量写入；直接点击「下一步」可收起弹窗不改动数据。',
          placement: 'top',
          interactionMode: 'info',
        },
        {
          id: 'mod-cabling-export',
          tab: 'cabling',
          stepAction: 'cabling:close-discover-if-clean',
          target: '[data-tour="cabling-export"]',
          title: '导出接线清单 CSV',
          description: '将当前筛选后的网口接线表导出为 CSV 文件。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-devices':
      return build(tourId, '设备总览', [
        {
          id: 'mod-devices-filters',
          tab: 'devices',
          target: '[data-tour="devices-filters"]',
          title: '搜索与筛选设备资产',
          description: '按关键词、机排、设备类型、在线状态和标签检索设备，右侧支持自定义展示列与调整列宽。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-devices-row-actions',
          tab: 'devices',
          target: '[data-tour="devices-row-actions"]',
          title: '单机操作：详情 / 迁移 / 3D 定位',
          description:
            '每行右侧可打开机柜详情抽屉、跨机柜迁移（有写权限时）或在 3D 视图中高亮该设备，并支持返回设备总览。',
          placement: 'left',
          interactionMode: 'info',
        },
        {
          id: 'mod-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '导出 Excel 表格',
          description: '将当前筛选结果导出为 Excel 资产台账。',
          placement: 'bottom',
          interactionMode: 'click-finish',
          actionHint: '直接点击导出表格，或点击「完成」结束引导',
        },
      ]);

    case 'module-alerts':
      return build(tourId, '告警监控', buildAlertsFlowSteps(false, false));

    case 'module-audit':
      return build(tourId, '审计追踪', [
        {
          id: 'mod-audit-filters',
          tab: 'audit',
          permission: 'audit:read',
          target: '[data-tour="audit-filters"]',
          title: '审计检索与时间范围过滤',
          description: '支持按操作人/IP 关键词、操作行为、目标对象类型、状态及时间范围过滤审计记录。',
          placement: 'bottom',
          interactionMode: 'info',
        },
      ]);

    case 'module-users':
      return build(tourId, '成员与权限管理', buildUsersRbacSteps(false));

    case 'module-tags':
      return build(tourId, '标签管理', [
        {
          id: 'mod-tags-header',
          tab: 'tags',
          stepAction: 'tags:close-create',
          target: '[data-tour="tags-header"]',
          title: '使用标签归类资产',
          description: '标签会展示在机柜 U 位视图中，并可用于全局搜索、网络拓扑与设备总览的筛选。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'mod-tags-create-btn',
          tab: 'tags',
          stepAction: 'tags:close-create',
          permission: 'tag:write',
          target: '[data-tour="tags-create"]',
          title: '点击「新建标签」',
          description: '点击右上角「新建标签」创建业务标签。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击高亮的「新建标签」，或点击「下一步」自动打开新建弹窗',
        },
        {
          id: 'mod-tags-modal-form',
          tab: 'tags',
          stepAction: 'tags:open-create',
          permission: 'tag:write',
          target: '[data-tour="tag-modal-form"]',
          title: '填写标签名称并选择颜色',
          description:
            '输入标签名称（如 生产环境、核心交换、AI计算），选择预设颜色或自定义颜色，预览后点击「保存」。',
          placement: 'right',
          interactionMode: 'info',
        },
      ]);

    case FULL_WALKTHROUGH_TOUR_ID:
    default: {
      if (user.role === 'viewer') {
        return build(FULL_WALKTHROUGH_TOUR_ID, '快速上手引导', [
          {
            id: 'full-view-switch',
            tab: 'topology',
            stepAction: 'topology:2d',
            target: '[data-tour="view-switch"]',
            title: '切换 2D 平面图与 3D 视图',
            description:
              '2D 适合俯视机房与点击机柜查看 U 位；3D 支持左键旋转、右键平移、滚轮缩放，右键点击设备查看跳线。',
            placement: 'bottom',
            interactionMode: 'info',
            actionHint: '可直接点击切换 2D / 3D，再点击「下一步」',
          },
          {
            id: 'full-viewer-rack',
            tab: 'topology',
            stepAction: 'topology:2d',
            target: '[data-tour="first-rack-card"]',
            title: '点击机柜查看 U 位与状态',
            description: '点击任意机柜卡片可展开只读 U 位抽屉查看设备分布与健康状态。',
            placement: 'bottom',
            interactionMode: 'click-next',
            actionHint: '可直接点击机柜打开，或点击「下一步」自动打开',
          },
          {
            id: 'full-viewer-rack-tabs',
            tab: 'topology',
            stepAction: 'topology:select-first-device',
            target: '[data-tour="rack-view-tabs"]',
            title: '机柜 U 位图与 3D 视图',
            description: '在机柜内部可切换 U 位标尺与 3D 视图，并在右侧查看选中设备的硬件状态与网口。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-global-search',
            tab: 'topology',
            stepAction: 'topology:close-drawer',
            target: '[data-tour="global-search"]',
            title: '全局搜索定位资产',
            description: '输入设备名、管理 IP、BMC IP、型号、SN、使用人或标签，点击结果定位机柜。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-nettopo-search',
            tab: 'nettopo',
            target: '[data-tour="nettopo-search-path"]',
            title: '网络拓扑搜索与路径追踪',
            description: '已切换到「网络拓扑」，支持节点搜索、最短路径追踪、多选聚焦以及导出 SVG/PNG。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-devices-filters',
            tab: 'devices',
            target: '[data-tour="devices-filters"]',
            title: '多维筛选机房设备',
            description: '已切换到「设备总览」，可按关键词、机排、设备类型、在线状态与标签筛选资产。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-devices-export',
            tab: 'devices',
            target: '[data-tour="devices-export"]',
            title: '导出 Excel 资产表格',
            description: '将当前筛选后的设备清单导出为 Excel 表格。',
            placement: 'bottom',
            interactionMode: 'info',
          },
          {
            id: 'full-guide-trigger',
            target: '[data-tour="guide-trigger"]',
            title: '随时重新打开操作向导',
            description: '后续可点击顶栏「操作向导」查看上手清单、分模块指南或常见问题。',
            placement: 'bottom',
            interactionMode: 'info',
          },
        ]);
      }

      return build(FULL_WALKTHROUGH_TOUR_ID, '快速上手引导', [
        {
          id: 'full-view-switch',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="view-switch"]',
          title: '切换 2D 平面图与 3D 视图',
          description:
            '2D 平面图适合规划布局与点击进入机排或机柜；3D 视图支持旋转缩放与右键查看设备跳线。',
          placement: 'bottom',
          interactionMode: 'info',
          actionHint: '可直接点击切换 2D / 3D，再点击「下一步」',
        },
        {
          id: 'full-layout-enter',
          tab: 'topology',
          stepAction: 'topology:2d',
          permission: 'topology:write',
          target: '[data-tour="layout-enter-edit"]',
          title: '进入 2D 编辑布局规划机房',
          description:
            '点击「编辑布局」可新增机排、拖拽机排或机柜、增删机柜并清理演示排（在「上手清单」可查看完整编辑步骤）。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-open-rack',
          tab: 'topology',
          stepAction: 'topology:2d',
          target: '[data-tour="first-rack-card"]',
          title: '打开机柜管理 U 位与设备',
          description: '单击任意机柜展开 U 位抽屉，可添加设备、拖拽调整 U 位及远程终端排障。',
          placement: 'bottom',
          interactionMode: 'click-next',
          actionHint: '可直接点击机柜打开抽屉，或点击「下一步」自动打开预览',
        },
        {
          id: 'full-rack-add-device',
          tab: 'topology',
          stepAction: 'topology:open-first-rack',
          permission: 'device:write',
          target: '[data-tour="rack-add-device"]',
          title: '在机柜抽屉内添加设备',
          description:
            '点击「添加设备」完成选 U 位、填写基础与网络凭据并校验连接（在「上手清单」可查看完整录入步骤）。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-global-collect',
          tab: 'topology',
          stepAction: 'topology:close-drawer',
          permission: 'device:write',
          target: '[data-tour="global-collect"]',
          title: '一键采集机房状态',
          description:
            '触发后台轮询全部真实设备的在线状态、电源、进风口温度与硬件健康（演示设备自动跳过）。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-cabling-discover',
          tab: 'cabling',
          stepAction: 'cabling:close-discover',
          permission: 'cabling:write',
          target: '[data-tour="cabling-discover"]',
          title: '自动发现连线',
          description:
            '已切换到「网口接线」：交换机配置好 SSH/Telnet 后，点击此处可补采 MAC 并运行 LLDP/MAC 自动发现。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-nettopo-search',
          tab: 'nettopo',
          target: '[data-tour="nettopo-search-path"]',
          title: '网络拓扑搜索、路径追踪与导出',
          description:
            '已切换到「网络拓扑」：根据网口接线自动绘制互联拓扑，支持搜索定位、最短物理路径追踪、视图切换与 SVG/PNG 导出。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-devices-export',
          tab: 'devices',
          target: '[data-tour="devices-export"]',
          title: '设备总览筛选与导出 Excel',
          description: '已切换到「设备总览」：支持多维筛选资产、单机跳转 3D 或迁移，并导出 Excel 资产台账。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-alerts-tabs',
          tab: 'alerts',
          stepAction: 'alerts:close-detail',
          target: '[data-tour="alerts-tabs"]',
          title: '告警状态追踪与详情处置',
          description:
            '已切换到「告警监控」：按「活跃告警 / 已恢复 / 已忽略」筛选，打开告警详情可执行恢复、忽略或 3D 定位。',
          placement: 'bottom',
          interactionMode: 'info',
        },
        {
          id: 'full-guide-trigger',
          target: '[data-tour="guide-trigger"]',
          title: '随时打开操作向导',
          description:
            '后续可点击顶栏「操作向导」，在「上手清单」或「分模块指南」中按需启动各模块操作引导。',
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
      step.stepAction === 'topology:2d-force' ||
      step.stepAction === 'topology:open-first-rack' ||
      step.stepAction === 'topology:open-placement' ||
      step.stepAction === 'topology:open-device-basic' ||
      step.stepAction === 'topology:open-device-network' ||
      step.stepAction === 'topology:select-first-device' ||
      (step.tab !== undefined && step.tab !== 'topology')
  );
}
