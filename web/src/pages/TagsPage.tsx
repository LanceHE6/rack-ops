import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Spinner,
} from '@heroui/react';
import { Plus, Tag as TagIcon, Trash2, Save } from 'lucide-react';
import { api } from '../api/client';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Tag, Role, User } from '../types';
import { hasPermission } from '../utils/permissions';
import type { TourCommand } from '../components/onboarding/guideConfig';

const PRESET_COLORS = [
  '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#9A8FD1',
  '#F472B6', '#38BDF8', '#64748B', '#FB923C', '#059669',
];

interface Props {
  userRole: Role;
  currentUser?: User | null;
  tourCommand?: TourCommand | null;
  onTourCommandHandled?: () => void;
  tourActive?: boolean;
}

export function TagsPage({
  userRole,
  currentUser,
  tourCommand,
  onTourCommandHandled,
  tourActive = false,
}: Props) {
  const canWrite = currentUser ? hasPermission(currentUser, 'tag:write') : userRole === 'admin';
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Tag | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Tag | null>(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(PRESET_COLORS[0]);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      setTags(await api.getTags());
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '标签加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setColor(PRESET_COLORS[0]);
    setModalOpen(true);
  };

  useEffect(() => {
    if (!tourCommand) return;
    if (tourCommand.action === 'tags:open-create') {
      if (canWrite && !modalOpen) {
        openCreate();
      }
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'tags:close-create') {
      setModalOpen(false);
      onTourCommandHandled?.();
      return;
    }
    if (tourCommand.action === 'tags:close-create-if-clean') {
      if (modalOpen && !editing && !name.trim() && !saving) {
        setModalOpen(false);
      }
      onTourCommandHandled?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourCommand, canWrite, modalOpen, editing, name, saving, onTourCommandHandled]);

  const openEdit = (tag: Tag) => {
    setEditing(tag);
    setName(tag.name);
    setColor(tag.color);
    setModalOpen(true);
  };

  const submit = async () => {
    if (!name.trim()) {
      setError('标签名称不能为空');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await api.updateTag(editing.id, { name: name.trim(), color });
      } else {
        await api.createTag({ name: name.trim(), color });
      }
      setModalOpen(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const remove = (tag: Tag) => setDeleteTarget(tag);

  const doRemove = async () => {
    const tag = deleteTarget;
    if (!tag) return;
    setDeleteTarget(null);
    try {
      await api.deleteTag(tag.id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败');
    }
  };

  return (
    <div className="p-5">
      <ConfirmDialog
        isOpen={!!deleteTarget}
        title="删除标签"
        message={`删除标签「${deleteTarget?.name || ''}」？已使用该标签的设备会同步移除该标记。`}
        onConfirm={doRemove}
        onClose={() => setDeleteTarget(null)}
      />
      <div className="flex items-center justify-between mb-4" data-tour="tags-header">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
            <TagIcon className="w-4 h-4 text-sky-400" />
            标签管理
          </h2>
          <span className="text-xs text-slate-400">共 {tags.length} 个标签</span>
        </div>
        {canWrite && (
          <Button
            size="sm"
            color="primary"
            data-tour="tags-create"
            startContent={<Plus className="w-4 h-4" />}
            onPress={openCreate}
          >
            新建标签
          </Button>
        )}
      </div>

      {error && (
        <div className="mb-3 px-3 py-2 rounded bg-red-500/10 border border-red-500/40 text-xs text-red-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner color="primary" />
        </div>
      ) : tags.length === 0 ? (
        <div className="text-center py-16 text-sm text-slate-500">
          暂无标签
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {tags.map((tag) => (
            <Card
              key={tag.id}
              className="bg-slate-900/80 border border-slate-800 hover:border-slate-700"
              shadow="none"
            >
              <CardBody className="p-3 flex flex-row items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ background: tag.color }}
                  />
                  <span className="text-sm font-medium text-slate-100 truncate">{tag.name}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs text-slate-400">{tag.device_count || 0} 台</span>
                  {canWrite && (
                    <>
                      <Button size="sm" variant="light" className="text-xs text-sky-400 h-6 px-2" onPress={() => openEdit(tag)}>
                        编辑
                      </Button>
                      <Button
                        size="sm"
                        variant="light"
                        isIconOnly
                        className="text-red-400 h-6 w-6 min-w-6"
                        onPress={() => remove(tag)}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      <Modal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        size="md"
        isDismissable={!tourActive}
        isKeyboardDismissDisabled={tourActive}
        classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
      >
        <ModalContent>
          <ModalHeader className="text-sm">{editing ? '编辑标签' : '新建标签'}</ModalHeader>
          <ModalBody data-tour="tag-modal-form" className="gap-4">
            <Input
              label="标签名称"
              size="sm"
              value={name}
              onValueChange={setName}
              classNames={{ inputWrapper: 'bg-slate-950 border-slate-700' }}
            />
            <div>
              <span className="text-xs text-slate-400 mb-2 block">颜色</span>
              <div className="flex flex-wrap gap-2">
                {PRESET_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`w-7 h-7 rounded-full border-2 transition-transform ${
                      color === c ? 'border-white scale-110' : 'border-transparent'
                    }`}
                    style={{ background: c }}
                  />
                ))}
              </div>
              <div className="mt-3 flex items-center gap-2">
                <span className="text-xs text-slate-500">自定义</span>
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="w-10 h-7 rounded bg-transparent border border-slate-700 cursor-pointer"
                />
                <span className="text-[11px] font-mono text-slate-500">{color}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500">预览</span>
              <span
                className="px-2 py-0.5 rounded text-[11px] font-medium"
                style={{ background: `${color}22`, color, border: `1px solid ${color}66` }}
              >
                {name || '标签'}
              </span>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" variant="light" onPress={() => setModalOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              color="primary"
              isLoading={saving}
              startContent={!saving && <Save className="w-3.5 h-3.5" />}
              onPress={submit}
            >
              保存
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
