import React, { useState, useEffect, useMemo } from 'react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ResizableTable } from '../components/ResizableTable';
import { useFullScreenLoading } from '../components/FullScreenLoading';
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
} from '@heroui/react';
import { Users as UsersIcon, Plus, Trash2, RefreshCw } from 'lucide-react';
import { User, Role } from '../types';
import { api } from '../api/client';
import {
  MANAGEMENT_TABLE_CLASSNAMES,
  PAGE_CONTENT_CLASS,
  PAGE_SHELL_CLASS,
  PAGE_TOOLBAR_CLASS,
  TOOLBAR_ACTION_BTN_CLASS,
  TOOLBAR_CHIP_CLASS,
  TOOLBAR_REFRESH_BTN_CLASS,
} from '../components/tableStyles';

export function UsersPage() {
  const { runWithLoading } = useFullScreenLoading();
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);

  // 表单状态
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [modalError, setModalError] = useState('');
  const [pageError, setPageError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const data = await api.getUsers();
      setUsers(data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const adminCount = useMemo(
    () => users.filter((u) => u.role === 'admin').length,
    [users]
  );

  const getDeleteDisabledReason = (u: User): string | null => {
    if (u.username === 'admin') {
      return '默认系统管理员账号 admin 不可删除';
    }
    if (u.role === 'admin' && adminCount <= 1) {
      return '至少需保留一名系统管理员账号';
    }
    return null;
  };

  const handleCreate = async () => {
    if (!username.trim() || !password.trim()) {
      setModalError('请输入用户名和密码');
      return;
    }
    setModalError('');
    try {
      await api.createUser({
        username: username.trim(),
        password: password.trim(),
        role,
      });
      setModalOpen(false);
      setUsername('');
      setPassword('');
      fetchUsers();
    } catch (err: any) {
      setModalError(err.message || '创建用户失败');
    }
  };

  const handleDelete = (u: User) => {
    const reason = getDeleteDisabledReason(u);
    if (reason) {
      setPageError(reason);
      return;
    }
    setPageError('');
    setDeleteTarget(u);
  };

  const doDelete = async () => {
    const u = deleteTarget;
    if (!u) return;
    setDeleteTarget(null);
    setPageError('');
    try {
      await api.deleteUser(u.id);
      fetchUsers();
    } catch (err: any) {
      setPageError(err.message || '删除失败');
    }
  };

  return (
    <div className={PAGE_SHELL_CLASS}>
      <ConfirmDialog
        isOpen={!!deleteTarget}
        title="删除用户"
        message={`确认删除用户 ${deleteTarget?.username || ''}？删除后该账号无法再登录，操作记录仍会保留。`}
        onConfirm={doDelete}
        onClose={() => setDeleteTarget(null)}
      />
      <div className={PAGE_TOOLBAR_CLASS}>
        <Chip
          size="sm"
          variant="flat"
          className={TOOLBAR_CHIP_CLASS}
          startContent={<UsersIcon className="w-3 h-3 ml-1 text-sky-400" />}
        >
          共 {users.length} 名成员
        </Chip>
        <Chip size="sm" variant="flat" color="primary" className="h-7 text-[11px]">
          管理员 {users.filter((u) => u.role === 'admin').length}
        </Chip>
        <Chip size="sm" variant="flat" className={TOOLBAR_CHIP_CLASS}>
          只读成员 {users.filter((u) => u.role !== 'admin').length}
        </Chip>
        <span className="text-xs text-slate-400">
          管理员（admin）拥有拓扑编辑与远程控制台权限，普通成员（viewer）仅只读访问
        </span>
        <div className="ml-auto flex items-center gap-2">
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
            className={TOOLBAR_ACTION_BTN_CLASS}
            startContent={<Plus className="w-4 h-4" />}
            onPress={() => {
              setModalError('');
              setModalOpen(true);
            }}
          >
            新建用户
          </Button>
        </div>
      </div>

      {pageError && <div className="px-5 py-2 text-xs text-rose-400">{pageError}</div>}

      <div className={PAGE_CONTENT_CLASS}>
        <ResizableTable
          aria-label="成员管理表"
          radius="lg"
          classNames={MANAGEMENT_TABLE_CLASSNAMES}
        >
          <TableHeader>
            <TableColumn className="w-12 text-center">序号</TableColumn>
            <TableColumn>用户账号</TableColumn>
            <TableColumn>权限角色</TableColumn>
            <TableColumn>账号状态</TableColumn>
            <TableColumn>创建时间</TableColumn>
            <TableColumn className="text-center">操作</TableColumn>
          </TableHeader>
          <TableBody emptyContent={loading ? '加载中...' : '暂无用户'} items={users.map((u, idx) => ({ ...u, _idx: idx + 1 }))}>
            {(u) => {
              const disabledReason = getDeleteDisabledReason(u);
              return (
                <TableRow key={u.id}>
                  <TableCell className="text-center font-mono text-slate-400">{u._idx}</TableCell>
                  <TableCell className="font-semibold text-slate-200">{u.username}</TableCell>
                  <TableCell>
                    <Chip
                      size="sm"
                      color={u.role === 'admin' ? 'primary' : 'default'}
                      variant="flat"
                      className="text-xs"
                    >
                      {u.role === 'admin' ? '系统管理员' : '只读查看者'}
                    </Chip>
                  </TableCell>
                  <TableCell>
                    <Chip size="sm" color={u.enabled ? 'success' : 'danger'} variant="dot" className="text-xs">
                      {u.enabled ? '正常启用' : '已禁用'}
                    </Chip>
                  </TableCell>
                  <TableCell className="font-mono text-slate-400">
                    {new Date(u.created_at).toLocaleString()}
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="inline-block" title={disabledReason || '删除用户'}>
                      <Button
                        size="sm"
                        variant="light"
                        color="danger"
                        isIconOnly
                        isDisabled={Boolean(disabledReason)}
                        aria-label={disabledReason || '删除用户'}
                        onPress={() => handleDelete(u)}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              );
            }}
          </TableBody>
        </ResizableTable>
      </div>

      <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} size="sm" classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}>
        <ModalContent>
          <ModalHeader className="border-b border-slate-800">新建账号</ModalHeader>
          <ModalBody className="py-4 space-y-3">
            {modalError && (
              <div className="p-2 text-xs rounded bg-red-950 border border-red-800 text-red-200">
                {modalError}
              </div>
            )}
            <Input
              label="用户名"
              size="sm"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              label="登录密码"
              type="password"
              size="sm"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Select
              disableAnimation
              label="角色权限"
              size="sm"
              selectedKeys={[role]}
              onChange={(e) => setRole(e.target.value as Role)}
              classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            >
              <SelectItem key="viewer">只读成员 (Viewer - 仅浏览与搜索)</SelectItem>
              <SelectItem key="admin">管理员 (Admin - 拓扑编辑与 WebSSH)</SelectItem>
            </Select>
          </ModalBody>
          <ModalFooter className="border-t border-slate-800">
            <Button variant="flat" onPress={() => setModalOpen(false)}>取消</Button>
            <Button color="primary" onPress={handleCreate}>确认创建</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
