import React, { useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Input,
  Button,
} from '@heroui/react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { api, setToken } from '../api/client';
import { User } from '../types';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (user?: User) => void;
}

export function ChangePasswordModal({ isOpen, onClose, onSuccess }: Props) {
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showOld, setShowOld] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const reset = () => {
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowOld(false);
    setShowNew(false);
    setShowConfirm(false);
    setError('');
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!oldPassword || !newPassword || !confirmPassword) {
      setError('请完整填写旧密码和新密码');
      return;
    }
    if (newPassword.length < 6) {
      setError('新密码长度不能少于 6 位');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('两次输入的新密码不一致');
      return;
    }
    if (oldPassword === newPassword) {
      setError('新密码不能与旧密码相同');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await api.changePassword({
        old_password: oldPassword,
        new_password: newPassword,
      });
      if (res.token) {
        setToken(res.token);
      }
      reset();
      onSuccess?.(res.user);
      onClose();
    } catch (err: any) {
      setError(err.message || '修改密码失败');
    } finally {
      setSubmitting(false);
    }
  };

  const eyeBtn = (shown: boolean, toggle: () => void) => (
    <button
      type="button"
      className="text-slate-400 hover:text-slate-200 focus:outline-none transition-colors"
      aria-label={shown ? '隐藏密码' : '显示密码'}
      onClick={toggle}
    >
      {shown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
    </button>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      size="sm"
      classNames={{ base: 'bg-slate-900 border border-slate-700 text-slate-100' }}
    >
      <ModalContent>
        <form onSubmit={handleSubmit}>
          <ModalHeader className="border-b border-slate-800 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-sky-400" />
            <span>修改登录密码</span>
          </ModalHeader>
          <ModalBody className="py-4 space-y-3">
            {error && (
              <div className="p-2.5 text-xs rounded-lg bg-red-950/80 border border-red-800 text-red-200">
                {error}
              </div>
            )}
            <Input
              label="当前密码"
              type={showOld ? 'text' : 'password'}
              size="sm"
              value={oldPassword}
              onValueChange={setOldPassword}
              endContent={eyeBtn(showOld, () => setShowOld((v) => !v))}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              label="新密码（至少 6 位）"
              type={showNew ? 'text' : 'password'}
              size="sm"
              value={newPassword}
              onValueChange={setNewPassword}
              endContent={eyeBtn(showNew, () => setShowNew((v) => !v))}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <Input
              label="确认新密码"
              type={showConfirm ? 'text' : 'password'}
              size="sm"
              value={confirmPassword}
              onValueChange={setConfirmPassword}
              endContent={eyeBtn(showConfirm, () => setShowConfirm((v) => !v))}
              classNames={{ inputWrapper: 'bg-slate-800 border-slate-700' }}
            />
            <p className="text-xs text-slate-400">
              修改成功后当前会话自动续期，其他设备的旧登录会话将立即失效。
            </p>
          </ModalBody>
          <ModalFooter className="border-t border-slate-800">
            <Button variant="flat" onPress={handleClose}>
              取消
            </Button>
            <Button type="submit" color="primary" isLoading={submitting}>
              确认修改
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
}
