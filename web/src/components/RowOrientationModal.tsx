import { useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Select,
  SelectItem,
} from '@heroui/react';
import { api } from '../api/client';
import { RoomRow } from '../types';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  rows: RoomRow[];
  onSaved: () => void;
  showToast?: (msg: string) => void;
}

const FRONT_OPTIONS: { key: string; label: string }[] = [
  { key: 'up', label: '上（平面图上方）' },
  { key: 'down', label: '下（平面图下方）' },
  { key: 'left', label: '左' },
  { key: 'right', label: '右' },
];

const VIEW_OPTIONS: { key: string; label: string }[] = [
  { key: 'back', label: '从背面看（进机房方向）' },
  { key: 'front', label: '从正面看（设备操作面）' },
];

/**
 * 机房朝向设置：每个机排单独指定「机柜正面朝向」与「3D 默认观察侧」。
 * 不同机房进机房的方向不一样，这里让用户自己定，而不是写死。
 */
export function RowOrientationModal({ isOpen, onClose, rows, onSaved, showToast }: Props) {
  const [frontMap, setFrontMap] = useState<Record<number, string>>({});
  const [viewMap, setViewMap] = useState<Record<number, string>>({});
  const [saving, setSaving] = useState(false);

  const frontOf = (r: RoomRow) => frontMap[r.id] ?? (r.front_dir || 'up');
  const viewOf = (r: RoomRow) => viewMap[r.id] ?? (r.view_side || 'back');

  const handleSave = async () => {
    setSaving(true);
    try {
      for (const r of rows) {
        const front = frontOf(r);
        const view = viewOf(r);
        if (front === (r.front_dir || 'up') && view === (r.view_side || 'back')) continue;
        await api.updateRow(r.id, {
          name: r.name,
          sort_order: r.sort_order,
          aisle_direction: r.aisle_direction,
          front_dir: front,
          view_side: view,
          prefix: r.prefix,
        });
      }
      showToast?.('朝向设置已保存');
      onSaved();
      onClose();
    } catch (err: any) {
      showToast?.(`保存失败: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1">
          机房朝向设置
          <span className="text-xs font-normal text-slate-400">
            每个机排单独设置：机柜正面朝哪个方向、3D 默认从哪一侧观看
          </span>
        </ModalHeader>
        <ModalBody>
          {rows.length === 0 && <div className="text-sm text-slate-400">暂无机排</div>}
          {rows.map((r) => (
            <div key={r.id} className="flex flex-col gap-2 p-3 rounded-lg border border-slate-700/60 bg-slate-900/40">
              <div className="text-sm font-medium">{r.name}</div>
              <div className="grid grid-cols-2 gap-2">
                <Select
                  label="机柜正面朝向"
                  size="sm"
                  selectedKeys={[frontOf(r)]}
                  onChange={(e) => setFrontMap((m) => ({ ...m, [r.id]: e.target.value }))}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  {FRONT_OPTIONS.map((o) => (
                    <SelectItem key={o.key}>{o.label}</SelectItem>
                  ))}
                </Select>
                <Select
                  label="3D 默认视角"
                  size="sm"
                  selectedKeys={[viewOf(r)]}
                  onChange={(e) => setViewMap((m) => ({ ...m, [r.id]: e.target.value }))}
                  classNames={{ trigger: 'bg-slate-800 border-slate-700' }}
                >
                  {VIEW_OPTIONS.map((o) => (
                    <SelectItem key={o.key}>{o.label}</SelectItem>
                  ))}
                </Select>
              </div>
            </div>
          ))}
        </ModalBody>
        <ModalFooter className="border-t border-slate-800">
          <Button variant="flat" onPress={onClose} isDisabled={saving}>
            取消
          </Button>
          <Button color="primary" onPress={handleSave} isLoading={saving}>
            保存
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
