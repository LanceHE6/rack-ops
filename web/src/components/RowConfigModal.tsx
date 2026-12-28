import React, { useEffect, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Input,
  Select,
  SelectItem,
} from '@heroui/react';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  nextSortOrder: number;
  onCreate?: (data: {
    name: string;
    prefix: string;
    rack_count: number;
    default_u_height: number;
    aisle_direction: string;
    front_dir?: string;
    view_side?: string;
    sort_order: number;
  }) => Promise<void> | void;
  tourActive?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function RowConfigModal({
  isOpen,
  onClose,
  onSuccess,
  nextSortOrder,
  onCreate,
  tourActive = false,
  onDirtyChange,
}: Props) {
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [rackCount, setRackCount] = useState(6);
  const [defaultU, setDefaultU] = useState(42);
  const [aisleDirection, setAisleDirection] = useState('cold');
  const [frontDir, setFrontDir] = useState('up');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const isDirty = Boolean(isOpen && (name.trim() || prefix.trim()));
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);
  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError('请输入行排名称（如：C排）');
      return;
    }
    // 机柜编号前缀可选：留空则机柜编号直接用 01、02…（不带前缀）

    setLoading(true);
    setError('');
    try {
      const payload = {
        name: name.trim(),
        prefix: prefix.trim(),
        sort_order: nextSortOrder,
        rack_count: rackCount,
        default_u_height: defaultU,
        aisle_direction: aisleDirection,
        front_dir: frontDir,
      };
      if (onCreate) {
        await onCreate(payload);
      } else {
        const { api } = await import('../api/client');
        await api.createRow(payload);
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || '创建失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="md"
      isDismissable={!tourActive}
      isKeyboardDismissDisabled={tourActive}
      classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
    >
      <ModalContent>
        <ModalHeader className="border-b border-slate-800">新增机房排（Row）</ModalHeader>
        <ModalBody data-tour="row-config-form" className="py-4 space-y-3">
          {error && (
            <div className="p-2 text-xs rounded bg-red-950/80 border border-red-700 text-red-200">
              {error}
            </div>
          )}
          <Input
            label="排名称"
            size="sm"
            value={name}
            onChange={(e) => setName(e.target.value)}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            isRequired
          />
          <Input
            label="机柜编号前缀（可选）"
            size="sm"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="机柜数量"
              type="number"
              size="sm"
              value={rackCount.toString()}
              onChange={(e) => setRackCount(parseInt(e.target.value) || 1)}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              label="默认机柜 U 数"
              type="number"
              size="sm"
              value={defaultU.toString()}
              onChange={(e) => setDefaultU(parseInt(e.target.value) || 42)}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
          </div>
          <Select
                  disableAnimation
            label="通道朝向"
            size="sm"
            selectedKeys={[aisleDirection]}
            onChange={(e) => setAisleDirection(e.target.value)}
            classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
          >
            <SelectItem key="cold">冷通道封闭面对 (Cold Aisle)</SelectItem>
            <SelectItem key="hot">热通道面对 (Hot Aisle)</SelectItem>
          </Select>
          <Select
                  disableAnimation
            label="机柜正面朝向（平面图）"
            size="sm"
            selectedKeys={[frontDir]}
            onChange={(e) => setFrontDir(e.target.value)}
            classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
            description="决定 3D 里机柜朝向；3D 默认从这一排的背面（进机房方向）观看"
          >
            <SelectItem key="up">上（正面朝上）</SelectItem>
            <SelectItem key="down">下（正面朝下）</SelectItem>
            <SelectItem key="left">左（正面朝左）</SelectItem>
            <SelectItem key="right">右（正面朝右）</SelectItem>
          </Select>
        </ModalBody>
        <ModalFooter className="border-t border-slate-800">
          <Button variant="flat" onPress={onClose} isDisabled={loading}>取消</Button>
          <Button color="primary" data-tour="row-config-submit" onPress={handleSubmit} isLoading={loading}>创建并生成机柜</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
