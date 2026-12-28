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
  actionLabel: string;
}

export interface GuideFaqItem {
  id: string;
  question: string;
  answers: string[];
  relatedAction?: GuideAction;
}

export interface TourStepConfig {
  id: string;
  target: string;
  title: string;
  description: string;
  placement?: 'bottom' | 'top' | 'left' | 'right';
  permission?: Permission;
}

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
      title: '系统管理员 · 机房上线向导',
      subtitle: '5 步完成从演示环境到真实机房的全链路落地',
      description:
        '您拥有 RackOps 全部系统与权限管理能力。建议按以下顺序完成账号安全加固、真实机房建模、设备采集与网络自动成图。',
      steps: [
        { title: '账号安全与成员协作', desc: '修改默认登录密码，按角色创建运维或只读账号。' },
        { title: '搭建真实机房布局', desc: '进入 2D「编辑布局」清理演示机排、规划真实机排并点击保存。' },
        { title: '录入真实机房设备', desc: '按 U 位两步录入资产与凭据，保存前先做连通性校验。' },
        { title: '完成首次硬件采集', desc: '触发「一键采集」获取温度、电源、健康状态与硬件规格。' },
        { title: '同步网口与自动接线', desc: '交换机配 SSH → 同步网口 → LLDP/MAC 自动发现 → 网络拓扑出图。' },
      ],
    };
  }

  if (user.role === 'operator') {
    return {
      role: 'operator',
      title: '运维工程师 · 日常作业向导',
      subtitle: '4 步快速掌握高频机房巡检与排障工作流',
      description:
        '您具备机房拓扑、设备维护、网口接线、告警处置与远程终端权限。以下 4 个场景覆盖日常 90% 现场运维操作。',
      steps: [
        { title: '2D / 3D 视图与全局搜索', desc: '快速切换平面图与 3D 全景，按名称/IP/SN/标签定位设备。' },
        { title: 'U 位管理与状态采集', desc: '维护设备上下架、拖拽调位、连通性校验与一键采集遥测。' },
        { title: '网口同步与自动发现', desc: '同步网卡与交换机端口，运行 LLDP/MAC 自动发现并核对网络拓扑。' },
        { title: '告警闭环与远程终端', desc: '分级处置硬件/链路告警，一键拉起 WebSSH / Telnet 现场排障。' },
      ],
    };
  }

  return {
    role: 'viewer',
    title: '只读查看者 · 机房查阅向导',
    subtitle: '3 步快速熟悉机房浏览、定位与台账导出',
    description:
      '您可以随时以只读方式巡览 2D / 3D 机房视图、搜索资产位置、查阅网络互联拓扑并导出设备清单。',
    steps: [
      { title: '2D 平面图与 3D 全景交互', desc: '点机排看正视图、点机柜看 U 位；3D 支持旋转/平移/缩放与右键看跳线。' },
      { title: '全局搜索一键定位', desc: '按设备名、IP、型号、SN、使用人或标签快速定位机柜与 U 位。' },
      { title: '网络拓扑与表格导出', desc: '按网段/网络平面查阅网络拓扑，或在设备总览导出资产报表。' },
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
    const canManageUsers = hasPermission(user, 'user:manage');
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

    const accountActions: GuideAction[] = [
      { label: '修改密码', type: 'open_change_password' },
    ];
    if (canManageUsers) {
      accountActions.push({ label: '前往成员管理', type: 'switch_tab', tab: 'users' });
    }

    return [
      {
        id: ADMIN_ACCOUNT_SECURITY_STEP_ID,
        step: 1,
        title: '账号安全与成员协作',
        summary: '修改默认管理员密码，并按团队分工创建运维工程师或只读账号。',
        tips: [
          '点击下方「修改密码」完成密码更新后，本步骤会自动标记为完成。',
          '在「成员管理」中可为不同岗位分配内置角色，也支持细粒度权限覆盖与强制下线。',
        ],
        completed: manualSet.has(ADMIN_ACCOUNT_SECURITY_STEP_ID),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: userBadge,
        actions: accountActions,
      },
      {
        id: 'admin-room-layout',
        step: 2,
        title: '搭建真实机房布局（清理演示数据）',
        summary: '手动清理带 [demo] 标记的演示机排并规划真实机排与机柜。',
        tips: [
          '进入「机房拓扑」2D 平面图，点击工具栏「编辑布局」，手动删除或修改演示机排/机柜。',
          '使用「新建机排」按实际机房排列与朝向创建机柜，调整完毕后务必点击「保存修改」落库。',
          '系统自动检测：剩余演示设备为 0 且真实机柜数大于 0 时自动完成。',
        ],
        completed: Boolean(metrics && metrics.demoDeviceCount === 0 && metrics.totalRacks > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: layoutBadge,
        actions: [{ label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' }],
      },
      {
        id: 'admin-real-devices',
        step: 3,
        title: '录入真实机房设备',
        summary: '在真实机柜中按 U 位录入服务器、交换机、存储等核心资产。',
        tips: [
          '推荐使用「两步录入法」：在机柜抽屉先选空 U 位与设备 U 高，再填写 IP、型号、使用人与凭据。',
          '录入 SSH / BMC 账号密码后，先点击「连通性校验」确认网络与鉴权通过再保存。',
          '系统自动检测：录入至少 1 台非演示真实设备后自动完成。',
        ],
        completed: Boolean(metrics && metrics.realDeviceCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: realDeviceBadge,
        actions: [
          { label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' },
          { label: '设备总览', type: 'switch_tab', tab: 'devices' },
        ],
      },
      {
        id: 'admin-first-collect',
        step: 4,
        title: '完成首次硬件状态采集',
        summary: '对真实设备执行首次采集，点亮在线状态、温度与硬件健康监控。',
        tips: [
          '在「机房拓扑」顶部工具栏点击「一键采集」，或在单台设备详情中触发采集。',
          '采集器会自动跳过备注含 [demo] 的演示设备，仅对真实设备拉取遥测。',
          '系统自动检测：至少 1 台真实设备成功产出采集时间戳后自动完成。',
        ],
        completed: Boolean(metrics && metrics.collectedRealCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: collectBadge,
        actions: [{ label: '前往机房拓扑采集', type: 'switch_tab', tab: 'topology' }],
      },
      {
        id: 'admin-ports-links',
        step: 5,
        title: '同步网口与自动发现接线',
        summary: '拉取物理网口与 MAC 地址，自动发现设备连线并生成网络拓扑图。',
        tips: [
          '推荐顺序：交换机配 SSH/Telnet → 网口接线「同步网口」→「LLDP/MAC 自动发现」→ 网络拓扑自动出图。',
          '写入前可逐条核对新增与冲突连线，避免误覆盖已有的手工接线记录。',
          '系统自动检测：存在至少 1 条不涉及演示设备的真实连线后自动完成。',
        ],
        completed: Boolean(metrics && metrics.realLinkCount > 0),
        autoDetected: true,
        canManualToggle: false,
        metricBadge: linkBadge,
        actions: [
          { label: '前往网口接线', type: 'switch_tab', tab: 'cabling' },
          { label: '查看网络拓扑', type: 'switch_tab', tab: 'nettopo' },
        ],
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
        actions: [
          { label: '启动首页导览', type: 'start_tour' },
          { label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' },
        ],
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
        actions: [{ label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' }],
      },
      {
        id: 'op-cabling-nettopo',
        step: 3,
        title: '掌握网口同步、LLDP 自动发现与网络拓扑',
        summary: '按标准流程同步网口与 MAC，自动发现接线并在网络拓扑中核对。',
        tips: [
          '操作顺序：交换机配 SSH → 网口接线「同步网口」→ 运行「LLDP/MAC 自动发现」→ 到「网络拓扑」检查互联图。',
          '网口详情中的对端链接可一键跳转 3D 视图并高亮该条跳线两端。',
        ],
        completed: manualSet.has('op-cabling-nettopo'),
        autoDetected: false,
        canManualToggle: true,
        metricBadge: linkBadge,
        actions: [
          { label: '前往网口接线', type: 'switch_tab', tab: 'cabling' },
          { label: '查看网络拓扑', type: 'switch_tab', tab: 'nettopo' },
        ],
      },
      {
        id: 'op-alerts-console',
        step: 4,
        title: '掌握告警处置与 WebSSH / Telnet 远程终端',
        summary: '快速定位告警根因并执行忽略/恢复处置，必要时直连终端排查。',
        tips: [
          '在「告警监控」按严重级别和类型筛选异常，支持忽略维护中告警或标记已恢复。',
          '打开设备详情点击终端入口即可在浏览器内发起 WebSSH / Telnet 会话。',
        ],
        completed: manualSet.has('op-alerts-console'),
        autoDetected: false,
        canManualToggle: true,
        actions: [{ label: '前往告警监控', type: 'switch_tab', tab: 'alerts' }],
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
      actions: [
        { label: '启动首页导览', type: 'start_tour' },
        { label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' },
      ],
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
      actions: [{ label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' }],
    },
    {
      id: 'viewer-topo-export',
      step: 3,
      title: '查阅网络拓扑与导出设备总览表格',
      summary: '按网络平面查阅设备互联结构，并在设备总览中筛选导出资产清单。',
      tips: [
        '在「网络拓扑」支持按机排、设备类型、网段与网络平面过滤，点选节点可反向跳转 2D/3D 机柜。',
        '在「设备总览」支持多维组合筛选、拖动调整列宽并导出表格用于台账核对与汇报。',
      ],
      completed: manualSet.has('viewer-topo-export'),
      autoDetected: false,
      canManualToggle: true,
      actions: [
        { label: '查看网络拓扑', type: 'switch_tab', tab: 'nettopo' },
        { label: '前往设备总览', type: 'switch_tab', tab: 'devices' },
      ],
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
    actionLabel: '前往机房拓扑',
  },
  {
    id: 'nettopo',
    title: '网络拓扑',
    purpose: '基于物理网口与接线关系自动绘制设备互联拓扑，支持按网段与网络平面聚焦排查。',
    tips: [
      '连线数据源自「网口接线」，若拓扑为空请先为交换机配置凭据并完成网口同步与自动发现。',
      '支持按机排、机柜、设备类型、网段、网络平面与链路状态筛选视图。',
      '拥有拓扑写权限时可拖拽节点微调排布并保存自定义布局，也可随时重置为自动布局。',
      '点击任意节点可一键定位回 2D 机柜抽屉或 3D 视图，并自动带返回按钮回到网络拓扑。',
    ],
    actionLabel: '前往网络拓扑',
  },
  {
    id: 'cabling',
    title: '网口接线',
    purpose: '统一管理服务器、交换机、存储的物理端口、MAC 地址与线缆连接，提供 LLDP/MAC 自动发现。',
    tips: [
      '标准顺序：交换机配 SSH/Telnet → 点击「同步网口」拉取端口与 MAC → 运行「LLDP/MAC 自动发现」→ 核对并写入。',
      '自动发现结果区分新增、已匹配与冲突三类，冲突项可对比已有连线后决定是否替换。',
      '支持记录线缆类型、编号、长度、网络平面、VLAN 以及连接机房外上联设备的外部端点。',
      '列表中的定位按钮可直接跳转到 3D 视图并聚焦该条跳线及两端设备。',
    ],
    actionLabel: '前往网口接线',
  },
  {
    id: 'devices',
    title: '设备总览',
    purpose: '以全量资产表格集中展示设备位置、IP、硬件配置、采集健康状态、标签与使用人，支持导出。',
    tips: [
      '支持按类型、在线状态、健康级别、机排、标签和关键词多维组合筛选。',
      '拖动表头右侧竖线即可自定义列宽，方便并排核对主机名、管理 IP、BMC IP 与序列号。',
      '可将当前筛选后的资产清单导出为表格，便于日常盘点与交付验收。',
      '点击任意行中的定位按钮可直接跳转对应机柜抽屉或 3D 视图。',
    ],
    actionLabel: '前往设备总览',
  },
  {
    id: 'alerts',
    title: '告警监控',
    purpose: '汇总设备离线、进风/核心高温、硬件异常、采集失败与故障链路告警，支持分级闭环处置。',
    tips: [
      '优先查看告警卡片中的具体错误原因，快速区分网络不可达、凭据失效或真实硬件故障。',
      '有告警处置权限的成员可「忽略」维护期告警或标记「已恢复」，后续均可撤销恢复监控。',
      '采集类报错建议跳转设备编辑页点击「连通性校验」逐项验证 SSH / BMC。',
      '链路状态类告警可直接跳转「网口接线」排查两端端口状态。',
    ],
    actionLabel: '前往告警监控',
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
    actionLabel: '前往审计追踪',
  },
  {
    id: 'users',
    title: '成员管理',
    permission: 'user:manage',
    purpose: '维护团队成员账号生命周期、角色授权、细粒度权限微调、密码重置与强制下线。',
    tips: [
      '内置系统管理员、运维工程师、只读查看者三种角色，满足大多数团队权限边界。',
      '可对单个成员开启自定义权限（例如单独授予或收回「设备凭据访问」「审计日志查看」）。',
      '回收权限或成员离职时，禁用账号并点击「强制下线」可令旧登录令牌立即失效。',
    ],
    actionLabel: '前往成员管理',
  },
  {
    id: 'tags',
    title: '标签管理',
    purpose: '按业务系统、环境、集群或责任组维护彩色标签，实现跨机柜多维资产归类。',
    tips: [
      '建议约定简洁规范的标签命名（如 生产网、AI训练、核心存储），避免同义重复标签。',
      '标签列表展示关联设备数量，删除前请确认不再用于日常筛选或报表导出。',
      '为设备打标后，可在机房全局搜索与设备总览中按标签快速聚焦目标资产。',
    ],
    actionLabel: '前往标签管理',
  },
];

export function getModuleGuides(user: User): ModuleGuideItem[] {
  return ALL_MODULE_GUIDES.filter((item) => !item.permission || hasPermission(user, item.permission));
}

export const GUIDE_FAQS: GuideFaqItem[] = [
  {
    id: 'faq-collect-unknown',
    question: '一键采集无数据，或设备状态一直显示「未知」怎么排查？',
    answers: [
      '检查设备备注（notes）中是否带有 [demo] 标记：系统采集器会自动跳过演示设备，不会对其发起真实轮询。',
      '打开设备编辑弹窗，确认管理 IP / BMC IP、端口与凭据填写正确，点击「连通性校验」查看具体握手耗时或报错。',
      '确认 RackOps 服务端主机到目标设备 SSH(22) / Redfish(443) / IPMI(623) 网络可达，并在「告警监控」查看详细采集报错。',
    ],
    relatedAction: { label: '前往告警监控排查', type: 'switch_tab', tab: 'alerts' },
  },
  {
    id: 'faq-nettopo-empty',
    question: '网络拓扑图为空，或缺少部分设备的连线怎么办？',
    answers: [
      '网络拓扑根据「网口接线」数据生成，仅录入设备但尚未建立接线关系时不会出现连线。',
      '请按顺序操作：① 先给交换机配置好 SSH/Telnet 凭据；② 在「网口接线」点击「同步网口」拉取端口与 MAC；③ 运行「LLDP/MAC 自动发现」并确认写入。',
      '若目标交换机未开启 LLDP 或部分口连向机房外设备，可在网口接线页手工补充连线，并检查网络拓扑页是否启用了过严的筛选条件。',
    ],
    relatedAction: { label: '前往网口接线', type: 'switch_tab', tab: 'cabling' },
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
    relatedAction: { label: '前往机房拓扑', type: 'switch_tab', tab: 'topology' },
  },
  {
    id: 'faq-clean-demo',
    question: '如何手动清理系统自带的演示机房数据？',
    answers: [
      '为避免误删已录入的真实资产，平台不提供一键清空按钮，推荐通过 2D 布局编辑安全清理。',
      '进入「机房拓扑」2D 平面图 → 点击工具栏「编辑布局」→ 手动删除带 [demo] 演示设备的机排或机柜（或改名后逐台删除演示设备）→ 新建您的真实机排 → 点击「保存修改」生效。',
    ],
    relatedAction: { label: '前往机房拓扑清理', type: 'switch_tab', tab: 'topology' },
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

export function getTourSteps(user: User): TourStepConfig[] {
  const hasAdminMenus =
    hasPermission(user, 'audit:read') || hasPermission(user, 'user:manage');

  const rawSteps: TourStepConfig[] = [
    {
      id: 'nav-tabs',
      target: '[data-tour="nav-tabs"]',
      title: '核心功能导航栏',
      description: `在这里快速切换机房拓扑、网络拓扑、网口接线、设备总览、告警监控与标签管理${
        hasAdminMenus ? '，以及您拥有权限的审计追踪与成员管理' : ''
      }。`,
      placement: 'bottom',
    },
    {
      id: 'view-switch',
      target: '[data-tour="view-switch"]',
      title: '2D 平面图与 3D 全景切换',
      description:
        '2D 平面图适合规划布局与点击进入机排/机柜；3D 全景支持左键旋转、右键平移、滚轮缩放，右键点击设备可查看该设备跳线。',
      placement: 'bottom',
    },
    {
      id: 'layout-edit',
      target: '[data-tour="layout-edit"]',
      permission: 'topology:write',
      title: '编辑机房布局与新建机排',
      description:
        '点击「编辑布局」可拖动机排/机柜或清理演示机排，也可点击「新建机排」扩充机柜。所有布局改动需点击「保存修改」才会生效。',
      placement: 'bottom',
    },
    {
      id: 'global-collect',
      target: '[data-tour="global-collect"]',
      permission: 'device:write',
      title: '一键采集全机房硬件状态',
      description:
        '点击立即触发全机房真实设备的在线状态、电源、温度与硬件健康采集（备注带 [demo] 的演示设备会自动跳过）。',
      placement: 'bottom',
    },
    {
      id: 'global-search',
      target: '[data-tour="global-search"]',
      title: '全局搜索一键定位资产',
      description:
        '输入设备名、管理 IP、BMC IP、型号、序列号 SN、使用人或标签名，点击搜索结果即可直接高亮并定位机柜与设备。',
      placement: 'bottom',
    },
    {
      id: 'guide-trigger',
      target: '[data-tour="guide-trigger"]',
      title: '随时重新打开操作向导',
      description:
        '之后任何时候都可以点击这里查看上手清单进度、分模块操作指南、常见排错 FAQ，或再次启动本界面导览。',
      placement: 'bottom',
    },
  ];

  return rawSteps.filter((step) => !step.permission || hasPermission(user, step.permission));
}
