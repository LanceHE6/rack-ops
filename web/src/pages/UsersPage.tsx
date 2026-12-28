import React, { useState, useEffect, useMemo } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ResizableTable } from '../components/ResizableTable';
import { useFullScreenLoading } from '../components/FullScreenLoading';
import type { TourCommand } from '../components/onboarding/guideConfig';
import {
  TableHeader,
  TableColumn,
  TableBody,
  TableRow,
  TableCell,
  Button,
  Chip,
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Input,
  Select,
  SelectItem,
  Switch,
  Checkbox,
  Tooltip,
} from '@heroui/react';
import {
  Users as UsersIcon,
  Plus,
  Trash2,
  RefreshCw,
  Pencil,
  KeyRound,
  LogOut,
  ShieldCheck,
  Search,
  Eye,
  EyeOff,
  Check,
  Minus,
} from 'lucide-react';
import { User, Role, Permission, PermissionMeta, RoleMeta } from '../types';
import { api } from '../api/client';
import {
  ALL_PERMISSIONS_META,
  ALL_ROLES_META,
  ROLE_DEFAULT_PERMISSIONS,
  getUserEffectivePermissions,
  roleChipColor,
  roleLabel,
} from '../utils/permissions';
import {
  MANAGEMENT_TABLE_CLASSNAMES,
  PAGE_CONTENT_CLASS,
  PAGE_SHELL_CLASS,
  PAGE_TOOLBAR_CLASS,
  TOOLBAR_ACTION_BTN_CLASS,
  TOOLBAR_CHIP_CLASS,
  TOOLBAR_INPUT_CLASSNAMES,
  TOOLBAR_REFRESH_BTN_CLASS,
  TOOLBAR_SELECT_CLASSNAMES,
  formatDateTime,
} from '../components/tableStyles';

interface Props {
  currentUser: User;
  onCurrentUserUpdated?: (user: User) => void;
  tourCommand?: TourCommand | null;
  onTourCommandHandled?: () => void;
  tourActive?: boolean;
}

export function UsersPage({
  currentUser,
  onCurrentUserUpdated,
  tourCommand,
  onTourCommandHandled,
  tourActive = false,
}: Props) {
  const { runWithLoading } = useFullScreenLoading();
  const [users, setUsers] = useState<User[]>([]);
  const [rolesMeta, setRolesMeta] = useState<RoleMeta[]>(ALL_ROLES_META);
  const [permsMeta, setPermsMeta] = useState<PermissionMeta[]>(ALL_PERMISSIONS_META);
  const [loading, setLoading] = useState(false);

  // 搜索与筛选
  const [keyword, setKeyword] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // 消息提示
  const [pageError, setPageError] = useState('');
  const [pageSuccess, setPageSuccess] = useState('');

  // 新建 / 编辑用户弹窗
  const [formOpen, setFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [department, setDepartment] = useState('');
  const [password, setPassword] = useState('');
  const [showCreatePwd, setShowCreatePwd] = useState(false);
  const [role, setRole] = useState<Role>('viewer');
  const [enabled, setEnabled] = useState(true);
  const [useCustomPerms, setUseCustomPerms] = useState(false);
  const [selectedPerms, setSelectedPerms] = useState<Permission[]>([]);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // 重置密码弹窗
  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [resetPwd, setResetPwd] = useState('');
  const [resetPwdConfirm, setResetPwdConfirm] = useState('');
  const [showResetPwd, setShowResetPwd] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetting, setResetting] = useState(false);

  // 权限矩阵说明弹窗
  const [matrixOpen, setMatrixOpen] = useState(false);

  // 删除 / 强制下线确认
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [forceLogoutTarget, setForceLogoutTarget] = useState<User | null>(null);

  const showToast = (msg: string) => {
    setPageError('');
    setPageSuccess(msg);
    setTimeout(() => setPageSuccess((cur) => (cur === msg ? '' : cur)), 3500);
  };

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const [userList, rbacMeta] = await Promise.all([
        api.getUsers(),
        api.getRBACMeta().catch(() => null),
      ]);
      setUsers(userList || []);
      if (rbacMeta?.roles?.length) setRolesMeta(rbacMeta.roles);
      if (rbacMeta?.permissions?.length) setPermsMeta(rbacMeta.permissions);
    } catch (err: any) {
      setPageError(err.message || '加载成员列表失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const enabledAdminCount = useMemo(
    () => users.filter((u) => u.role === 'admin' && u.enabled).length,
    [users]
  );

  const permNameMap = useMemo(() => {
    const m = new Map<Permission, PermissionMeta>();
    for (const p of permsMeta) m.set(p.code, p);
    return m;
  }, [permsMeta]);

  const groupedPerms = useMemo(() => {
    const groups = new Map<string, PermissionMeta[]>();
    for (const p of permsMeta) {
      const list = groups.get(p.group) || [];
      list.push(p);
      groups.set(p.group, list);
    }
    return Array.from(groups.entries());
  }, [permsMeta]);

  const filteredUsers = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (statusFilter === 'enabled' && !u.enabled) return false;
      if (statusFilter === 'disabled' && u.enabled) return false;
      if (kw) {
        const hay = `${u.username} ${u.display_name || ''} ${u.department || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [users, keyword, roleFilter, statusFilter]);

  const stats = useMemo(
    () => ({
      total: users.length,
      admin: users.filter((u) => u.role === 'admin').length,
      operator: users.filter((u) => u.role === 'operator').length,
      viewer: users.filter((u) => u.role === 'viewer').length,
      disabled: users.filter((u) => !u.enabled).length,
    }),
    [users]
  );

  const getDeleteDisabledReason = (u: User): string | null => {
    if (u.username === 'admin') return '默认系统管理员账号 admin 不可删除';
    if (u.id === currentUser.id) return '不能删除当前登录账号';
    if (u.role === 'admin' && u.enabled && enabledAdminCount <= 1) {
      return '至少需保留一名启用状态的系统管理员';
    }
    return null;
  };

  const getToggleDisabledReason = (u: User): string | null => {
    if (u.username === 'admin') return '默认系统管理员账号 admin 不可禁用';
    if (u.id === currentUser.id) return '不能禁用当前登录账号';
    if (u.role === 'admin' && u.enabled && enabledAdminCount <= 1) {
      return '至少需保留一名启用状态的系统管理员';
    }
    return null;
  };

  const openCreateModal = () => {
    setEditingUser(null);
    setUsername('');
    setDisplayName('');
    setDepartment('');
    setPassword('');
    setShowCreatePwd(false);
    setRole('viewer');
    setEnabled(true);
    setUseCustomPerms(false);
    setSelectedPerms(ROLE_DEFAULT_PERMISSIONS.viewer);
    setFormError('');
    setFormOpen(true);
  };

  useEffect(() => {
    if (!tourCommand) return;
    if (tourCommand.action === 'users:open-create') {
      if (!formOpen) {
        openCreateModal();
      }
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'users:close-create') {
      setFormOpen(false);
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'users:close-create-if-clean') {
      const hasInput = Boolean(
        username.trim() ||
          displayName.trim() ||
          department.trim() ||
          password ||
          useCustomPerms ||
          role !== 'viewer'
      );
      if (formOpen && !editingUser && !hasInput) {
        setFormOpen(false);
      }
      onTourCommandHandled?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tourCommand,
    formOpen,
    editingUser,
    username,
    displayName,
    department,
    password,
    useCustomPerms,
    role,
    onTourCommandHandled,
  ]);

  const openEditModal = (u: User) => {
    setEditingUser(u);
    setUsername(u.username);
    setDisplayName(u.display_name || '');
    setDepartment(u.department || '');
    setPassword('');
    setRole(u.role);
    setEnabled(u.enabled);
    const hasCustom = Boolean(u.has_custom_permissions && u.username !== 'admin');
    setUseCustomPerms(hasCustom);
    setSelectedPerms(getUserEffectivePermissions(u));
    setFormError('');
    setFormOpen(true);
  };

  const handleRoleSelectChange = (nextRole: Role) => {
    setRole(nextRole);
    if (!useCustomPerms) {
      setSelectedPerms(ROLE_DEFAULT_PERMISSIONS[nextRole] || []);
    }
  };

  const togglePerm = (code: Permission, checked: boolean) => {
    setSelectedPerms((prev) => {
      if (checked) {
        return prev.includes(code) ? prev : [...prev, code];
      }
      return prev.filter((p) => p !== code);
    });
  };

  const handleSaveUser = async () => {
    setFormError('');
    if (!editingUser) {
      if (!username.trim()) {
        setFormError('请输入用户账号');
        return;
      }
      if (password.length < 6) {
        setFormError('初始密码长度不能少于 6 位');
        return;
      }
    }

    setSaving(true);
    try {
      if (!editingUser) {
        await api.createUser({
          username: username.trim(),
          display_name: displayName.trim(),
          department: department.trim(),
          password,
          role,
          custom_permissions: useCustomPerms ? selectedPerms : null,
        });
        showToast(`已创建成员 ${username.trim()}`);
      } else {
        const res = await api.updateUser(editingUser.id, {
          display_name: displayName.trim(),
          department: department.trim(),
          role,
          enabled,
          update_custom_permissions: true,
          custom_permissions:
            editingUser.username === 'admin'
              ? null
              : useCustomPerms
              ? selectedPerms
              : null,
        });
        if (res.user && res.user.id === currentUser.id) {
          onCurrentUserUpdated?.(res.user);
        }
        showToast(`已更新成员 ${editingUser.username} 的资料与权限`);
      }
      setFormOpen(false);
      await fetchUsers();
    } catch (err: any) {
      setFormError(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (u: User, nextEnabled: boolean) => {
    if (!nextEnabled) {
      const reason = getToggleDisabledReason(u);
      if (reason) {
        setPageError(reason);
        return;
      }
    }
    setPageError('');
    try {
      await api.updateUser(u.id, {
        role: u.role,
        enabled: nextEnabled,
      });
      showToast(nextEnabled ? `已启用账号 ${u.username}` : `已禁用账号 ${u.username}，其旧会话已失效`);
      await fetchUsers();
    } catch (err: any) {
      setPageError(err.message || '更新账号状态失败');
    }
  };

  const handleResetPassword = async () => {
    if (!resetTarget) return;
    if (resetPwd.length < 6) {
      setResetError('新密码长度不能少于 6 位');
      return;
    }
    if (resetPwd !== resetPwdConfirm) {
      setResetError('两次输入的新密码不一致');
      return;
    }
    setResetting(true);
    setResetError('');
    try {
      await api.updateUser(resetTarget.id, {
        role: resetTarget.role,
        enabled: resetTarget.enabled,
        new_password: resetPwd,
      });
      showToast(`已重置 ${resetTarget.username} 的密码并使其旧会话失效`);
      setResetTarget(null);
      setResetPwd('');
      setResetPwdConfirm('');
      await fetchUsers();
    } catch (err: any) {
      setResetError(err.message || '重置密码失败');
    } finally {
      setResetting(false);
    }
  };

  const doForceLogout = async () => {
    const u = forceLogoutTarget;
    if (!u) return;
    setForceLogoutTarget(null);
    setPageError('');
    try {
      await api.forceLogoutUser(u.id);
      showToast(`已强制账号 ${u.username} 下线`);
    } catch (err: any) {
      setPageError(err.message || '强制下线失败');
    }
  };

  const doDelete = async () => {
    const u = deleteTarget;
    if (!u) return;
    setDeleteTarget(null);
    setPageError('');
    try {
      await api.deleteUser(u.id);
      showToast(`已删除账号 ${u.username}`);
      await fetchUsers();
    } catch (err: any) {
      setPageError(err.message || '删除失败');
    }
  };

  const isEditingDefaultAdmin = editingUser?.username === 'admin';

  return (
    <div className={PAGE_SHELL_CLASS}>
      <ConfirmDialog
        isOpen={!!deleteTarget}
        title="删除成员账号"
        message={`确认删除账号 ${deleteTarget?.username || ''}？删除后该账号无法再登录，历史审计记录仍会保留。`}
        onConfirm={doDelete}
        onClose={() => setDeleteTarget(null)}
      />
      <ConfirmDialog
        isOpen={!!forceLogoutTarget}
        title="强制下线"
        message={`确认强制使账号 ${forceLogoutTarget?.username || ''} 的全部现有登录会话立即失效？该用户需要重新输入账号密码登录。`}
        onConfirm={doForceLogout}
        onClose={() => setForceLogoutTarget(null)}
      />

      {/* 工具栏 */}
      <div className={PAGE_TOOLBAR_CLASS}>
        <Chip
          size="sm"
          variant="flat"
          className={TOOLBAR_CHIP_CLASS}
          startContent={<UsersIcon className="w-3.5 h-3.5 ml-1 text-sky-400" />}
        >
          共 {stats.total} 人
        </Chip>
        <Chip size="sm" variant="flat" color="primary" className="h-7 text-xs">
          管理员 {stats.admin}
        </Chip>
        <Chip size="sm" variant="flat" color="secondary" className="h-7 text-xs">
          运维 {stats.operator}
        </Chip>
        <Chip size="sm" variant="flat" className={TOOLBAR_CHIP_CLASS}>
          只读 {stats.viewer}
        </Chip>
        {stats.disabled > 0 && (
          <Chip size="sm" variant="flat" color="danger" className="h-7 text-xs">
            已禁用 {stats.disabled}
          </Chip>
        )}

        <Input
          size="sm"
          isClearable
          placeholder="搜索账号 / 姓名 / 部门"
          value={keyword}
          onValueChange={setKeyword}
          startContent={<Search className="w-3.5 h-3.5 text-slate-400" />}
          className="w-56"
          classNames={TOOLBAR_INPUT_CLASSNAMES}
        />
        <Select
          disableAnimation
          size="sm"
          aria-label="按角色筛选"
          selectedKeys={[roleFilter]}
          onChange={(e) => setRoleFilter(e.target.value || 'all')}
          className="w-32"
          classNames={TOOLBAR_SELECT_CLASSNAMES}
        >
          <SelectItem key="all">全部角色</SelectItem>
          <SelectItem key="admin">系统管理员</SelectItem>
          <SelectItem key="operator">运维工程师</SelectItem>
          <SelectItem key="viewer">只读查看者</SelectItem>
        </Select>
        <Select
          disableAnimation
          size="sm"
          aria-label="按状态筛选"
          selectedKeys={[statusFilter]}
          onChange={(e) => setStatusFilter(e.target.value || 'all')}
          className="w-28"
          classNames={TOOLBAR_SELECT_CLASSNAMES}
        >
          <SelectItem key="all">全部状态</SelectItem>
          <SelectItem key="enabled">正常启用</SelectItem>
          <SelectItem key="disabled">已禁用</SelectItem>
        </Select>

        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="flat"
            data-tour="users-matrix"
            className={TOOLBAR_REFRESH_BTN_CLASS}
            startContent={<ShieldCheck className="w-3.5 h-3.5 text-sky-400" />}
            onPress={() => setMatrixOpen(true)}
          >
            权限矩阵
          </Button>
          <Button
            size="sm"
            variant="flat"
            className={TOOLBAR_REFRESH_BTN_CLASS}
            startContent={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onPress={() => runWithLoading(fetchUsers, '正在刷新成员列表...')}
            isLoading={loading}
          >
            刷新
          </Button>
          <Button
            size="sm"
            color="primary"
            data-tour="users-create"
            className={TOOLBAR_ACTION_BTN_CLASS}
            startContent={<Plus className="w-4 h-4" />}
            onPress={openCreateModal}
          >
            新建成员
          </Button>
        </div>
      </div>

      {pageError && (
        <div className="mx-4 mt-2 px-3 py-2 rounded-lg bg-red-950/70 border border-red-800/80 text-xs text-red-200">
          {pageError}
        </div>
      )}
      {pageSuccess && (
        <div className="mx-4 mt-2 px-3 py-2 rounded-lg bg-emerald-950/60 border border-emerald-800/70 text-xs text-emerald-200">
          {pageSuccess}
        </div>
      )}

      {/* 成员表 */}
      <div className={PAGE_CONTENT_CLASS}>
        <ResizableTable
          aria-label="成员管理表"
          radius="lg"
          classNames={MANAGEMENT_TABLE_CLASSNAMES}
        >
          <TableHeader>
            <TableColumn className="w-12 text-center">序号</TableColumn>
            <TableColumn>账号 / 姓名</TableColumn>
            <TableColumn>部门 / 备注</TableColumn>
            <TableColumn className="w-32">角色模板</TableColumn>
            <TableColumn>生效权限</TableColumn>
            <TableColumn className="w-32">账号状态</TableColumn>
            <TableColumn className="w-44">最后登录</TableColumn>
            <TableColumn className="w-44 text-center">操作</TableColumn>
          </TableHeader>
          <TableBody
            emptyContent={loading ? '加载中...' : '暂无匹配成员'}
            items={filteredUsers.map((u, idx) => ({ ...u, _idx: idx + 1 }))}
          >
            {(u) => {
              const effPerms = getUserEffectivePermissions(u);
              const deleteReason = getDeleteDisabledReason(u);
              const toggleReason = getToggleDisabledReason(u);
              const permSummaryText =
                effPerms.length === 0
                  ? '仅只读浏览'
                  : effPerms.map((code) => permNameMap.get(code)?.name || code).join('、');

              return (
                <TableRow key={u.id}>
                  <TableCell className="text-center font-mono text-slate-400">{u._idx}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-slate-100">{u.username}</span>
                      {u.id === currentUser.id && (
                        <Chip size="sm" variant="flat" color="success" className="h-5 text-[11px]">
                          当前
                        </Chip>
                      )}
                    </div>
                    {u.display_name && (
                      <div className="text-xs text-slate-400 mt-0.5">{u.display_name}</div>
                    )}
                  </TableCell>
                  <TableCell className="text-slate-300">
                    {u.department || <span className="text-slate-500">—</span>}
                  </TableCell>
                  <TableCell>
                    <Chip size="sm" color={roleChipColor(u.role)} variant="flat" className="text-xs">
                      {roleLabel(u.role)}
                    </Chip>
                  </TableCell>
                  <TableCell>
                    <Tooltip
                      content={
                        <div className="max-w-xs py-1 text-xs space-y-1">
                          <div className="font-semibold text-sky-300">
                            {u.has_custom_permissions ? '自定义权限集合' : `${roleLabel(u.role)}默认权限`}
                          </div>
                          <div className="text-slate-200 leading-relaxed">{permSummaryText}</div>
                        </div>
                      }
                    >
                      <div className="inline-flex items-center gap-1.5 cursor-help">
                        <Chip
                          size="sm"
                          variant="flat"
                          color={u.has_custom_permissions ? 'warning' : 'default'}
                          className="text-xs"
                        >
                          {u.has_custom_permissions ? '自定义' : '角色默认'} · {effPerms.length} 项
                        </Chip>
                      </div>
                    </Tooltip>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Tooltip content={toggleReason || (u.enabled ? '点击禁用账号' : '点击启用账号')}>
                        <span>
                          <Switch
                            size="sm"
                            color="success"
                            isSelected={u.enabled}
                            isDisabled={Boolean(u.enabled && toggleReason)}
                            aria-label={`切换 ${u.username} 启用状态`}
                            onValueChange={(val) => handleToggleEnabled(u, val)}
                          />
                        </span>
                      </Tooltip>
                      <span className={`text-xs ${u.enabled ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {u.enabled ? '启用' : '禁用'}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-slate-400 whitespace-nowrap">
                    {formatDateTime(u.last_login_at)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <Tooltip content="编辑资料与权限">
                        <Button
                          size="sm"
                          variant="light"
                          isIconOnly
                          className="text-sky-400"
                          aria-label="编辑资料与权限"
                          onPress={() => openEditModal(u)}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                      </Tooltip>
                      <Tooltip content="重置密码">
                        <Button
                          size="sm"
                          variant="light"
                          isIconOnly
                          className="text-amber-400"
                          aria-label="重置密码"
                          onPress={() => {
                            setResetTarget(u);
                            setResetPwd('');
                            setResetPwdConfirm('');
                            setShowResetPwd(false);
                            setResetError('');
                          }}
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </Button>
                      </Tooltip>
                      <Tooltip content="强制下线（使旧会话立即失效）">
                        <Button
                          size="sm"
                          variant="light"
                          isIconOnly
                          className="text-slate-300 hover:text-amber-300"
                          isDisabled={u.id === currentUser.id}
                          aria-label="强制下线"
                          onPress={() => setForceLogoutTarget(u)}
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </Button>
                      </Tooltip>
                      <Tooltip content={deleteReason || '删除成员'}>
                        <span>
                          <Button
                            size="sm"
                            variant="light"
                            color="danger"
                            isIconOnly
                            isDisabled={Boolean(deleteReason)}
                            aria-label={deleteReason || '删除成员'}
                            onPress={() => setDeleteTarget(u)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </span>
                      </Tooltip>
                    </div>
                  </TableCell>
                </TableRow>
              );
            }}
          </TableBody>
        </ResizableTable>
      </div>

      {/* 新建 / 编辑成员弹窗 */}
      <Modal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        size="2xl"
        scrollBehavior="inside"
        isDismissable={!tourActive}
        isKeyboardDismissDisabled={tourActive}
        classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
      >
        <ModalContent>
          <ModalHeader className="border-b border-slate-800">
            {editingUser ? `编辑成员：${editingUser.username}` : '新建成员账号'}
          </ModalHeader>
          <ModalBody className="py-4 space-y-4">
            {formError && (
              <div className="p-2.5 text-xs rounded-lg bg-red-950/80 border border-red-800 text-red-200">
                {formError}
              </div>
            )}

            <div data-tour="user-form-basic" className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="用户账号"
                  size="sm"
                  isRequired={!editingUser}
                  isDisabled={Boolean(editingUser)}
                  value={username}
                  onValueChange={setUsername}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />
                <Input
                  label="姓名 / 昵称"
                  size="sm"
                  value={displayName}
                  onValueChange={setDisplayName}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />
                <Input
                  label="部门 / 备注"
                  size="sm"
                  value={department}
                  onValueChange={setDepartment}
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />
                <Select
                  disableAnimation
                  label="基础角色模板"
                  size="sm"
                  isDisabled={isEditingDefaultAdmin}
                  selectedKeys={[role]}
                  onChange={(e) => handleRoleSelectChange((e.target.value as Role) || 'viewer')}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  {rolesMeta.map((rm) => (
                    <SelectItem key={rm.role}>
                      {rm.name}（{rm.role}）
                    </SelectItem>
                  ))}
                </Select>
              </div>

              {!editingUser && (
                <Input
                  label="初始密码（至少 6 位）"
                  type={showCreatePwd ? 'text' : 'password'}
                  size="sm"
                  isRequired
                  value={password}
                  onValueChange={setPassword}
                  endContent={
                    <button
                      type="button"
                      className="text-slate-400 hover:text-slate-200 focus:outline-none"
                      onClick={() => setShowCreatePwd((v) => !v)}
                    >
                      {showCreatePwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  }
                  classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
                />
              )}
            </div>

            {editingUser && (
              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-800/60 border border-slate-700/70">
                <div>
                  <div className="text-sm font-medium text-slate-200">账号启用状态</div>
                  <div className="text-xs text-slate-400">
                    禁用后该账号无法登录，且已有登录会话会立即失效
                  </div>
                </div>
                <Switch
                  size="sm"
                  color="success"
                  isSelected={enabled}
                  isDisabled={Boolean(enabled && getToggleDisabledReason(editingUser))}
                  onValueChange={setEnabled}
                />
              </div>
            )}

            {/* 细粒度模块权限配置 */}
            <div data-tour="user-form-role" className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-slate-200 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-sky-400" />
                    细粒度模块权限
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    {isEditingDefaultAdmin
                      ? '默认管理员 admin 始终保留全部系统权限'
                      : useCustomPerms
                      ? '已启用自定义权限，可按模块自由勾选或取消'
                      : `当前沿用「${roleLabel(role)}」默认权限（共 ${(ROLE_DEFAULT_PERMISSIONS[role] || []).length} 项）`}
                  </div>
                </div>
                {!isEditingDefaultAdmin && (
                  <div className="flex items-center gap-2">
                    {useCustomPerms && (
                      <Button
                        size="sm"
                        variant="flat"
                        className="h-7 text-xs bg-slate-800 text-slate-300"
                        onPress={() => {
                          setUseCustomPerms(false);
                          setSelectedPerms(ROLE_DEFAULT_PERMISSIONS[role] || []);
                        }}
                      >
                        恢复角色默认
                      </Button>
                    )}
                    <Switch
                      size="sm"
                      isSelected={useCustomPerms}
                      onValueChange={(val) => {
                        setUseCustomPerms(val);
                        if (!val) {
                          setSelectedPerms(ROLE_DEFAULT_PERMISSIONS[role] || []);
                        }
                      }}
                    >
                      <span className="text-xs text-slate-300">自定义权限</span>
                    </Switch>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {groupedPerms.map(([groupName, items]) => (
                  <div
                    key={groupName}
                    className="rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5 space-y-2"
                  >
                    <div className="text-xs font-semibold text-sky-400">{groupName}</div>
                    <div className="space-y-1.5">
                      {items.map((pm) => {
                        const checked = isEditingDefaultAdmin
                          ? true
                          : useCustomPerms
                          ? selectedPerms.includes(pm.code)
                          : (ROLE_DEFAULT_PERMISSIONS[role] || []).includes(pm.code);
                        return (
                          <div key={pm.code} className="flex items-start gap-2">
                            <Checkbox
                              size="sm"
                              isSelected={checked}
                              isDisabled={isEditingDefaultAdmin || !useCustomPerms}
                              onValueChange={(val) => togglePerm(pm.code, val)}
                              classNames={{ label: 'text-xs text-slate-200' }}
                            >
                              <div className="leading-tight">
                                <div className="font-medium text-slate-200">{pm.name}</div>
                                <div className="text-[11px] text-slate-400 mt-0.5">{pm.description}</div>
                              </div>
                            </Checkbox>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </ModalBody>
          <ModalFooter className="border-t border-slate-800">
            <Button variant="flat" onPress={() => setFormOpen(false)}>
              取消
            </Button>
            <Button color="primary" isLoading={saving} onPress={handleSaveUser}>
              {editingUser ? '保存修改' : '确认创建'}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 重置密码弹窗 */}
      <Modal
        isOpen={!!resetTarget}
        onClose={() => setResetTarget(null)}
        size="sm"
        classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
      >
        <ModalContent>
          <ModalHeader className="border-b border-slate-800">
            重置密码：{resetTarget?.username}
          </ModalHeader>
          <ModalBody className="py-4 space-y-3">
            {resetError && (
              <div className="p-2.5 text-xs rounded-lg bg-red-950/80 border border-red-800 text-red-200">
                {resetError}
              </div>
            )}
            <Input
              label="新密码（至少 6 位）"
              type={showResetPwd ? 'text' : 'password'}
              size="sm"
              value={resetPwd}
              onValueChange={setResetPwd}
              endContent={
                <button
                  type="button"
                  className="text-slate-400 hover:text-slate-200 focus:outline-none"
                  onClick={() => setShowResetPwd((v) => !v)}
                >
                  {showResetPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              }
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              label="确认新密码"
              type={showResetPwd ? 'text' : 'password'}
              size="sm"
              value={resetPwdConfirm}
              onValueChange={setResetPwdConfirm}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <p className="text-xs text-slate-400">
              重置成功后，该账号所有现有登录会话将立即失效。
            </p>
          </ModalBody>
          <ModalFooter className="border-t border-slate-800">
            <Button variant="flat" onPress={() => setResetTarget(null)}>
              取消
            </Button>
            <Button color="primary" isLoading={resetting} onPress={handleResetPassword}>
              确认重置
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* 预设角色权限矩阵弹窗 */}
      <Modal
        isOpen={matrixOpen}
        onClose={() => setMatrixOpen(false)}
        size="3xl"
        scrollBehavior="inside"
        classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
      >
        <ModalContent>
          <ModalHeader className="border-b border-slate-800 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-sky-400" />
            <span>角色与模块权限矩阵</span>
          </ModalHeader>
          <ModalBody className="py-4 space-y-3">
            <p className="text-xs text-slate-400">
              下方展示三种预设角色的默认权限；编辑具体成员时，还可在角色模板基础上开启「自定义权限」按需微调。
            </p>
            <div className="overflow-auto rounded-xl border border-slate-800">
              <table className="w-full text-xs">
                <thead>
                  <tr>
                    <th className="py-2.5 px-3 text-left">模块权限</th>
                    <th className="py-2.5 px-3 text-left">权限说明</th>
                    {rolesMeta.map((rm) => (
                      <th key={rm.role} className="py-2.5 px-3 text-center whitespace-nowrap">
                        {rm.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {permsMeta.map((pm) => (
                    <tr key={pm.code}>
                      <td className="py-2 px-3 font-medium text-slate-200 whitespace-nowrap">
                        {pm.name}
                        <span className="ml-1.5 text-[11px] font-mono text-slate-500">{pm.code}</span>
                      </td>
                      <td className="py-2 px-3 text-slate-400">{pm.description}</td>
                      {rolesMeta.map((rm) => {
                        const granted = rm.permissions.includes(pm.code);
                        return (
                          <td key={rm.role} className="py-2 px-3 text-center">
                            {granted ? (
                              <Check className="w-4 h-4 text-emerald-400 inline-block" />
                            ) : (
                              <Minus className="w-4 h-4 text-slate-600 inline-block" />
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ModalBody>
          <ModalFooter className="border-t border-slate-800">
            <Button color="primary" variant="flat" onPress={() => setMatrixOpen(false)}>
              知道了
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
