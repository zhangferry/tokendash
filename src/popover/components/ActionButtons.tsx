import { useI18n } from '../../client/i18n/I18nProvider.js';
import { ChartIcon, GearIcon } from './icons.js';

interface ActionButtonsProps {
  onOpenDashboard: () => void;
  onOpenSettings: () => void;
}

export function ActionButtons({ onOpenDashboard, onOpenSettings }: ActionButtonsProps) {
  const { t } = useI18n();
  return (
    <div className="actions">
      <button type="button" onClick={onOpenDashboard} title={t('popover.actions.dashboardTitle')}>
        <ChartIcon />
        {t('popover.actions.dashboard')}
      </button>
      <button type="button" onClick={onOpenSettings} title={t('popover.actions.settingsTitle')}>
        <GearIcon />
        {t('popover.actions.settings')}
      </button>
    </div>
  );
}