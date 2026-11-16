import React, { useState, useEffect } from 'react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button, Input, Textarea } from '@heroui/react';
import { Rack } from '../types';
import { api } from '../api/client';

interface Props {
  isOpen: boolean;
  rack: Rack | null;
  onClose: () => void;
  onSaved: () => void;
  showToast?: (msg: string) => void;
}

/** 机柜基础信息编辑：名称、总 U 数、描述 */
export function RackEditModal({ isOpen, rack, onClose, onSaved, showToast }: Props) {
  const [name, setName] = useState('');
  const [totalU, setTotalU] = useState(42);
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen && rack) {
      setName(rack.name || '');
      setTotalU(rack.total_u || 42);
      setDescription(rack.description || '');
      setError('');
    }
  }, [isOpen, rack]);

  const handleSubmit = async () => {
    if (!rack) return;
    if (!name.trim()) {
      setError('请输入机柜名称');
      return;
    }
    if (totalU < 1 || totalU > 60) {
      setError('总 U 数需在 1 ~ 60 之间');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await api.updateRack(rack.id, { name: name.trim(), total_u: totalU, description: description.trim() });
      showToast?.(`已更新机柜 ${rack.code}`);
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || '保存失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" placement="center">
      <ModalContent className="bg-slate-900 border border-slate-700 text-slate-100">
        <ModalHeader className="text-sm font-semibold">
          编辑机柜 {rack ? `${rack.code} · ${rack.name}` : ''}
        </ModalHeader>
        <ModalBody className="gap-3">
          <Input
            label="机柜名称"
            size="sm"
            value={name}
            onValueChange={setName}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />
          <Input
            label="总 U 数"
            size="sm"
            type="number"
            value={String(totalU)}
            onValueChange={(v) => setTotalU(Number(v) || 0)}
            description="改小不能小于已占用到的最大 U 位"
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />
          <Textarea
            label="描述"
            size="sm"
            minRows={2}
            value={description}
            onValueChange={setDescription}
            classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
          />
          {error && <p className="text-xs text-rose-400">{error}</p>}
        </ModalBody>
        <ModalFooter className="gap-2">
          <Button size="sm" variant="light" onPress={onClose}>
            取消
          </Button>
          <Button size="sm" color="primary" isLoading={loading} onPress={handleSubmit}>
            保存
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
