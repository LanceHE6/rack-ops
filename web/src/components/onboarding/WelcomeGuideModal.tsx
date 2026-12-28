import { useEffect, useState } from 'react';
import {
  Modal,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Button,
  Checkbox,
  Chip,
} from '@heroui/react';
import { BookOpen, Compass, Sparkles } from 'lucide-react';
import { User } from '../../types';
import { roleChipColor, roleLabel } from '../../utils/permissions';
import { getWelcomeConfig } from './guideConfig';

interface Props {
  isOpen: boolean;
  currentUser: User;
  onStartTour: () => void;
  onOpenDrawer: () => void;
  onDismiss: (dontShowAgain: boolean) => void;
}

export function WelcomeGuideModal({
  isOpen,
  currentUser,
  onStartTour,
  onOpenDrawer,
  onDismiss,
}: Props) {
  const [dontShowAgain, setDontShowAgain] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setDontShowAgain(false);
    }
  }, [isOpen]);

  const welcome = getWelcomeConfig(currentUser);
  const displayName = currentUser.display_name || currentUser.username;

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => onDismiss(dontShowAgain)}
      size="2xl"
      scrollBehavior="inside"
      classNames={{
        base: 'bg-slate-900 border border-slate-700 text-slate-100',
        closeButton: 'rk-guide-icon-btn',
      }}
    >
      <ModalContent>
        <ModalHeader className="border-b border-slate-800 flex flex-col gap-1.5 pb-3">
          <div className="flex items-center gap-2 flex-wrap pr-6">
            <span className="w-7 h-7 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </span>
            <span className="text-base font-bold text-slate-100">
              欢迎使用 RackOps，{displayName}
            </span>
            <Chip size="sm" variant="flat" color={roleChipColor(currentUser.role)} className="text-[11px] h-5">
              {roleLabel(currentUser.role)}
            </Chip>
          </div>
          <p className="text-xs font-normal text-slate-400">{welcome.subtitle}</p>
        </ModalHeader>

        <ModalBody className="py-4 space-y-4">
          <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-500/25 text-xs text-slate-200 leading-relaxed">
            <div className="font-semibold text-sky-300 mb-1">{welcome.title}</div>
            <div>{welcome.description}</div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-300">
              为您准备的核心上手路径（共 {welcome.steps.length} 步）
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {welcome.steps.map((step, idx) => (
                <div
                  key={step.title}
                  className="p-3 rounded-lg bg-slate-800 border border-slate-700 flex items-start gap-2.5"
                >
                  <span className="w-5 h-5 rounded-full bg-sky-500/20 border border-sky-500/40 text-sky-400 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                    {idx + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100">{step.title}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                      {step.desc}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </ModalBody>

        <ModalFooter className="border-t border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <Checkbox
            size="sm"
            isSelected={dontShowAgain}
            onValueChange={setDontShowAgain}
            classNames={{ label: 'text-xs text-slate-400' }}
          >
            不再自动弹出（后续可随时点击顶栏「操作向导」打开）
          </Checkbox>

          <div className="flex items-center justify-end gap-2 flex-wrap shrink-0">
            <Button
              size="sm"
              variant="light"
              className="text-xs text-slate-400"
              onPress={() => onDismiss(dontShowAgain)}
            >
              稍后再看
            </Button>
            <Button
              size="sm"
              variant="flat"
              className="text-xs bg-slate-800 text-slate-200 border border-slate-700"
              startContent={<BookOpen className="w-3.5 h-3.5 text-sky-400" />}
              onPress={onOpenDrawer}
            >
              查看上手清单与操作指南
            </Button>
            <Button
              size="sm"
              color="primary"
              className="text-xs font-medium"
              startContent={<Compass className="w-3.5 h-3.5" />}
              onPress={onStartTour}
            >
              开始 30 秒界面导览
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
