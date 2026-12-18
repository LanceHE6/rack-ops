import { Permission, PermissionMeta, Role, RoleMeta, User } from '../types';

export const ALL_PERMISSIONS_META: PermissionMeta[] = [
  { code: 'topology:write', name: '机房与拓扑编辑', group: '拓扑与布局', description: '编辑机排/机柜、应用 2D 布局、保存/重置网络拓扑布局' },
  { code: 'device:write', name: '设备管理与采集', group: '资产与设备', description: '新增/编辑/删除设备、调整 U 位、触发采集与连通性校验' },
  { code: 'device:credential', name: '设备凭据访问', group: '资产与设备', description: '查看与回显设备 SSH / BMC 明文凭据（高敏权限）' },
  { code: 'cabling:write', name: '端口与接线管理', group: '网络与接线', description: '增删改网卡与端口、同步端口、管理接线与 LLDP 自动发现' },
  { code: 'alert:manage', name: '告警处置', group: '监控与告警', description: '忽略/恢复一般告警、标记/撤销告警恢复' },
  { code: 'console:webssh', name: '远程控制台', group: '运维操作', description: '通过 WebSSH 连接设备终端' },
  { code: 'tag:write', name: '标签管理', group: '资产与设备', description: '创建、编辑与删除设备标签' },
  { code: 'audit:read', name: '审计日志查看', group: '系统安全', description: '查阅平台用户登录与操作审计记录' },
  { code: 'user:manage', name: '用户与权限管理', group: '系统安全', description: '管理成员账号、分配角色与细粒度权限、重置密码与强制下线' },
];

export const ROLE_DEFAULT_PERMISSIONS: Record<Role, Permission[]> = {
  admin: ALL_PERMISSIONS_META.map((p) => p.code),
  operator: [
    'topology:write',
    'device:write',
    'cabling:write',
    'alert:manage',
    'console:webssh',
    'tag:write',
  ],
  viewer: [],
};

export const ALL_ROLES_META: RoleMeta[] = [
  {
    role: 'admin',
    name: '系统管理员',
    description: '拥有平台全部管理、高敏凭据、审计与成员权限',
    permissions: ROLE_DEFAULT_PERMISSIONS.admin,
  },
  {
    role: 'operator',
    name: '运维工程师',
    description: '负责日常机房拓扑、设备、接线、告警处置与远程终端，不含账号与高敏凭据管理',
    permissions: ROLE_DEFAULT_PERMISSIONS.operator,
  },
  {
    role: 'viewer',
    name: '只读查看者',
    description: '仅可浏览机房拓扑、设备信息、告警与接线状态',
    permissions: ROLE_DEFAULT_PERMISSIONS.viewer,
  },
];

export function roleLabel(role: Role): string {
  switch (role) {
    case 'admin':
      return '系统管理员';
    case 'operator':
      return '运维工程师';
    default:
      return '只读查看者';
  }
}

export function roleChipColor(role: Role): 'primary' | 'secondary' | 'default' {
  switch (role) {
    case 'admin':
      return 'primary';
    case 'operator':
      return 'secondary';
    default:
      return 'default';
  }
}

export function getUserEffectivePermissions(user?: User | null): Permission[] {
  if (!user) return [];
  if (user.username === 'admin') return ROLE_DEFAULT_PERMISSIONS.admin;
  if (Array.isArray(user.permissions)) return user.permissions;
  return ROLE_DEFAULT_PERMISSIONS[user.role] || [];
}

export function hasPermission(user: User | null | undefined, perm: Permission): boolean {
  if (!user) return false;
  if (user.username === 'admin') return true;
  const perms = getUserEffectivePermissions(user);
  return perms.includes(perm);
}
