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

  const activeMode = useMemo(
    () =>
      config?.modes.find((m) => m.id === config.settings.activeModeId) ??
      config?.modes[0] ??
      null,
    [config]
  );

  const categoryMap = useMemo(() => {
    const map = new Map(config?.categories.map((c) => [c.id, c]) ?? []);
    return map;
  }, [config]);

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
    notify(form.id ? `Updated rule for ${v.domain}` : `Added rule for ${v.domain}`);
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
      notify(`Tightened ${action.domain} to ${Math.round(action.newIntervalSec / 60)}m`);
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

  const modeColor = activeMode?.color ?? '#1ED760';

  return (
    <div className="min-h-screen bg-[#121212] text-white flex">
      {/* Sidebar */}
      <aside className="w-[240px] shrink-0 bg-[#0A0A0A] border-r border-white/[0.06] flex flex-col justify-between p-4 sticky top-0 h-screen">
        <div>
          <div className="flex items-center gap-3 px-2 py-2 mb-6">
            <OffsetLogo size={30} accentColor={modeColor} />
            <div>
              <div className="font-extrabold tracking-tight text-base leading-tight">
                Offset
              </div>
              <div className="text-[11px] text-[#727272] font-medium">
                Local Control Panel
              </div>
            </div>
          </div>

          <nav className="space-y-1" aria-label="Dashboard navigation">
            <button
              type="button"
              onClick={() => setNav('overview')}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition cursor-pointer ${
                nav === 'overview'
                  ? 'bg-[#242424] text-white'
                  : 'text-[#b3b3b3] hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              <span>Overview</span>
            </button>
            <button
              type="button"
              onClick={() => setNav('rules')}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition cursor-pointer ${
                nav === 'rules'
                  ? 'bg-[#242424] text-white'
                  : 'text-[#b3b3b3] hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <Globe className="w-4 h-4" />
              <span>Website Rules</span>
            </button>
            <button
              type="button"
              onClick={() => setNav('schedules')}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition cursor-pointer ${
                nav === 'schedules'
                  ? 'bg-[#242424] text-white'
                  : 'text-[#b3b3b3] hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <CalendarClock className="w-4 h-4" />
              <span>Schedules</span>
            </button>
            <button
              type="button"
              onClick={() => setNav('settings')}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-semibold transition cursor-pointer ${
                nav === 'settings'
                  ? 'bg-[#242424] text-white'
                  : 'text-[#b3b3b3] hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <SettingsIcon className="w-4 h-4" />
              <span>Local Settings</span>
            </button>
          </nav>

          {/* Protection State Selector */}
          <div className="mt-8 px-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#727272] mb-2.5">
              Protection State
            </div>
            <div className="space-y-1">
              {config?.modes.map((mode) => {
                const selected = mode.id === activeMode?.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => void handleModeSwitch(mode.id)}
                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition cursor-pointer ${
                      selected
                        ? 'bg-white/[0.08] text-white'
                        : 'text-[#b3b3b3] hover:bg-white/[0.04] hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: mode.color }}
                      />
                      {mode.name}
                    </span>
                    <span className="text-[10px] text-[#727272] tabular-nums">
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
        <div className="rounded-xl bg-[#181818] border border-white/[0.06] px-3 py-2.5">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#1ED760] shrink-0" />
            <div className="text-[11px] font-semibold text-white truncate">
              100% local-first · Tracking active
            </div>
          </div>
        </div>
      </aside>

      {/* Main Canvas */}
      <main className="flex-1 min-w-0 relative overflow-x-hidden">
        {/* Subtle Mode-Tinted Top Wash */}
        <div
          className="pointer-events-none absolute top-0 inset-x-0 h-[220px] opacity-[0.14]"
          style={{
            background: `linear-gradient(180deg, ${modeColor} 0%, transparent 100%)`,
          }}
        />

        <div className="relative z-10 max-w-5xl mx-auto px-8 py-8">
          {toast && (
            <div
              role="status"
              className="fixed bottom-6 right-6 z-50 rounded-full bg-[#1ED760] text-black font-bold text-xs px-4 py-2.5 shadow-2xl"
            >
              {toast}
            </div>
          )}

          {nav === 'overview' ? (
            <OverviewTab
              snapshot={overview}
              categories={config?.categories ?? []}
              activeMode={activeMode}
              loading={overviewLoading}
              onRefresh={() => void loadOverview()}
              onOpenRules={() => setNav('rules')}
              onApplyTip={(action) => void handleApplyTip(action)}
            />
          ) : nav === 'schedules' ? (
            <>
              <header className="mb-8">
                <h1 className="text-3xl font-extrabold tracking-tight">
                  Schedules
                </h1>
                <p className="text-sm text-[#b3b3b3] mt-1">
                  Automatically switch Focus Modes at your peak drift hours or
                  study blocks.
                </p>
              </header>

              <div className="space-y-6 max-w-3xl">
                {/* Quick Presets */}
                <div className="flex flex-wrap gap-2.5">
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
                    className="inline-flex items-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#1ED760]" />
                    Morning Deep Work (09:00–13:00 Focus)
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
                    className="inline-flex items-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#6366F1]" />
                    Late-Night Guard (22:00–02:00 Focus)
                  </button>
                </div>

                {/* Inline Creator */}
                <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6 space-y-4">
                  <h2 className="text-base font-bold">Create Schedule</h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block">
                      <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                        className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
                        Focus Mode
                      </span>
                      <select
                        value={scheduleDraft.modeId}
                        onChange={(e) =>
                          setScheduleDraft({
                            ...scheduleDraft,
                            modeId: e.target.value,
                          })
                        }
                        className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white"
                      >
                        {config?.modes.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.globalIntervalMultiplier}×)
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                        className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                        className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                      />
                    </label>
                  </div>

                  <div>
                    <span className="text-xs font-semibold text-[#b3b3b3] block mb-2">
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
                            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                              active
                                ? 'bg-[#1ED760] text-black'
                                : 'bg-[#242424] text-[#b3b3b3] hover:text-white'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleAddSchedule()}
                    className="rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black font-bold text-sm px-5 py-2.5 cursor-pointer"
                  >
                    Add Schedule
                  </button>
                </div>

                {/* Existing Schedules */}
                <div className="rounded-2xl bg-[#181818] border border-white/[0.07] overflow-hidden">
                  {(!config?.schedules || config.schedules.length === 0) ? (
                    <div className="px-6 py-12 text-center">
                      <p className="text-sm font-semibold text-white mb-1">
                        No schedules yet
                      </p>
                      <p className="text-xs text-[#b3b3b3]">
                        Add a preset above or create a custom focus window.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-white/[0.05]">
                      {config.schedules.map((sched) => {
                        const mode = config.modes.find(
                          (m) => m.id === sched.modeId
                        );
                        return (
                          <li
                            key={sched.id}
                            className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-semibold text-sm text-white">
                                  {sched.name}
                                </span>
                                <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] text-[#d4d4d4]">
                                  <span
                                    className="w-1.5 h-1.5 rounded-full"
                                    style={{
                                      backgroundColor: mode?.color ?? '#1ED760',
                                    }}
                                  />
                                  {mode?.name ?? sched.modeId}
                                </span>
                              </div>
                              <div className="text-xs text-[#b3b3b3] mt-1 tabular-nums">
                                {sched.startTime} – {sched.endTime} ·{' '}
                                {sched.daysOfWeek
                                  .map((d) => DAY_LABELS[d] ?? d)
                                  .join(', ')}
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                role="switch"
                                aria-checked={sched.enabled}
                                aria-label={`Toggle ${sched.name}`}
                                onClick={() => void handleToggleSchedule(sched)}
                                className={`w-9 h-5 rounded-full p-0.5 transition cursor-pointer ${
                                  sched.enabled
                                    ? 'bg-[#1ED760]'
                                    : 'bg-[#3a3a3a]'
                                }`}
                              >
                                <span
                                  className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                                    sched.enabled
                                      ? 'translate-x-4'
                                      : 'translate-x-0'
                                  }`}
                                />
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${sched.name}`}
                                onClick={() => void handleDeleteSchedule(sched)}
                                className="p-2 rounded-full text-[#b3b3b3] hover:text-[#EF4444] hover:bg-[#EF4444]/10 transition cursor-pointer"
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
              <header className="flex flex-wrap items-end justify-between gap-4 mb-8">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#b3b3b3] mb-2">
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: modeColor }}
                    />
                    <span>{activeMode?.name ?? 'Balanced'}</span>
                    <span className="text-[#727272]">·</span>
                    <span className="tabular-nums">
                      {config?.rules.filter((r) => r.enabled).length ?? 0} active
                      rules
                    </span>
                  </div>
                  <h1 className="text-3xl font-extrabold tracking-tight">
                    Website Rules
                  </h1>
                  <p className="text-sm text-[#b3b3b3] mt-1">
                    Set intentional check-in intervals by domain or URL pattern.
                    Nothing is blocked permanently.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleOpenAdd}
                  className="inline-flex items-center gap-2 rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black text-sm font-bold px-5 py-2.5 transition cursor-pointer shadow-lg"
                >
                  <Plus className="w-4 h-4 stroke-[2.5]" />
                  <span>Add Website</span>
                </button>
              </header>

              {/* Search & Category Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-[#727272] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter domains or patterns…"
                    className="w-full rounded-full bg-[#242424] border border-white/[0.08] pl-10 pr-4 py-2 text-sm text-white placeholder-[#727272] focus:border-[#1ED760] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCategoryFilter('all')}
                    className={`px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                      categoryFilter === 'all'
                        ? 'bg-white text-black'
                        : 'bg-[#242424] text-[#b3b3b3] hover:text-white'
                    }`}
                  >
                    All
                  </button>
                  {config?.categories
                    .filter((c) => c.id !== 'neutral')
                    .map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setCategoryFilter(cat.id)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                          categoryFilter === cat.id
                            ? 'bg-white text-black'
                            : 'bg-[#242424] text-[#b3b3b3] hover:text-white'
                        }`}
                      >
                        {cat.name}
                      </button>
                    ))}
                </div>
              </div>

              {/* Rules Tracklist */}
              <div className="rounded-2xl bg-[#181818] border border-white/[0.07] overflow-hidden">
                <div className="grid grid-cols-[minmax(180px,2fr)_130px_110px_150px_70px_84px] gap-4 px-5 py-3 border-b border-white/[0.06] text-[11px] font-semibold uppercase tracking-wider text-[#727272]">
                  <span>Website / Pattern</span>
                  <span>Category</span>
                  <span>Check-in</span>
                  <span>Style</span>
                  <span>Active</span>
                  <span className="text-right">Actions</span>
                </div>

                {filteredRules.length === 0 ? (
                  <div className="px-6 py-14 text-center">
                    <p className="text-sm font-semibold text-white mb-1">
                      No matching rules found
                    </p>
                    <p className="text-xs text-[#b3b3b3]">
                      Add a domain or adjust your search filter.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-white/[0.05]">
                    {filteredRules.map((rule) => {
                      const cat = categoryMap.get(rule.categoryId);
                      return (
                        <li
                          key={rule.id}
                          className="grid grid-cols-[minmax(180px,2fr)_130px_110px_150px_70px_84px] gap-4 items-center px-5 py-3.5 hover:bg-[#242424]/70 transition"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`font-semibold text-sm truncate ${
                                  rule.enabled ? 'text-white' : 'text-[#727272]'
                                }`}
                              >
                                {rule.domain}
                              </span>
                              {rule.urlPattern && (
                                <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-white/[0.07] text-[#b3b3b3] shrink-0">
                                  {rule.urlPattern}
                                </span>
                              )}
                              {rule.balancedBouncer && (
                                <span className="rounded-full bg-[#F59E0B]/15 border border-[#F59E0B]/30 px-2 py-0.5 text-[10px] font-semibold text-[#FCD34D] shrink-0">
                                  Bouncer
                                </span>
                              )}
                              {rule.blockInFocus && (
                                <span className="rounded-full bg-[#6366F1]/20 border border-[#6366F1]/40 px-2 py-0.5 text-[10px] font-semibold text-[#C7D2FE] shrink-0">
                                  Focus Block
                                </span>
                              )}
                            </div>
                          </div>

                          <div>
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-[#d4d4d4]">
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{
                                  backgroundColor: cat?.color ?? '#a1a1aa',
                                }}
                              />
                              {cat?.name ?? rule.categoryId}
                            </span>
                          </div>

                          <div className="text-sm font-semibold tabular-nums text-white">
                            {formatHumanDuration(rule.intervalSec * 1000)}
                          </div>

                          <div className="text-xs text-[#b3b3b3]">
                            {STYLE_LABELS[rule.interruptionStyle]}
                          </div>

                          <div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={rule.enabled}
                              aria-label={`Toggle ${rule.domain} rule`}
                              onClick={() => void handleToggleRule(rule)}
                              className={`w-9 h-5 rounded-full p-0.5 transition cursor-pointer ${
                                rule.enabled ? 'bg-[#1ED760]' : 'bg-[#3a3a3a]'
                              }`}
                            >
                              <span
                                className={`block w-4 h-4 rounded-full bg-white shadow transition-transform ${
                                  rule.enabled
                                    ? 'translate-x-4'
                                    : 'translate-x-0'
                                }`}
                              />
                            </button>
                          </div>

                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              aria-label={`Edit ${rule.domain}`}
                              onClick={() => handleOpenEdit(rule)}
                              className="p-2 rounded-full text-[#b3b3b3] hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${rule.domain}`}
                              onClick={() => void handleDeleteRule(rule)}
                              className="p-2 rounded-full text-[#b3b3b3] hover:text-[#EF4444] hover:bg-[#EF4444]/10 transition cursor-pointer"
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
            </>
          ) : (
            /* Local Settings Section */
            <>
              <header className="mb-8">
                <h1 className="text-3xl font-extrabold tracking-tight">
                  Local Settings
                </h1>
                <p className="text-sm text-[#b3b3b3] mt-1">
                  All browsing metadata stays strictly inside your browser. Zero
                  external tracking.
                </p>
              </header>

              {settingsDraft && (
                <form
                  onSubmit={(e) => void handleSaveSettings(e)}
                  className="space-y-6 max-w-2xl"
                >
                  <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6 space-y-5">
                    <h2 className="text-base font-bold">Tracking Defaults</h2>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <label className="block">
                        <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                          className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                        />
                      </label>

                      <label className="block">
                        <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                          className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                        />
                      </label>

                      <label className="block">
                        <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                          className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                        />
                      </label>

                      <label className="block">
                        <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                          className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                        />
                      </label>
                    </div>

                    <label className="flex items-center justify-between gap-4 pt-3 border-t border-white/[0.06] cursor-pointer">
                      <div>
                        <div className="text-sm font-semibold text-white">
                          Check in on unlisted websites
                        </div>
                        <div className="text-xs text-[#b3b3b3]">
                          Apply the global default interval even to domains
                          without a custom rule.
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={settingsDraft.trackUnlistedSites}
                        onChange={(e) =>
                          setSettingsDraft({
                            ...settingsDraft,
                            trackUnlistedSites: e.target.checked,
                          })
                        }
                        className="w-4 h-4 accent-[#1ED760]"
                      />
                    </label>

                    <div className="pt-3 border-t border-white/[0.06] space-y-3">
                      <label className="flex items-center justify-between gap-4 cursor-pointer">
                        <div>
                          <div className="text-sm font-semibold text-white">
                            Cross-site distraction pool (Anti-Whack-a-Mole)
                          </div>
                          <div className="text-xs text-[#b3b3b3]">
                            Check in once combined distracting time hits this
                            limit, even if you hop between sites.
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={
                            settingsDraft.globalDistractionPoolEnabled !== false
                          }
                          onChange={(e) =>
                            setSettingsDraft({
                              ...settingsDraft,
                              globalDistractionPoolEnabled: e.target.checked,
                            })
                          }
                          className="w-4 h-4 accent-[#1ED760]"
                        />
                      </label>
                      {settingsDraft.globalDistractionPoolEnabled !== false && (
                        <label className="block max-w-xs">
                          <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                            className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2 text-sm text-white tabular-nums"
                          />
                        </label>
                      )}
                    </div>

                    <div className="pt-2">
                      <button
                        type="submit"
                        className="rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black font-bold text-sm px-6 py-2.5 transition cursor-pointer"
                      >
                        Save Settings
                      </button>
                    </div>
                  </div>

                  {/* Category Polarity Card */}
                  <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6 space-y-4">
                    <div>
                      <h2 className="text-base font-bold">Category Polarity</h2>
                      <p className="text-xs text-[#b3b3b3] mt-0.5">
                        Decide how each category counts in charts and the
                        cross-site distraction pool (e.g. set Communication to
                        Distracting if Discord pulls focus).
                      </p>
                    </div>
                    <ul className="divide-y divide-white/[0.05]">
                      {config?.categories
                        .filter((c) => c.id !== 'neutral')
                        .map((cat) => (
                          <li
                            key={cat.id}
                            className="flex flex-wrap items-center justify-between gap-3 py-3"
                          >
                            <span className="inline-flex items-center gap-2 text-sm font-semibold text-white">
                              <span
                                className="w-2.5 h-2.5 rounded-full"
                                style={{ backgroundColor: cat.color }}
                              />
                              {cat.name}
                            </span>
                            <div className="inline-flex rounded-full bg-[#121212] border border-white/[0.08] p-0.5">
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
                                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold capitalize transition cursor-pointer ${
                                      selected
                                        ? pol === 'productive'
                                          ? 'bg-[#1ED760] text-black'
                                          : pol === 'distracting'
                                            ? 'bg-[#EF4444] text-white'
                                            : 'bg-[#F59E0B] text-black'
                                        : 'text-[#b3b3b3] hover:text-white'
                                    }`}
                                  >
                                    {pol}
                                  </button>
                                );
                              })}
                            </div>
                          </li>
                        ))}
                    </ul>
                  </div>

                  {/* Privacy & Data Controls */}
                  <div className="rounded-2xl bg-[#181818] border border-white/[0.07] p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-[#1ED760]" />
                      <h2 className="text-base font-bold">
                        Privacy &amp; Local Data
                      </h2>
                    </div>
                    <p className="text-xs text-[#b3b3b3] leading-relaxed">
                      Offset stores rules in <code>chrome.storage.local</code>{' '}
                      and session history in IndexedDB inside your browser. Page
                      contents, passwords, and form inputs are never read or
                      collected.
                    </p>
                    <div className="flex flex-wrap gap-3 pt-1">
                      <button
                        type="button"
                        onClick={handleExportConfig}
                        className="inline-flex items-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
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
                        className="inline-flex items-center gap-2 rounded-full bg-[#242424] hover:bg-[#2a2a2a] border border-white/10 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        Import Config JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleClearHistory()}
                        className="inline-flex items-center gap-2 rounded-full bg-[#EF4444]/10 hover:bg-[#EF4444]/20 border border-[#EF4444]/30 px-4 py-2 text-xs font-semibold text-[#EF4444] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Clear Usage History
                      </button>
                    </div>

                    {importError && (
                      <div
                        role="alert"
                        className="rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/30 px-4 py-3 text-xs text-[#FCA5A5]"
                      >
                        <strong className="font-semibold text-white">
                          Import failed:
                        </strong>{' '}
                        {importError}
                      </div>
                    )}

                    {pendingImport && (
                      <div className="rounded-xl bg-[#121212] border border-[#1ED760]/40 p-4 space-y-3">
                        <div className="text-xs text-[#d4d4d4]">
                          <div className="font-bold text-white mb-1">
                            Ready to import{' '}
                            <span className="font-mono text-[#1ED760]">
                              {pendingImport.fileName}
                            </span>
                          </div>
                          <p className="text-[#b3b3b3] tabular-nums">
                            {pendingImport.bundle.rules.length} rules ·{' '}
                            {pendingImport.bundle.modes.length} modes ·{' '}
                            {pendingImport.bundle.categories.length} categories
                            · schema v{pendingImport.bundle.schemaVersion}. This
                            replaces your current local rules and settings (usage
                            history is kept).
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleConfirmImport()}
                            className="rounded-full bg-[#1ED760] hover:bg-[#1FDF64] text-black text-xs font-bold px-4 py-2 cursor-pointer"
                          >
                            Apply Import
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingImport(null)}
                            className="rounded-full bg-[#242424] hover:bg-[#2a2a2a] text-white text-xs font-semibold px-4 py-2 cursor-pointer"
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

      {/* Slide-Over Rule Editor Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label={form.id ? 'Edit website rule' : 'Add website rule'}
        >
          <div className="w-full max-w-md bg-[#181818] border-l border-white/10 h-full overflow-y-auto p-6 flex flex-col">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-extrabold tracking-tight">
                {form.id ? 'Edit Rule' : 'Add Website Rule'}
              </h2>
              <button
                type="button"
                aria-label="Close drawer"
                onClick={() => setDrawerOpen(false)}
                className="w-8 h-8 rounded-full bg-[#242424] hover:bg-[#2a2a2a] flex items-center justify-center text-[#b3b3b3] hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSaveRule(e)}
              className="space-y-5 flex-1 flex flex-col"
            >
              {formError && (
                <div className="rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/30 px-3 py-2 text-xs text-[#FCA5A5]">
                  {formError}
                </div>
              )}

              <label className="block">
                <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
                  Domain
                </span>
                <input
                  type="text"
                  required
                  value={form.domain}
                  onChange={(e) => setForm({ ...form, domain: e.target.value })}
                  placeholder="youtube.com"
                  className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white placeholder-[#727272]"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
                  Optional URL Pattern
                </span>
                <input
                  type="text"
                  value={form.urlPattern}
                  onChange={(e) =>
                    setForm({ ...form, urlPattern: e.target.value })
                  }
                  placeholder="/shorts/*"
                  className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white placeholder-[#727272] font-mono"
                />
                <span className="text-[11px] text-[#727272] mt-1 block">
                  More specific patterns override domain-wide rules (e.g.{' '}
                  <code>/shorts/*</code> beats <code>youtube.com</code>).
                </span>
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
                  Category
                </span>
                <select
                  value={form.categoryId}
                  onChange={(e) =>
                    setForm({ ...form, categoryId: e.target.value })
                  }
                  className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white"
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

              <div className="grid grid-cols-[1fr_92px] gap-2.5 items-end">
                <label className="block">
                  <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                        intervalValue: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white tabular-nums"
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
                  className="rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white"
                >
                  <option value="min">min</option>
                  <option value="sec">sec</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="grid grid-cols-[1fr_68px] gap-1.5 items-end">
                  <label className="block">
                    <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                      className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white tabular-nums"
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
                    className="rounded-lg bg-[#242424] border border-white/10 px-2 py-2.5 text-sm text-white"
                  >
                    <option value="min">min</option>
                    <option value="sec">sec</option>
                  </select>
                </div>

                <label className="block">
                  <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                    className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white tabular-nums"
                  />
                </label>
              </div>

              <label className="block">
                <span className="text-xs font-semibold text-[#b3b3b3] block mb-1.5">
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
                  className="w-full rounded-lg bg-[#242424] border border-white/10 px-3 py-2.5 text-sm text-white"
                >
                  {(
                    Object.keys(STYLE_LABELS) as InterruptionStyle[]
                  ).map((style) => (
                    <option key={style} value={style}>
                      {STYLE_LABELS[style]}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-4 pt-3 border-t border-white/[0.06]">
                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Keep counting while playing audio
                    </div>
                    <div className="text-[11px] text-[#727272]">
                      Prevents idle pauses while watching videos or listening on
                      this site.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={form.trackWhenAudible}
                    onChange={(e) =>
                      setForm({ ...form, trackWhenAudible: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#1ED760] shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Bouncing panel in Balanced mode
                    </div>
                    <div className="text-[11px] text-[#727272]">
                      Shows a moving DVD-style distraction panel on this site in
                      Balanced mode.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={form.balancedBouncer}
                    onChange={(e) =>
                      setForm({ ...form, balancedBouncer: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#F59E0B] shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-4 cursor-pointer">
                  <div>
                    <div className="text-xs font-semibold text-white">
                      Block site in Focus mode
                    </div>
                    <div className="text-[11px] text-[#727272]">
                      Hard-blocks this site with a Focus screen while Focus mode
                      is active.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={form.blockInFocus}
                    onChange={(e) =>
                      setForm({ ...form, blockInFocus: e.target.checked })
                    }
                    className="w-4 h-4 accent-[#6366F1] shrink-0"
                  />
                </label>
              </div>

              <div className="mt-auto pt-6 flex items-center justify-end gap-3 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="rounded-full bg-[#242424] hover:bg-[#2a2a2a] px-5 py-2.5 text-sm font-semibold text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-[#1ED760] hover:bg-[#1FDF64] px-6 py-2.5 text-sm font-bold text-black cursor-pointer"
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
