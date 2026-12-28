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
import { BookOpen, Compass } from 'lucide-react';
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
        <ModalHeader className="border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2 flex-wrap pr-6">
            <span className="text-base font-bold text-slate-100">
              欢迎使用 RackOps，{displayName}
            </span>
            <Chip size="sm" variant="flat" color={roleChipColor(currentUser.role)} className="text-[11px] h-5">
              {roleLabel(currentUser.role)}
            </Chip>
          </div>
        </ModalHeader>

        <ModalBody className="py-4 space-y-4">
          {welcome.description && (
            <p className="text-xs text-slate-400 leading-relaxed">{welcome.description}</p>
          )}

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-300">上手步骤</div>
            <div className="divide-y divide-slate-800">
              {welcome.steps.map((step, idx) => (
                <div key={step.title} className="py-2.5 flex items-baseline gap-3">
                  <span className="text-xs font-mono text-slate-500 w-4 shrink-0">
                    {idx + 1}.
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
            下次不再弹出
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
              查看上手清单
            </Button>
            <Button
              size="sm"
              color="primary"
              className="text-xs font-medium"
              startContent={<Compass className="w-3.5 h-3.5" />}
              onPress={onStartTour}
            >
              开始引导
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
