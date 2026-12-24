import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  CalendarClock,
  Download,
  Globe,
  Pencil,
  Plus,
  Search,
  Settings as SettingsIcon,
  Shield,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  OverviewSnapshot,
  StrategyTipAction,
} from '@/core/analytics/rollups';
import type {
  CategoryPolarity,
  ConfigBundle,
  InterruptionStyle,
  ScheduleRule,
  UserSettings,
  WebsiteRule,
} from '@/core/types';
import { ChromeStorageRepository } from '@/core/storage/repository';
import { formatHumanDuration } from '@/core/utils/time';
import { parseConfigBundle, WebsiteRuleInputSchema } from '@/core/validation';
import { sendToBackground } from '@/messaging/protocol';
import { OffsetLogo } from '@/ui/OffsetLogo';
import { OverviewTab } from './OverviewTab';

type NavSection = 'overview' | 'rules' | 'schedules' | 'settings';

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const STYLE_LABELS: Record<InterruptionStyle, string> = {
  ladder: 'Escalating Ladder',
  floating: 'Floating Widget',
  modal: 'Centered Modal',
  veil: 'Full-Page Veil',
  notification: 'Browser Notification',
};

const MODE_ACCENT: Record<string, string> = {
  normal: '#6BA882',
  focus: '#E26D43',
  free_time: '#D6A14A',
};

const CATEGORY_ACCENT: Record<string, string> = {
  productive: '#6BA882',
  educational: '#6D9EB8',
  work: '#7BAE86',
  communication: '#D6A14A',
  entertainment: '#D96852',
  social: '#C95248',
  neutral: '#8A837A',
};

function resolveModeColor(modeId?: string, fallback?: string): string {
  if (modeId && MODE_ACCENT[modeId]) return MODE_ACCENT[modeId];
  if (
    fallback &&
    !['#1ed760', '#6366f1', '#10b981'].includes(fallback.toLowerCase())
  ) {
    return fallback;
  }
  return '#6BA882';
}

function resolveCategoryColor(categoryId: string, fallback?: string): string {
  if (CATEGORY_ACCENT[categoryId]) return CATEGORY_ACCENT[categoryId];
  if (
    fallback &&
    !['#1ed760', '#6366f1', '#ef4444', '#f59e0b'].includes(
      fallback.toLowerCase()
    )
  ) {
    return fallback;
  }
  return '#8A837A';
}

interface RuleFormState {
  id?: string;
  domain: string;
  urlPattern: string;
  categoryId: string;
  intervalValue: number;
  intervalUnit: 'min' | 'sec';
  snoozeValue: number;
  snoozeUnit: 'min' | 'sec';
  maxSnoozes: number;
  interruptionStyle: InterruptionStyle;
  enabled: boolean;
  trackWhenAudible: boolean;
  balancedBouncer: boolean;
  blockInFocus: boolean;
}

function emptyRuleForm(defaultIntervalSec: number): RuleFormState {
  return {
    domain: '',
    urlPattern: '',
    categoryId: 'entertainment',
    intervalValue: Math.max(1, Math.round(defaultIntervalSec / 60)),
    intervalUnit: 'min',
    snoozeValue: 5,
    snoozeUnit: 'min',
    maxSnoozes: 3,
    interruptionStyle: 'ladder',
    enabled: true,
    trackWhenAudible: false,
    balancedBouncer: false,
    blockInFocus: false,
  };
}

function ruleToForm(rule: WebsiteRule): RuleFormState {
  const intervalIsCleanMin = rule.intervalSec >= 60 && rule.intervalSec % 60 === 0;
  const snoozeIsCleanMin =
    rule.snoozeDurationSec >= 60 && rule.snoozeDurationSec % 60 === 0;
  return {
    id: rule.id,
    domain: rule.domain,
    urlPattern: rule.urlPattern ?? '',
    categoryId: rule.categoryId,
    intervalValue: intervalIsCleanMin
      ? rule.intervalSec / 60
      : rule.intervalSec,
    intervalUnit: intervalIsCleanMin ? 'min' : 'sec',
    snoozeValue: snoozeIsCleanMin
      ? rule.snoozeDurationSec / 60
      : rule.snoozeDurationSec,
    snoozeUnit: snoozeIsCleanMin ? 'min' : 'sec',
    maxSnoozes: rule.maxSnoozes,
    interruptionStyle: rule.interruptionStyle,
    enabled: rule.enabled,
    trackWhenAudible: rule.trackWhenAudible,
    balancedBouncer: Boolean(rule.balancedBouncer),
    blockInFocus: Boolean(rule.blockInFocus),
  };
}

function HardwareSwitch({
  checked,
  onChange,
  ariaLabel,
  activeColor = '#6BA882',
}: {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
  activeColor?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={onChange}
      className="w-9 h-5 shrink-0 rounded-[6px] p-0.5 border border-[rgba(244,238,228,0.1)] transition cursor-pointer flex items-center"
      style={{
        backgroundColor: checked ? activeColor : '#25221F',
      }}
    >
      <span
        className={`block w-3.5 h-3.5 rounded-full bg-[#F3EFE8] transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </button>
  );
}

export function DashboardApp() {
  const repo = useMemo(() => new ChromeStorageRepository(), []);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [nav, setNav] = useState<NavSection>('overview');
  const [config, setConfig] = useState<ConfigBundle | null>(null);
  const [overview, setOverview] = useState<OverviewSnapshot | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState<RuleFormState>(() => emptyRuleForm(900));
  const [formError, setFormError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<UserSettings | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    fileName: string;
    bundle: ConfigBundle;
  } | null>(null);
  const [scheduleDraft, setScheduleDraft] = useState<{
    name: string;
    modeId: string;
    daysOfWeek: number[];
    startTime: string;
    endTime: string;
  }>({
    name: 'Deep Work Block',
    modeId: 'focus',
    daysOfWeek: [1, 2, 3, 4, 5],
    startTime: '09:00',
    endTime: '13:00',
  });

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  };

  const loadConfig = useCallback(async () => {
    const cfg = await repo.getConfig();
    setConfig(cfg);
    setSettingsDraft(cfg.settings);
  }, [repo]);

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const snap = await sendToBackground({
        type: 'GET_OVERVIEW_STATS',
        days: 7,
      });
      if (snap && Array.isArray(snap.dailySeries)) {
        setOverview(snap);
        return;
      }
    } catch {
      // Fallback to direct repository read if service worker is waking up.
    } finally {
      setOverviewLoading(false);
    }

    try {
      const fallback = await repo.getOverviewSnapshot(7);
      setOverview(fallback);
    } catch {
      // Ignore transient storage errors.
    }
  }, [repo]);

  useEffect(() => {
    void loadConfig();
    void loadOverview();
    const listener = () => void loadConfig();
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [loadConfig, loadOverview]);

  useEffect(() => {
    if (nav === 'overview') {
      void loadOverview();
    }
  }, [nav, loadOverview]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const activeMode = useMemo(
    () =>
      config?.modes.find((m) => m.id === config.settings.activeModeId) ??
      config?.modes[0] ??
      null,
    [config]
  );

  const categoryMap = useMemo(
    () => new Map(config?.categories.map((c) => [c.id, c]) ?? []),
    [config]
  );

  const filteredRules = useMemo(() => {
    if (!config) return [];
    const q = searchQuery.trim().toLowerCase();
    return config.rules.filter((rule) => {
      if (categoryFilter !== 'all' && rule.categoryId !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        rule.domain.toLowerCase().includes(q) ||
        (rule.urlPattern?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [config, searchQuery, categoryFilter]);

  const handleOpenAdd = () => {
    setForm(emptyRuleForm(config?.settings.globalDefaultIntervalSec ?? 900));
    setFormError(null);
    setDrawerOpen(true);
  };

  const handleOpenEdit = (rule: WebsiteRule) => {
    setForm(ruleToForm(rule));
    setFormError(null);
    setDrawerOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setFormError(null);

    const intervalSec =
      form.intervalUnit === 'min'
        ? Math.round(form.intervalValue * 60)
        : Math.round(form.intervalValue);
    const snoozeDurationSec =
      form.snoozeUnit === 'min'
        ? Math.round(form.snoozeValue * 60)
        : Math.round(form.snoozeValue);

    const parsed = WebsiteRuleInputSchema.safeParse({
      id: form.id,
      domain: form.domain,
      urlPattern: form.urlPattern || undefined,
      categoryId: form.categoryId,
      intervalSec,
      snoozeDurationSec,
      maxSnoozes: form.maxSnoozes,
      interruptionStyle: form.interruptionStyle,
      enabled: form.enabled,
      trackWhenAudible: form.trackWhenAudible,
      balancedBouncer: form.balancedBouncer,
      blockInFocus: form.blockInFocus,
    });

    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Invalid rule values.');
      return;
    }

    const v = parsed.data;
    const now = Date.now();
    let updatedRules: WebsiteRule[];

    if (form.id) {
      updatedRules = config.rules.map((r) =>
        r.id === form.id
          ? {
              ...r,
              domain: v.domain,
              urlPattern: v.urlPattern,
              categoryId: v.categoryId,
              intervalSec: v.intervalSec,
              snoozeDurationSec: v.snoozeDurationSec,
              maxSnoozes: v.maxSnoozes,
              interruptionStyle: v.interruptionStyle,
              enabled: v.enabled,
              trackWhenAudible: v.trackWhenAudible,
              balancedBouncer: Boolean(v.balancedBouncer),
              blockInFocus: Boolean(v.blockInFocus),
              updatedAt: now,
            }
          : r
      );
    } else {
      const created: WebsiteRule = {
        id: `rule-${crypto.randomUUID().slice(0, 8)}`,
        domain: v.domain,
        urlPattern: v.urlPattern,
        categoryId: v.categoryId,
        intervalSec: v.intervalSec,
        snoozeDurationSec: v.snoozeDurationSec,
        maxSnoozes: v.maxSnoozes,
        interruptionStyle: v.interruptionStyle,
        enabled: v.enabled,
        trackWhenAudible: v.trackWhenAudible,
        balancedBouncer: Boolean(v.balancedBouncer),
        blockInFocus: Boolean(v.blockInFocus),
        createdAt: now,
        updatedAt: now,
      };
      updatedRules = [created, ...config.rules];
    }

    await repo.saveRules(updatedRules);
    await sendToBackground({ type: 'RULES_UPDATED' });
    setDrawerOpen(false);
    await loadConfig();
    notify(
      form.id ? `Updated rule for ${v.domain}` : `Added rule for ${v.domain}`
    );
  };

  const handleToggleRule = async (rule: WebsiteRule) => {
    if (!config) return;
    const updated = config.rules.map((r) =>
      r.id === rule.id
        ? { ...r, enabled: !r.enabled, updatedAt: Date.now() }
        : r
    );
    await repo.saveRules(updated);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
  };

  const handleDeleteRule = async (rule: WebsiteRule) => {
    if (!config) return;
    const updated = config.rules.filter((r) => r.id !== rule.id);
    await repo.saveRules(updated);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
    notify(`Removed ${rule.domain}`);
  };

  const handleModeSwitch = async (modeId: string) => {
    await sendToBackground({ type: 'SET_ACTIVE_MODE', modeId });
    await loadConfig();
    const m = config?.modes.find((x) => x.id === modeId);
    if (m) notify(`Switched to ${m.name}`);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsDraft) return;
    await repo.saveSettings(settingsDraft);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
    notify('Settings saved');
  };

  const handleSaveFocusAnchor = async (anchor: string) => {
    if (!config) return;
    const trimmed = anchor.trim();
    const updated: UserSettings = { ...config.settings };
    if (trimmed) {
      updated.focusAnchor = trimmed;
    } else {
      delete updated.focusAnchor;
    }
    await repo.saveSettings(updated);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
    notify(trimmed ? 'Focus anchor updated' : 'Focus anchor cleared');
  };

  const handleExportConfig = () => {
    if (!config) return;
    const blob = new Blob([JSON.stringify(config, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `offset-config-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Exported configuration JSON');
  };

  const handleImportFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    setImportError(null);
    setPendingImport(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 2 * 1024 * 1024) {
      setImportError('Config file is too large (max 2 MB).');
      return;
    }

    try {
      const text = await file.text();
      const parsed = parseConfigBundle(text);
      if (!parsed.ok) {
        setImportError(parsed.error);
        return;
      }
      setPendingImport({ fileName: file.name, bundle: parsed.data });
    } catch {
      setImportError('Could not read the selected file.');
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingImport) return;
    await repo.replaceConfig(pendingImport.bundle);
    await sendToBackground({ type: 'RULES_UPDATED' });
    setPendingImport(null);
    setImportError(null);
    await Promise.all([loadConfig(), loadOverview()]);
    notify(
      `Imported ${pendingImport.bundle.rules.length} rules from ${pendingImport.fileName}`
    );
  };

  const handleClearHistory = async () => {
    await repo.clearHistory();
    await loadOverview();
    notify('Cleared local browsing history');
  };

  const handleAddSchedule = async (preset?: {
    name: string;
    modeId: string;
    daysOfWeek: number[];
    startTime: string;
    endTime: string;
  }) => {
    if (!config) return;
    const src = preset ?? scheduleDraft;
    if (!src.name.trim() || src.daysOfWeek.length === 0) {
      notify('Enter a schedule name and pick at least one day');
      return;
    }
    const created: ScheduleRule = {
      id: `sched-${crypto.randomUUID().slice(0, 8)}`,
      name: src.name.trim(),
      modeId: src.modeId,
      daysOfWeek: [...src.daysOfWeek].sort(),
      startTime: src.startTime,
      endTime: src.endTime,
      enabled: true,
      priority: config.schedules.length + 1,
    };
    await repo.saveSchedules([...config.schedules, created]);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
    notify(`Added schedule "${created.name}"`);
  };

  const handleToggleSchedule = async (sched: ScheduleRule) => {
    if (!config) return;
    const updated = config.schedules.map((s) =>
      s.id === sched.id ? { ...s, enabled: !s.enabled } : s
    );
    await repo.saveSchedules(updated);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
  };

  const handleDeleteSchedule = async (sched: ScheduleRule) => {
    if (!config) return;
    const updated = config.schedules.filter((s) => s.id !== sched.id);
    await repo.saveSchedules(updated);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await loadConfig();
    notify(`Removed schedule "${sched.name}"`);
  };

  const handleSetCategoryPolarity = async (
    categoryId: string,
    polarity: CategoryPolarity
  ) => {
    if (!config) return;
    const updated = config.categories.map((c) =>
      c.id === categoryId ? { ...c, polarity } : c
    );
    await repo.saveCategories(updated);
    await sendToBackground({ type: 'RULES_UPDATED' });
    await Promise.all([loadConfig(), loadOverview()]);
    notify(`Updated category polarity to ${polarity}`);
  };

  const handleApplyTip = async (action: StrategyTipAction) => {
    if (!config) return;
    if (action.type === 'tighten_rule') {
      const updated = config.rules.map((r) =>
        r.domain === action.domain && !r.urlPattern
          ? {
              ...r,
              intervalSec: Math.min(r.intervalSec, action.newIntervalSec),
              updatedAt: Date.now(),
            }
          : r
      );
      await repo.saveRules(updated);
      await sendToBackground({ type: 'RULES_UPDATED' });
      await loadConfig();
      notify(
        `Tightened ${action.domain} to ${Math.round(action.newIntervalSec / 60)}m`
      );
      return;
    }
    if (action.type === 'create_night_schedule') {
      const startTime = `${String(action.startHour).padStart(2, '0')}:00`;
      const endHour = (action.startHour + 2) % 24;
      const endTime = `${String(endHour).padStart(2, '0')}:00`;
      await handleAddSchedule({
        name: `Auto-Focus (${startTime}–${endTime})`,
        modeId: 'focus',
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
        startTime,
        endTime,
      });
      return;
    }
    if (action.type === 'switch_mode') {
      await handleModeSwitch(action.modeId);
    }
  };

  const modeColor = resolveModeColor(activeMode?.id, activeMode?.color);
  const inputClass =
    'w-full rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] focus:border-[rgba(244,238,228,0.24)] px-3 py-2 text-sm text-[#F3EFE8] placeholder-[#716B62] focus:outline-none transition';

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: typeof BarChart3;
  }> = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'rules', label: 'Websites', icon: Globe },
    { id: 'schedules', label: 'Schedules', icon: CalendarClock },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ];

  return (
    <div className="min-h-screen bg-[#141311] text-[#F3EFE8] flex">
      {/* Sidebar */}
      <aside className="w-[236px] shrink-0 bg-[#0E0D0C] border-r border-[rgba(244,238,228,0.08)] flex flex-col justify-between p-4 sticky top-0 h-screen">
        <div>
          <div className="flex items-center gap-3 px-2 py-2 mb-7">
            <OffsetLogo size={28} accentColor={modeColor} />
            <div className="min-w-0">
              <div className="font-medium tracking-tight text-[15px] leading-tight text-[#F3EFE8]">
                Offset
              </div>
              <div className="text-[11px] text-[#716B62] truncate">
                Intentional browsing
              </div>
            </div>
          </div>

          <nav className="space-y-1" aria-label="Dashboard navigation">
            {navItems.map(({ id, label, icon: Icon }) => {
              const active = nav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setNav(id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-[8px] text-[13px] font-medium transition cursor-pointer ${
                    active
                      ? 'bg-[#1C1A18] text-[#F3EFE8] border border-[rgba(244,238,228,0.08)] bezel-card'
                      : 'text-[#A9A297] border border-transparent hover:text-[#F3EFE8] hover:bg-[#1C1A18]/60'
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 ${
                      active ? 'text-[#F3EFE8]' : 'text-[#716B62]'
                    }`}
                  />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          {/* Protection State Selector */}
          <div className="mt-8 pt-6 border-t border-[rgba(244,238,228,0.06)] px-1">
            <div className="px-2 text-[10px] font-medium uppercase tracking-[0.08em] text-[#716B62] mb-2.5">
              State
            </div>
            <div className="space-y-1">
              {config?.modes.map((mode) => {
                const selected = mode.id === activeMode?.id;
                const resolvedColor = resolveModeColor(mode.id, mode.color);
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => void handleModeSwitch(mode.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-[8px] text-xs font-medium transition cursor-pointer ${
                      selected
                        ? 'bg-[#25221F] text-[#F3EFE8] border border-[rgba(244,238,228,0.08)]'
                        : 'text-[#A9A297] border border-transparent hover:bg-[#1C1A18] hover:text-[#F3EFE8]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ backgroundColor: resolvedColor }}
                      />
                      {mode.name}
                    </span>
                    <span className="font-clock text-[10px] text-[#716B62]">
                      {mode.id === 'free_time'
                        ? 'Off'
                        : `${mode.globalIntervalMultiplier}×`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Status Card */}
        <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-[#6BA882] shrink-0" />
            <div className="text-[11px] font-medium text-[#A9A297] truncate">
              Local only · Tracking active
            </div>
          </div>
        </div>
      </aside>

      {/* Main Canvas */}
      <main className="flex-1 min-w-0 bg-[#141311] overflow-x-hidden">
        <div className="max-w-5xl mx-auto px-8 py-9">
          {toast && (
            <div
              role="status"
              className="fixed bottom-6 right-6 z-50 rounded-[8px] bg-[#F3EFE8] text-[#141311] font-medium text-xs px-4 py-2.5 border border-[rgba(244,238,228,0.25)] shadow-xl"
            >
              {toast}
            </div>
          )}

          {nav === 'overview' ? (
            <OverviewTab
              snapshot={overview}
              categories={config?.categories ?? []}
              activeMode={activeMode}
              focusAnchor={config?.settings.focusAnchor}
              loading={overviewLoading}
              onRefresh={() => void loadOverview()}
              onOpenRules={() => setNav('rules')}
              onApplyTip={(action) => void handleApplyTip(action)}
              onSaveFocusAnchor={(anchor) => void handleSaveFocusAnchor(anchor)}
            />
          ) : nav === 'schedules' ? (
            <>
              <header className="mb-8">
                <div className="flex items-center gap-2 text-[11px] font-medium text-[#A9A297] mb-2">
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: modeColor }}
                  />
                  <span>{activeMode?.name ?? 'Balanced'}</span>
                  <span className="text-[#716B62]">·</span>
                  <span className="font-clock text-[#716B62]">
                    {config?.schedules.filter((s) => s.enabled).length ?? 0}{' '}
                    active
                  </span>
                </div>
                <h1 className="font-editorial text-[34px] font-normal leading-tight text-[#F3EFE8]">
                  Schedules
                </h1>
                <p className="text-[13px] text-[#A9A297] mt-1">
                  Automatically switch states at your peak drift hours or study
                  blocks.
                </p>
              </header>

              <div className="space-y-6 max-w-3xl">
                {/* Quick Presets */}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void handleAddSchedule({
                        name: 'Morning Deep Work',
                        modeId: 'focus',
                        daysOfWeek: [1, 2, 3, 4, 5],
                        startTime: '09:00',
                        endTime: '13:00',
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-[8px] bg-[#1C1A18] hover:bg-[#25221F] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] bezel-card px-3.5 py-2 text-xs font-medium text-[#F3EFE8] transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#6BA882]" />
                    <span>Morning Deep Work</span>
                    <span className="font-clock text-[10px] text-[#716B62]">
                      09:00–13:00
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleAddSchedule({
                        name: 'Late-Night Guard',
                        modeId: 'focus',
                        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
                        startTime: '22:00',
                        endTime: '02:00',
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-[8px] bg-[#1C1A18] hover:bg-[#25221F] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] bezel-card px-3.5 py-2 text-xs font-medium text-[#F3EFE8] transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#E26D43]" />
                    <span>Late-Night Guard</span>
                    <span className="font-clock text-[10px] text-[#716B62]">
                      22:00–02:00
                    </span>
                  </button>
                </div>

                {/* Inline Creator */}
                <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6 space-y-5">
                  <h2 className="text-[15px] font-medium text-[#F3EFE8]">
                    Create Schedule
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block">
                      <span className="text-xs text-[#A9A297] block mb-1.5">
                        Name
                      </span>
                      <input
                        type="text"
                        value={scheduleDraft.name}
                        onChange={(e) =>
                          setScheduleDraft({
                            ...scheduleDraft,
                            name: e.target.value,
                          })
                        }
                        className={inputClass}
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#A9A297] block mb-1.5">
                        Target State
                      </span>
                      <select
                        value={scheduleDraft.modeId}
                        onChange={(e) =>
                          setScheduleDraft({
                            ...scheduleDraft,
                            modeId: e.target.value,
                          })
                        }
                        className={inputClass}
                      >
                        {config?.modes.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.globalIntervalMultiplier}×)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#A9A297] block mb-1.5">
                        Start Time
                      </span>
                      <input
                        type="time"
                        value={scheduleDraft.startTime}
                        onChange={(e) =>
                          setScheduleDraft({
                            ...scheduleDraft,
                            startTime: e.target.value,
                          })
                        }
                        className={`${inputClass} font-clock`}
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-[#A9A297] block mb-1.5">
                        End Time
                      </span>
                      <input
                        type="time"
                        value={scheduleDraft.endTime}
                        onChange={(e) =>
                          setScheduleDraft({
                            ...scheduleDraft,
                            endTime: e.target.value,
                          })
                        }
                        className={`${inputClass} font-clock`}
                      />
                    </label>
                  </div>

                  <div>
                    <span className="text-xs text-[#A9A297] block mb-2">
                      Days
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {DAY_LABELS.map((label, dayIdx) => {
                        const active = scheduleDraft.daysOfWeek.includes(dayIdx);
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() =>
                              setScheduleDraft((prev) => ({
                                ...prev,
                                daysOfWeek: active
                                  ? prev.daysOfWeek.filter((d) => d !== dayIdx)
                                  : [...prev.daysOfWeek, dayIdx],
                              }))
                            }
                            className={`px-3 py-1.5 rounded-[8px] text-xs font-medium transition cursor-pointer ${
                              active
                                ? 'bg-[#F3EFE8] text-[#141311]'
                                : 'bg-[#0E0D0C] text-[#A9A297] border border-[rgba(244,238,228,0.08)] hover:text-[#F3EFE8] hover:border-[rgba(244,238,228,0.16)]'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => void handleAddSchedule()}
                      className="rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] font-medium text-xs px-4 py-2.5 transition cursor-pointer"
                    >
                      Add Schedule
                    </button>
                  </div>
                </div>

                {/* Existing Schedules */}
                <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card overflow-hidden">
                  {!config?.schedules || config.schedules.length === 0 ? (
                    <div className="px-6 py-12 text-center">
                      <p className="text-sm font-medium text-[#F3EFE8] mb-1">
                        No schedules yet
                      </p>
                      <p className="text-xs text-[#716B62]">
                        Add a preset above or create a custom focus window.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-[rgba(244,238,228,0.06)]">
                      {config.schedules.map((sched) => {
                        const mode = config.modes.find(
                          (m) => m.id === sched.modeId
                        );
                        const schedColor = resolveModeColor(
                          sched.modeId,
                          mode?.color
                        );
                        return (
                          <li
                            key={sched.id}
                            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-[#25221F]/50 transition"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`font-medium text-sm ${
                                    sched.enabled
                                      ? 'text-[#F3EFE8]'
                                      : 'text-[#716B62]'
                                  }`}
                                >
                                  {sched.name}
                                </span>
                                <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#25221F] border border-[rgba(244,238,228,0.06)] px-2 py-0.5 text-[10px] font-medium text-[#A9A297]">
                                  <span
                                    className="w-1.5 h-1.5 rounded-full"
                                    style={{ backgroundColor: schedColor }}
                                  />
                                  {mode?.name ?? sched.modeId}
                                </span>
                              </div>
                              <div className="font-clock text-[11px] text-[#716B62] mt-1">
                                {sched.startTime} – {sched.endTime}{' '}
                                <span className="mx-1">·</span>
                                <span className="font-sans">
                                  {sched.daysOfWeek
                                    .map((d) => DAY_LABELS[d] ?? d)
                                    .join(', ')}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              <HardwareSwitch
                                checked={sched.enabled}
                                ariaLabel={`Toggle ${sched.name}`}
                                onChange={() => void handleToggleSchedule(sched)}
                              />
                              <button
                                type="button"
                                aria-label={`Delete ${sched.name}`}
                                onClick={() => void handleDeleteSchedule(sched)}
                                className="p-2 rounded-[8px] text-[#716B62] hover:text-[#C95248] hover:bg-[rgba(201,82,72,0.12)] transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </>
          ) : nav === 'rules' ? (
            <>
              <header className="flex flex-wrap items-end justify-between gap-4 mb-7">
                <div>
                  <div className="flex items-center gap-2 text-[11px] font-medium text-[#A9A297] mb-2">
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: modeColor }}
                    />
                    <span>{activeMode?.name ?? 'Balanced'}</span>
                    <span className="text-[#716B62]">·</span>
                    <span className="font-clock text-[#716B62]">
                      {config?.rules.filter((r) => r.enabled).length ?? 0} active
                    </span>
                  </div>
                  <h1 className="font-editorial text-[34px] font-normal leading-tight text-[#F3EFE8]">
                    Websites
                  </h1>
                  <p className="text-[13px] text-[#A9A297] mt-1">
                    Set check-in intervals by domain or URL pattern. Nothing is
                    blocked permanently.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleOpenAdd}
                  className="inline-flex items-center gap-2 rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] text-xs font-medium px-4 py-2.5 transition cursor-pointer"
                >
                  <Plus className="w-4 h-4 stroke-[2]" />
                  <span>Add Website</span>
                </button>
              </header>

              {/* Search & Category Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="relative w-full sm:w-72">
                  <Search className="w-3.5 h-3.5 text-[#716B62] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter domains or patterns…"
                    className="w-full rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] focus:border-[rgba(244,238,228,0.24)] pl-9 pr-3 py-2 text-xs text-[#F3EFE8] placeholder-[#716B62] focus:outline-none transition"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCategoryFilter('all')}
                    className={`px-3 py-1.5 rounded-[8px] text-xs font-medium transition cursor-pointer ${
                      categoryFilter === 'all'
                        ? 'bg-[#25221F] text-[#F3EFE8] border border-[rgba(244,238,228,0.16)]'
                        : 'bg-transparent text-[#A9A297] border border-[rgba(244,238,228,0.06)] hover:text-[#F3EFE8] hover:bg-[#1C1A18]'
                    }`}
                  >
                    All
                  </button>
                  {config?.categories
                    .filter((c) => c.id !== 'neutral')
                    .map((cat) => {
                      const catColor = resolveCategoryColor(cat.id, cat.color);
                      const active = categoryFilter === cat.id;
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setCategoryFilter(cat.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-xs font-medium transition cursor-pointer ${
                            active
                              ? 'bg-[#25221F] text-[#F3EFE8] border border-[rgba(244,238,228,0.16)]'
                              : 'bg-transparent text-[#A9A297] border border-[rgba(244,238,228,0.06)] hover:text-[#F3EFE8] hover:bg-[#1C1A18]'
                          }`}
                        >
                          <span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: catColor }}
                          />
                          {cat.name}
                        </button>
                      );
                    })}
                </div>
              </div>

              {/* Architectural Rules Table */}
              <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card overflow-x-auto">
                <div className="min-w-[740px]">
                  <div className="grid grid-cols-[minmax(190px,2fr)_140px_100px_150px_64px_80px] gap-4 px-5 py-3 border-b border-[rgba(244,238,228,0.08)] text-[10px] font-medium uppercase tracking-[0.08em] text-[#716B62]">
                    <span>Website / Pattern</span>
                    <span>Category</span>
                    <span>Check-in</span>
                    <span>Style</span>
                    <span>Active</span>
                    <span className="text-right">Actions</span>
                  </div>

                  {filteredRules.length === 0 ? (
                    <div className="px-6 py-14 text-center">
                      <p className="text-sm font-medium text-[#F3EFE8] mb-1">
                        No matching rules found
                      </p>
                      <p className="text-xs text-[#716B62]">
                        Add a domain or adjust your search filter.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-[rgba(244,238,228,0.06)]">
                      {filteredRules.map((rule) => {
                        const cat = categoryMap.get(rule.categoryId);
                        const catColor = resolveCategoryColor(
                          rule.categoryId,
                          cat?.color
                        );
                        return (
                          <li
                            key={rule.id}
                            className="grid grid-cols-[minmax(190px,2fr)_140px_100px_150px_64px_80px] gap-4 items-center px-5 py-3.5 hover:bg-[#25221F]/60 transition"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`font-medium text-sm truncate ${
                                    rule.enabled
                                      ? 'text-[#F3EFE8]'
                                      : 'text-[#716B62]'
                                  }`}
                                >
                                  {rule.domain}
                                </span>
                                {rule.urlPattern && (
                                  <span className="font-clock text-[10px] px-1.5 py-0.5 rounded-[6px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] text-[#A9A297] shrink-0">
                                    {rule.urlPattern}
                                  </span>
                                )}
                                {rule.balancedBouncer && (
                                  <span className="rounded-[6px] bg-[rgba(214,161,74,0.12)] border border-[rgba(214,161,74,0.28)] px-1.5 py-0.5 text-[10px] font-medium text-[#D6A14A] shrink-0">
                                    Bouncer
                                  </span>
                                )}
                                {rule.blockInFocus && (
                                  <span className="rounded-[6px] bg-[rgba(226,109,67,0.12)] border border-[rgba(226,109,67,0.28)] px-1.5 py-0.5 text-[10px] font-medium text-[#E26D43] shrink-0">
                                    Focus Block
                                  </span>
                                )}
                              </div>
                            </div>

                            <div>
                              <span className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#25221F] border border-[rgba(244,238,228,0.06)] px-2 py-0.5 text-[11px] text-[#A9A297]">
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{ backgroundColor: catColor }}
                                />
                                {cat?.name ?? rule.categoryId}
                              </span>
                            </div>

                            <div className="font-clock text-xs text-[#F3EFE8]">
                              {formatHumanDuration(rule.intervalSec * 1000)}
                            </div>

                            <div className="text-xs text-[#A9A297]">
                              {STYLE_LABELS[rule.interruptionStyle]}
                            </div>

                            <div>
                              <HardwareSwitch
                                checked={rule.enabled}
                                ariaLabel={`Toggle ${rule.domain} rule`}
                                onChange={() => void handleToggleRule(rule)}
                              />
                            </div>

                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                aria-label={`Edit ${rule.domain}`}
                                onClick={() => handleOpenEdit(rule)}
                                className="p-2 rounded-[8px] text-[#A9A297] hover:text-[#F3EFE8] hover:bg-[#2E2A26] transition cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${rule.domain}`}
                                onClick={() => void handleDeleteRule(rule)}
                                className="p-2 rounded-[8px] text-[#716B62] hover:text-[#C95248] hover:bg-[rgba(201,82,72,0.12)] transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </>
          ) : (
            /* Settings Section */
            <>
              <header className="mb-8">
                <div className="flex items-center gap-2 text-[11px] font-medium text-[#A9A297] mb-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#6BA882]" />
                  <span>Local Storage</span>
                  <span className="text-[#716B62]">·</span>
                  <span className="text-[#716B62]">Zero telemetry</span>
                </div>
                <h1 className="font-editorial text-[34px] font-normal leading-tight text-[#F3EFE8]">
                  Settings
                </h1>
                <p className="text-[13px] text-[#A9A297] mt-1">
                  All browsing metadata stays strictly inside your browser. Zero
                  external tracking.
                </p>
              </header>

              {settingsDraft && (
                <form
                  onSubmit={(e) => void handleSaveSettings(e)}
                  className="space-y-6 max-w-2xl"
                >
                  <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6 space-y-5">
                    <h2 className="text-[15px] font-medium text-[#F3EFE8]">
                      Tracking Defaults
                    </h2>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block">
                        <span className="text-xs text-[#A9A297] block mb-1.5">
                          Global Default Interval (minutes)
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={240}
                          value={Math.max(
                            1,
                            Math.round(
                              settingsDraft.globalDefaultIntervalSec / 60
                            )
                          )}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              globalDefaultIntervalSec:
                                Math.max(1, Number(e.target.value) || 1) * 60,
                            })
                          }
                          className={`${inputClass} font-clock`}
                        />
                      </label>

                      <label className="block">
                        <span className="text-xs text-[#A9A297] block mb-1.5">
                          Idle Detection Threshold (seconds)
                        </span>
                        <input
                          type="number"
                          min={15}
                          max={600}
                          value={settingsDraft.idleThresholdSec}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              idleThresholdSec: Math.max(
                                15,
                                Number(e.target.value) || 60
                              ),
                            })
                          }
                          className={`${inputClass} font-clock`}
                        />
                      </label>

                      <label className="block">
                        <span className="text-xs text-[#A9A297] block mb-1.5">
                          Breathing Pause Delay (seconds)
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={15}
                          value={settingsDraft.breathingDelaySec}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              breathingDelaySec: Math.max(
                                0,
                                Math.min(15, Number(e.target.value) || 0)
                              ),
                            })
                          }
                          className={`${inputClass} font-clock`}
                        />
                      </label>

                      <label className="block">
                        <span className="text-xs text-[#A9A297] block mb-1.5">
                          Default Max Snoozes
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={20}
                          value={settingsDraft.defaultMaxSnoozes}
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              defaultMaxSnoozes: Math.max(
                                0,
                                Math.min(20, Number(e.target.value) || 0)
                              ),
                            })
                          }
                          className={`${inputClass} font-clock`}
                        />
                      </label>
                    </div>

                    <div className="divide-y divide-[rgba(244,238,228,0.06)] border-t border-[rgba(244,238,228,0.06)]">
                      <div className="flex items-center justify-between gap-4 py-4">
                        <div>
                          <div className="text-xs font-medium text-[#F3EFE8]">
                            Floating timer HUD
                          </div>
                          <div className="text-[11px] text-[#716B62] mt-0.5">
                            Show the compact corner session timer on tracked
                            pages.
                          </div>
                        </div>
                        <HardwareSwitch
                          checked={settingsDraft.timerHudVisible !== false}
                          ariaLabel="Toggle floating timer HUD"
                          onChange={() =>
                            setSettingsDraft({
                              ...settingsDraft,
                              timerHudVisible:
                                settingsDraft.timerHudVisible === false,
                            })
                          }
                        />
                      </div>

                      <div className="flex items-center justify-between gap-4 py-4">
                        <div>
                          <div className="text-xs font-medium text-[#F3EFE8]">
                            Check in on unlisted websites
                          </div>
                          <div className="text-[11px] text-[#716B62] mt-0.5">
                            Apply the global default interval even to domains
                            without a custom rule.
                          </div>
                        </div>
                        <HardwareSwitch
                          checked={settingsDraft.trackUnlistedSites}
                          ariaLabel="Check in on unlisted websites"
                          onChange={() =>
                            setSettingsDraft({
                              ...settingsDraft,
                              trackUnlistedSites:
                                !settingsDraft.trackUnlistedSites,
                            })
                          }
                        />
                      </div>

                      <div className="py-4 space-y-3">
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <div className="text-xs font-medium text-[#F3EFE8]">
                              Global Distraction Pool
                            </div>
                            <div className="text-[11px] text-[#716B62] mt-0.5">
                              Check in once combined distracting time hits this
                              limit, even when switching between sites.
                            </div>
                          </div>
                          <HardwareSwitch
                            checked={
                              settingsDraft.globalDistractionPoolEnabled !==
                              false
                            }
                            ariaLabel="Toggle global distraction pool"
                            activeColor="#E26D43"
                            onChange={() =>
                              setSettingsDraft({
                                ...settingsDraft,
                                globalDistractionPoolEnabled:
                                  settingsDraft.globalDistractionPoolEnabled ===
                                  false,
                              })
                            }
                          />
                        </div>
                        {settingsDraft.globalDistractionPoolEnabled !==
                          false && (
                          <label className="block max-w-xs">
                            <span className="text-xs text-[#A9A297] block mb-1.5">
                              Combined Distraction Limit (minutes)
                            </span>
                            <input
                              type="number"
                              min={1}
                              max={240}
                              value={Math.max(
                                1,
                                Math.round(
                                  (settingsDraft.globalDistractionLimitSec ??
                                    1200) / 60
                                )
                              )}
                              onChange={(e) =>
                                setSettingsDraft({
                                  ...settingsDraft,
                                  globalDistractionLimitSec:
                                    Math.max(1, Number(e.target.value) || 20) *
                                    60,
                                })
                              }
                              className={`${inputClass} font-clock`}
                            />
                          </label>
                        )}
                      </div>
                    </div>

                    <div className="pt-1">
                      <button
                        type="submit"
                        className="rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] font-medium text-xs px-5 py-2.5 transition cursor-pointer"
                      >
                        Save Settings
                      </button>
                    </div>
                  </div>

                  {/* Category Polarity Card */}
                  <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6 space-y-4">
                    <div>
                      <h2 className="text-[15px] font-medium text-[#F3EFE8]">
                        Category Polarity
                      </h2>
                      <p className="text-xs text-[#A9A297] mt-0.5">
                        Decide how each category counts in charts and the global
                        distraction pool.
                      </p>
                    </div>
                    <ul className="divide-y divide-[rgba(244,238,228,0.06)]">
                      {config?.categories
                        .filter((c) => c.id !== 'neutral')
                        .map((cat) => {
                          const catColor = resolveCategoryColor(
                            cat.id,
                            cat.color
                          );
                          return (
                            <li
                              key={cat.id}
                              className="flex flex-wrap items-center justify-between gap-3 py-3"
                            >
                              <span className="inline-flex items-center gap-2 text-xs font-medium text-[#F3EFE8]">
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{ backgroundColor: catColor }}
                                />
                                {cat.name}
                              </span>
                              <div className="inline-flex rounded-[8px] bg-[#0E0D0C] border border-[rgba(244,238,228,0.08)] p-0.5">
                                {(
                                  [
                                    'productive',
                                    'neutral',
                                    'distracting',
                                  ] as CategoryPolarity[]
                                ).map((pol) => {
                                  const selected = cat.polarity === pol;
                                  return (
                                    <button
                                      key={pol}
                                      type="button"
                                      onClick={() =>
                                        void handleSetCategoryPolarity(
                                          cat.id,
                                          pol
                                        )
                                      }
                                      className={`px-2.5 py-1 rounded-[6px] text-[11px] font-medium capitalize transition cursor-pointer ${
                                        selected
                                          ? pol === 'productive'
                                            ? 'bg-[rgba(107,168,130,0.2)] text-[#6BA882] border border-[rgba(107,168,130,0.3)]'
                                            : pol === 'distracting'
                                              ? 'bg-[rgba(217,104,82,0.2)] text-[#D96852] border border-[rgba(217,104,82,0.3)]'
                                              : 'bg-[rgba(214,161,74,0.2)] text-[#D6A14A] border border-[rgba(214,161,74,0.3)]'
                                          : 'text-[#A9A297] border border-transparent hover:text-[#F3EFE8]'
                                      }`}
                                    >
                                      {pol}
                                    </button>
                                  );
                                })}
                              </div>
                            </li>
                          );
                        })}
                    </ul>
                  </div>

                  {/* Privacy & Data Controls */}
                  <div className="rounded-[10px] bg-[#1C1A18] border border-[rgba(244,238,228,0.08)] bezel-card p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#6BA882]" />
                      <h2 className="text-[15px] font-medium text-[#F3EFE8]">
                        Privacy &amp; Local Data
                      </h2>
                    </div>
                    <p className="text-xs text-[#A9A297] leading-relaxed">
                      Offset stores rules in{' '}
                      <code className="font-clock text-[11px] text-[#F3EFE8] bg-[#0E0D0C] px-1.5 py-0.5 rounded-[4px]">
                        chrome.storage.local
                      </code>{' '}
                      and session history in IndexedDB inside your browser. Page
                      contents, passwords, and form inputs are never read or
                      collected.
                    </p>
                    <div className="flex flex-wrap gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={handleExportConfig}
                        className="inline-flex items-center gap-2 rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] px-3.5 py-2 text-xs font-medium text-[#F3EFE8] transition cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-[#A9A297]" />
                        Export Config JSON
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="application/json,.json"
                        onChange={(e) => void handleImportFileChange(e)}
                        className="hidden"
                        aria-label="Import config JSON file"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-2 rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] hover:border-[rgba(244,238,228,0.16)] px-3.5 py-2 text-xs font-medium text-[#F3EFE8] transition cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5 text-[#A9A297]" />
                        Import Config JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleClearHistory()}
                        className="inline-flex items-center gap-2 rounded-[8px] bg-[rgba(201,82,72,0.12)] hover:bg-[rgba(201,82,72,0.2)] border border-[rgba(201,82,72,0.28)] px-3.5 py-2 text-xs font-medium text-[#D96852] transition cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Clear Usage History
                      </button>
                    </div>

                    {importError && (
                      <div
                        role="alert"
                        className="rounded-[8px] bg-[rgba(201,82,72,0.12)] border border-[rgba(201,82,72,0.3)] px-4 py-3 text-xs text-[#D96852]"
                      >
                        <span className="font-medium text-[#F3EFE8]">
                          Import failed:
                        </span>{' '}
                        {importError}
                      </div>
                    )}

                    {pendingImport && (
                      <div className="rounded-[8px] bg-[#0E0D0C] border border-[rgba(107,168,130,0.32)] p-4 space-y-3">
                        <div className="text-xs text-[#A9A297]">
                          <div className="font-medium text-[#F3EFE8] mb-1">
                            Ready to import{' '}
                            <span className="font-clock text-[#6BA882]">
                              {pendingImport.fileName}
                            </span>
                          </div>
                          <p className="font-clock text-[11px] text-[#716B62]">
                            {pendingImport.bundle.rules.length} rules ·{' '}
                            {pendingImport.bundle.modes.length} modes ·{' '}
                            {pendingImport.bundle.categories.length} categories
                            · schema v{pendingImport.bundle.schemaVersion}.
                            <span className="font-sans">
                              {' '}
                              This replaces your current rules and settings
                              (usage history is kept).
                            </span>
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleConfirmImport()}
                            className="rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] text-[#141311] text-xs font-medium px-3.5 py-2 transition cursor-pointer"
                          >
                            Apply Import
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingImport(null)}
                            className="rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] text-[#A9A297] hover:text-[#F3EFE8] text-xs font-medium px-3.5 py-2 transition cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </main>

      {/* Centered Add/Edit Website Modal */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65"
          role="dialog"
          aria-modal="true"
          aria-label={form.id ? 'Edit website rule' : 'Add website rule'}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-[12px] bg-[#1C1A18] border border-[rgba(244,238,228,0.12)] bezel-card p-6 flex flex-col shadow-2xl">
            <div className="flex items-center justify-between mb-6 pb-4 border-b border-[rgba(244,238,228,0.08)]">
              <h2 className="font-editorial text-[26px] font-normal leading-tight text-[#F3EFE8]">
                {form.id ? 'Edit Website' : 'Add Website'}
              </h2>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setDrawerOpen(false)}
                className="w-8 h-8 rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] flex items-center justify-center text-[#A9A297] hover:text-[#F3EFE8] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveRule(e)}
              className="space-y-4 flex-1 flex flex-col"
            >
              {formError && (
                <div className="rounded-[8px] bg-[rgba(201,82,72,0.12)] border border-[rgba(201,82,72,0.3)] px-3 py-2 text-xs text-[#D96852]">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="text-xs text-[#A9A297] block mb-1.5">
                    Domain
                  </span>
                  <input
                    type="text"
                    required
                    value={form.domain}
                    onChange={(e) =>
                      setForm({ ...form, domain: e.target.value })
                    }
                    placeholder="youtube.com"
                    className={inputClass}
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#A9A297] block mb-1.5">
                    Category
                  </span>
                  <select
                    value={form.categoryId}
                    onChange={(e) =>
                      setForm({ ...form, categoryId: e.target.value })
                    }
                    className={inputClass}
                  >
                    {config?.categories
                      .filter((c) => c.id !== 'neutral')
                      .map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <label className="block">
                <span className="text-xs text-[#A9A297] block mb-1.5">
                  Optional URL Pattern
                </span>
                <input
                  type="text"
                  value={form.urlPattern}
                  onChange={(e) =>
                    setForm({ ...form, urlPattern: e.target.value })
                  }
                  placeholder="/shorts/*"
                  className={`${inputClass} font-clock text-xs`}
                />
                <span className="text-[11px] text-[#716B62] mt-1 block">
                  More specific patterns override domain-wide rules (e.g.{' '}
                  <code className="font-clock text-[#A9A297]">/shorts/*</code>{' '}
                  beats{' '}
                  <code className="font-clock text-[#A9A297]">youtube.com</code>
                  ).
                </span>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="grid grid-cols-[1fr_76px] gap-2 items-end">
                  <label className="block">
                    <span className="text-xs text-[#A9A297] block mb-1.5">
                      Check-in Interval
                    </span>
                    <input
                      type="number"
                      min={form.intervalUnit === 'sec' ? 5 : 1}
                      max={form.intervalUnit === 'sec' ? 86400 : 1440}
                      value={form.intervalValue}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          intervalValue: Math.max(
                            1,
                            Number(e.target.value) || 1
                          ),
                        })
                      }
                      className={`${inputClass} font-clock`}
                    />
                  </label>
                  <select
                    aria-label="Interval unit"
                    value={form.intervalUnit}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        intervalUnit: e.target.value as 'min' | 'sec',
                      })
                    }
                    className={inputClass}
                  >
                    <option value="min">min</option>
                    <option value="sec">sec</option>
                  </select>
                </div>

                <label className="block">
                  <span className="text-xs text-[#A9A297] block mb-1.5">
                    Interruption Style
                  </span>
                  <select
                    value={form.interruptionStyle}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        interruptionStyle: e.target.value as InterruptionStyle,
                      })
                    }
                    className={inputClass}
                  >
                    {(Object.keys(STYLE_LABELS) as InterruptionStyle[]).map(
                      (style) => (
                        <option key={style} value={style}>
                          {STYLE_LABELS[style]}
                        </option>
                      )
                    )}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="grid grid-cols-[1fr_76px] gap-2 items-end">
                  <label className="block">
                    <span className="text-xs text-[#A9A297] block mb-1.5">
                      Snooze
                    </span>
                    <input
                      type="number"
                      min={form.snoozeUnit === 'sec' ? 5 : 1}
                      value={form.snoozeValue}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          snoozeValue: Math.max(1, Number(e.target.value) || 1),
                        })
                      }
                      className={`${inputClass} font-clock`}
                    />
                  </label>
                  <select
                    aria-label="Snooze unit"
                    value={form.snoozeUnit}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        snoozeUnit: e.target.value as 'min' | 'sec',
                      })
                    }
                    className={inputClass}
                  >
                    <option value="min">min</option>
                    <option value="sec">sec</option>
                  </select>
                </div>

                <label className="block">
                  <span className="text-xs text-[#A9A297] block mb-1.5">
                    Max Snoozes
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={form.maxSnoozes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        maxSnoozes: Math.max(
                          0,
                          Math.min(20, Number(e.target.value) || 0)
                        ),
                      })
                    }
                    className={`${inputClass} font-clock`}
                  />
                </label>
              </div>

              <div className="divide-y divide-[rgba(244,238,228,0.06)] pt-2 border-t border-[rgba(244,238,228,0.08)]">
                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <div className="text-xs font-medium text-[#F3EFE8]">
                      Keep counting while playing audio
                    </div>
                    <div className="text-[11px] text-[#716B62]">
                      Prevents idle pauses while watching videos or listening.
                    </div>
                  </div>
                  <HardwareSwitch
                    checked={form.trackWhenAudible}
                    ariaLabel="Keep counting while playing audio"
                    activeColor="#6BA882"
                    onChange={() =>
                      setForm({
                        ...form,
                        trackWhenAudible: !form.trackWhenAudible,
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <div className="text-xs font-medium text-[#F3EFE8]">
                      Bouncing panel in Balanced mode
                    </div>
                    <div className="text-[11px] text-[#716B62]">
                      Shows a moving distraction panel in Balanced state.
                    </div>
                  </div>
                  <HardwareSwitch
                    checked={form.balancedBouncer}
                    ariaLabel="Bouncing panel in Balanced mode"
                    activeColor="#D6A14A"
                    onChange={() =>
                      setForm({
                        ...form,
                        balancedBouncer: !form.balancedBouncer,
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-4 py-3">
                  <div>
                    <div className="text-xs font-medium text-[#F3EFE8]">
                      Block site in Focus mode
                    </div>
                    <div className="text-[11px] text-[#716B62]">
                      Hard-blocks this site with a Focus screen during Focus.
                    </div>
                  </div>
                  <HardwareSwitch
                    checked={form.blockInFocus}
                    ariaLabel="Block site in Focus mode"
                    activeColor="#E26D43"
                    onChange={() =>
                      setForm({ ...form, blockInFocus: !form.blockInFocus })
                    }
                  />
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end gap-2.5 border-t border-[rgba(244,238,228,0.08)]">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="rounded-[8px] bg-[#25221F] hover:bg-[#2E2A26] border border-[rgba(244,238,228,0.08)] px-4 py-2 text-xs font-medium text-[#A9A297] hover:text-[#F3EFE8] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-[8px] bg-[#F3EFE8] hover:bg-[#E6E0D5] px-5 py-2 text-xs font-medium text-[#141311] transition cursor-pointer"
                >
                  {form.id ? 'Save Rule' : 'Create Rule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
