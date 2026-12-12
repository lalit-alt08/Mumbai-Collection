import LoadingSpinner from "../components/LoadingSpinner.jsx";
import { useState, useEffect, useMemo, useRef } from "react";
import { useVisibleRevalidation } from "../hooks/useVisibleRevalidation.js";
import {
  Save,
  CheckCircle2,
  AlertCircle,
  Power,
  Calendar,
  MessageSquare,
  ChevronRight,
  Zap,
  Truck,
  Sparkles,
  AlertTriangle,
  RotateCcw,
} from "lucide-react";
import {
  getStoreHours,
  updateStoreHours,
  togglePeakHours,
} from "../services/adminApi";

const DAYS_OF_WEEK = [
  { key: "monday", label: "Monday", short: "Mon", isWeekend: false },
  { key: "tuesday", label: "Tuesday", short: "Tue", isWeekend: false },
  { key: "wednesday", label: "Wednesday", short: "Wed", isWeekend: false },
  { key: "thursday", label: "Thursday", short: "Thu", isWeekend: false },
  { key: "friday", label: "Friday", short: "Fri", isWeekend: false },
  { key: "saturday", label: "Saturday", short: "Sat", isWeekend: true },
  { key: "sunday", label: "Sunday", short: "Sun", isWeekend: true },
];

const DEFAULT_SCHEDULE = {
  monday: { open: "09:00", close: "22:00", enabled: true },
  tuesday: { open: "09:00", close: "22:00", enabled: true },
  wednesday: { open: "09:00", close: "22:00", enabled: true },
  thursday: { open: "09:00", close: "22:00", enabled: true },
  friday: { open: "09:00", close: "22:00", enabled: true },
  saturday: { open: "09:00", close: "22:00", enabled: true },
  sunday: { open: "09:00", close: "22:00", enabled: true },
};

const RUSH_PRESETS = [
  {
    id: "high_demand",
    label: "⚡ High Demand",
    tag: "Late Evening",
    deliveryText: "Same Day Delivery (by Late Evening)",
    notice: "High order volume today. Deliveries may arrive by late evening.",
  },
  {
    id: "monsoon",
    label: "🌧️ Monsoon Rain",
    tag: "Weather Delay",
    deliveryText: "Same Day Delivery (Subject to Rain)",
    notice: "Heavy rainfall in Mumbai / Vasai. Riders are traveling safely; deliveries may be delayed.",
  },
  {
    id: "festival",
    label: "📦 Festival Rush",
    tag: "Festival Surge",
    deliveryText: "Same Day Delivery (Priority Dispatch)",
    notice: "Festival demand surge! Orders are being freshly packed and dispatched in sequence today.",
  },
  {
    id: "backlog",
    label: "⏱️ Order Backlog",
    tag: "Evening Slot",
    deliveryText: "Same Day Delivery (Evening Slot)",
    notice: "High order volume in progress. Same day deliveries are proceeding in order of receipt.",
  },
];

const CLOSED_PRESETS = [
  {
    id: "routine",
    label: "Routine Closing",
    desc: "Daily 9 AM–10 PM notice",
    text: "Our store is currently closed for new orders. We operate daily from 9:00 AM to 10:00 PM IST.",
  },
  {
    id: "monsoon",
    label: "🌧️ Monsoon Rain",
    desc: "Weather alert",
    text: "Store temporarily closed due to severe rainfall and waterlogging in Mumbai. Reopening shortly.",
  },
  {
    id: "inventory",
    label: "📦 Stock Audit",
    desc: "Restocking pause",
    text: "We are currently conducting inventory audit & stock replenishment. Orders resume shortly.",
  },
  {
    id: "holiday",
    label: "🎉 Festive Holiday",
    desc: "Reopens tomorrow",
    text: "Store is closed today in celebration of the festival holiday. We will reopen tomorrow at 09:00 AM IST.",
  },
];

const SHIFT_PRESETS = [
  {
    id: "standard",
    label: "✨ Retail Standard (9:00 AM – 10:00 PM)",
    subtitle: "Applies 9 AM–10 PM to all 7 days",
    build: () => {
      const s = {};
      DAYS_OF_WEEK.forEach(({ key }) => {
        s[key] = { open: "09:00", close: "22:00", enabled: true };
      });
      return s;
    },
  },
  {
    id: "extended",
    label: "🌙 Late Night (10:00 AM – 11:30 PM)",
    subtitle: "Applies 10 AM–11:30 PM to all 7 days",
    build: () => {
      const s = {};
      DAYS_OF_WEEK.forEach(({ key }) => {
        s[key] = { open: "10:00", close: "23:30", enabled: true };
      });
      return s;
    },
  },
  {
    id: "weekend_split",
    label: "📅 Weekdays 9–10 / Weekends 9–11",
    subtitle: "Mon–Fri until 10 PM, Sat–Sun until 11 PM",
    build: () => {
      const s = {};
      DAYS_OF_WEEK.forEach(({ key, isWeekend }) => {
        s[key] = {
          open: "09:00",
          close: isWeekend ? "23:00" : "22:00",
          enabled: true,
        };
      });
      return s;
    },
  },
];

function StoreHours() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [togglingPeak, setTogglingPeak] = useState(false);
  const [togglingOverride, setTogglingOverride] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [hoursVersion, setHoursVersion] = useState(null);

  const [manualOverride, setManualOverride] = useState("auto");
  const [closedMessage, setClosedMessage] = useState("");
  const [isPeakHours, setIsPeakHours] = useState(false);
  const [peakDeliveryText, setPeakDeliveryText] = useState("Same Day Delivery (High Demand)");
  const [normalDeliveryText, setNormalDeliveryText] = useState("Same Day Local Delivery");
  const [peakNoticeMessage, setPeakNoticeMessage] = useState(
    "High order volume in progress. Deliveries may arrive by late evening today."
  );

  const [schedule, setSchedule] = useState(DEFAULT_SCHEDULE);
  const [savedSchedule, setSavedSchedule] = useState(DEFAULT_SCHEDULE);
  const [dayFilter, setDayFilter] = useState("all");
  const [showCustomPeak, setShowCustomPeak] = useState(false);
  const [showCustomClosed, setShowCustomClosed] = useState(false);
  const [hasUnsavedText, setHasUnsavedText] = useState(false);
  const editRevisionRef = useRef(0);
  const editorRef = useRef(null);
  const writeInFlightRef = useRef(false);
  const editorBusy = saving || togglingPeak || togglingOverride;

  // Check if weekly schedule has unsaved changes
  const isScheduleDirty = useMemo(() => {
    return JSON.stringify(schedule) !== JSON.stringify(savedSchedule);
  }, [schedule, savedSchedule]);

  const loadData = async (preserveError = false, background = false) => {
    if (background && writeInFlightRef.current) return;
    const editRevision = editRevisionRef.current;
    try {
      if (!background) setLoading(true);
      if (!preserveError) {
        setError("");
      }
      const data = await getStoreHours();
      if (background && (writeInFlightRef.current || editRevision !== editRevisionRef.current)) return;
      if (data) {
        if (!background) setHasUnsavedText(false);
        setHoursVersion(data.version || data.config?.version || 1);
        setManualOverride(data.manual_override || "auto");
        setClosedMessage(data.closed_message || data.notice_message || "");
        setIsPeakHours(Boolean(data.is_peak_hours));
        setPeakDeliveryText(data.peak_delivery_text || "Same Day Delivery (High Demand)");
        setNormalDeliveryText(data.normal_delivery_text || "Same Day Local Delivery");
        setPeakNoticeMessage(
          data.peak_notice_message ||
            data.peak_notice ||
            "High order volume in progress. Deliveries may arrive by late evening today."
        );

        if (data.schedule) {
          const mergedSchedule = { ...DEFAULT_SCHEDULE };
          DAYS_OF_WEEK.forEach(({ key }) => {
            if (data.schedule[key]) {
              mergedSchedule[key] = {
                open: data.schedule[key].open || "09:00",
                close: data.schedule[key].close || "22:00",
                enabled: data.schedule[key].enabled !== false && data.schedule[key].is_enabled !== false,
              };
            }
          });
          setSchedule(mergedSchedule);
          setSavedSchedule(mergedSchedule);
        }

      }
    } catch (err) {
      setError(
        err.response?.data?.message || "Failed to load store operating hours."
      );
    } finally {
      if (!background) setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  useVisibleRevalidation(
    () => loadData(false, true),
    () => loading || saving || togglingPeak || togglingOverride || isScheduleDirty || hasUnsavedText || showCustomPeak || showCustomClosed
  );

  const showToast = (msg) => {
    setSuccessMsg(msg);
    setTimeout(() => setSuccessMsg(""), 5000);
  };

  // 1-Click Operational Switchboard (Instant Server Sync)
  const handleSelectOverride = async (targetMode) => {
    if (writeInFlightRef.current || targetMode === manualOverride) return;
    writeInFlightRef.current = true;
    const submittedRevision = ++editRevisionRef.current;
    try {
      setTogglingOverride(true);
      setError("");

      const payload = {
        expected_version: hoursVersion,
        manual_override: targetMode,
        closed_message: closedMessage.trim(),
        is_peak_hours: isPeakHours,
        peak_delivery_text: peakDeliveryText.trim(),
        normal_delivery_text: normalDeliveryText.trim(),
        peak_notice_message: peakNoticeMessage.trim(),
        schedule,
      };

      const res = await updateStoreHours(payload);
      if (res) {
        if (res.version) setHoursVersion(res.version);
        setManualOverride(targetMode);
        setSavedSchedule(schedule);
        if (editRevisionRef.current === submittedRevision) setHasUnsavedText(false);

        if (targetMode === "closed") {
          showToast("🔴 Orders PAUSED immediately! Checkout is now blocked for customers.");
        } else if (targetMode === "open") {
          showToast("🟣 Store forced OPEN 24/7! Orders allowed regardless of time.");
        } else {
          showToast("🟢 Automatic Schedule active! Following daily operating hours.");
        }
      }
    } catch (err) {
      if (err.response?.status === 409) {
        setError("Store hours changed elsewhere. Copy any unsaved edits, then reload this page to review the latest settings.");
        return;
      }
      setError(
        err.response?.data?.message || "Failed to switch store operational mode."
      );
    } finally {
      writeInFlightRef.current = false;
      setTogglingOverride(false);
    }
  };

  // 1-Click Peak / Rush Mode Toggle (Instant Server Sync)
  const handleTogglePeakHours = async (forcedState = null, customParams = {}) => {
    if (writeInFlightRef.current) return false;
    writeInFlightRef.current = true;
    const submittedRevision = ++editRevisionRef.current;
    try {
      setTogglingPeak(true);
      setError("");
      const nextState = forcedState !== null ? forcedState : !isPeakHours;
      const res = await togglePeakHours(nextState, {
        expected_version: hoursVersion,
        peak_delivery_text: (customParams.peak_delivery_text || peakDeliveryText).trim(),
        normal_delivery_text: normalDeliveryText.trim(),
        peak_notice_message: (customParams.peak_notice_message || peakNoticeMessage).trim(),
      });

      if (res) {
        if (res.version) setHoursVersion(res.version);
        setIsPeakHours(Boolean(res.is_peak_hours));
        if (editRevisionRef.current === submittedRevision && customParams.peak_delivery_text) {
          setPeakDeliveryText(customParams.peak_delivery_text);
          setPeakNoticeMessage(customParams.peak_notice_message);
        }
        showToast(
          res.is_peak_hours
            ? "⚡ Peak Hours Mode ACTIVATED! Customers now see extended delivery notice."
            : "✅ Peak Hours Mode DEACTIVATED. Standard Same Day Local Delivery restored."
        );
        return true;
      }
    } catch (err) {
      if (err.response?.status === 409) {
        setError("Store hours changed elsewhere. Copy any unsaved edits, then reload this page to review the latest settings.");
        return false;
      }
      setError(
        err.response?.data?.message || "Failed to toggle peak hours mode."
      );
    } finally {
      writeInFlightRef.current = false;
      setTogglingPeak(false);
    }
    return false;
  };

  // 1-Click Rush Preset Selection
  const handleSelectRushPreset = async (preset) => {
    return handleTogglePeakHours(true, {
      peak_delivery_text: preset.deliveryText,
      peak_notice_message: preset.notice,
    });
  };

  // 1-Click Closed Notice Preset Selection
  const handleSelectClosedPreset = async (preset) => {
    if (writeInFlightRef.current) return;
    if (manualOverride === "closed") {
      writeInFlightRef.current = true;
      const submittedRevision = ++editRevisionRef.current;
      setTogglingOverride(true);
      try {
        setError("");
        const res = await updateStoreHours({
          expected_version: hoursVersion,
          manual_override: "closed",
          closed_message: preset.text,
          is_peak_hours: isPeakHours,
          peak_delivery_text: peakDeliveryText.trim(),
          normal_delivery_text: normalDeliveryText.trim(),
          peak_notice_message: peakNoticeMessage.trim(),
          schedule,
        });
        if (res) {
          if (res.version) setHoursVersion(res.version);
          if (editRevisionRef.current === submittedRevision) setClosedMessage(preset.text);
          showToast(`Applied notice: "${preset.label}"`);
        }
      } catch (err) {
        if (err.response?.status === 409) {
          setError("Store hours changed elsewhere. Copy any unsaved edits, then reload this page to review the latest settings.");
          return;
        }
        setError(err.response?.data?.message || "Failed to update closed message.");
      } finally {
        writeInFlightRef.current = false;
        setTogglingOverride(false);
      }
    } else {
      editRevisionRef.current += 1;
      setClosedMessage(preset.text);
      setHasUnsavedText(true);
      showToast(`Selected "${preset.label}" notice.`);
    }
  };

  // Schedule Manipulation
  const handleScheduleChange = (day, field, value) => {
    setSchedule((prev) => ({
      ...prev,
      [day]: {
        ...prev[day],
        [field]: value,
      },
    }));
  };

  const handleApplyAllDays = (sourceDay) => {
    const template = schedule[sourceDay];
    setSchedule((prev) => {
      const next = { ...prev };
      DAYS_OF_WEEK.forEach(({ key }) => {
        next[key] = { ...template };
      });
      return next;
    });
    showToast(`Copied ${sourceDay.toUpperCase()} hours to all 7 days.`);
  };

  const handleApplyShiftPreset = (preset) => {
    const updated = preset.build();
    setSchedule(updated);
    showToast(`Applied preset: ${preset.label}`);
  };

  const handleDiscardSchedule = () => {
    setSchedule(savedSchedule);
    showToast("Schedule changes discarded.");
  };

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    if (writeInFlightRef.current) return;
    writeInFlightRef.current = true;
    const submittedRevision = ++editRevisionRef.current;
    try {
      setSaving(true);
      setError("");

      const payload = {
        expected_version: hoursVersion,
        manual_override: manualOverride,
        closed_message: closedMessage.trim(),
        is_peak_hours: isPeakHours,
        peak_delivery_text: peakDeliveryText.trim(),
        normal_delivery_text: normalDeliveryText.trim(),
        peak_notice_message: peakNoticeMessage.trim(),
        schedule,
      };

      const res = await updateStoreHours(payload);
      if (res) {
        if (res.version) setHoursVersion(res.version);
        setSavedSchedule(schedule);
        if (editRevisionRef.current === submittedRevision) setHasUnsavedText(false);
        showToast(res.message || "Store operating hours updated successfully!");
      }
    } catch (err) {
      if (err.response?.status === 409) {
        setError("Store hours changed elsewhere. Copy any unsaved edits, then reload this page to review the latest settings.");
        return;
      }
      setError(
        err.response?.data?.message ||
          "Failed to save changes. Please try again."
      );
    } finally {
      writeInFlightRef.current = false;
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <div className="flex items-center gap-3 text-xs font-semibold text-gray-500">
          <LoadingSpinner size={16} />
          Loading store operating hours...
        </div>
      </div>
    );
  }

  return (
    <div ref={editorRef} onChangeCapture={(event) => { editRevisionRef.current += 1; if (event.target.matches('textarea, input[type="text"]')) setHasUnsavedText(true); }} onClickCapture={() => { editRevisionRef.current += 1; }} className="space-y-5 pb-24 max-w-5xl">
      {/* 1. Page Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-gray-900 tracking-tight">
            Store Operating Hours
          </h1>
          <p className="mt-0.5 text-xs sm:text-sm text-gray-500">
            Control order acceptance, weekly schedules, and rush delivery settings.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          {isScheduleDirty && (
            <button
              type="button"
              onClick={handleSave}
              disabled={editorBusy}
              className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-500 transition active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {saving ? <LoadingSpinner size={13} /> : <Save size={13} />}
              <span>{saving ? "Saving..." : "Save"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Notifications */}
      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-xs font-medium text-red-700">
          <div className="flex items-center gap-2.5">
            <AlertCircle size={16} className="shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError("")}
            className="text-xs font-bold text-red-600 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {successMsg && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-medium text-emerald-800 animate-in fade-in duration-200">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
            <span className="font-semibold">{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg("")}
            className="text-xs font-bold text-emerald-700 hover:underline cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2. Store Availability Mode (Mutually Exclusive: exactly one active) */}
      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-gray-900">Store Availability Mode</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Choose how store order acceptance is currently governed.
            </p>
          </div>
          {togglingOverride && (
            <span className="flex items-center gap-1 text-xs font-bold text-emerald-600">
              <LoadingSpinner size={12} />
              Syncing...
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {/* Auto Schedule */}
          <button
            type="button"
            disabled={editorBusy}
            onClick={() => handleSelectOverride("auto")}
            className={`flex flex-col justify-between rounded-xl border p-4 text-left transition active:scale-[0.99] cursor-pointer ${
              manualOverride === "auto"
                ? "border-emerald-500 bg-emerald-50/70 ring-2 ring-emerald-500/20 shadow-xs"
                : "border-gray-200 bg-white hover:border-gray-300 hover:bg-gray-50/50"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Automatic Schedule
              </span>
              {manualOverride === "auto" && (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-black text-emerald-800">
                  ACTIVE
                </span>
              )}
            </div>
            <p className="mt-2 text-xs text-gray-500 leading-relaxed">
              Follows the weekly schedule below (e.g. 9:00 AM – 10:00 PM IST).
            </p>
          </button>

          {/* Pause Store Orders */}
          <button
            type="button"
            disabled={editorBusy}
            onClick={() => handleSelectOverride("closed")}
            className={`flex flex-col justify-between rounded-xl border p-4 text-left transition active:scale-[0.99] cursor-pointer ${
              manualOverride === "closed"
                ? "border-red-500 bg-red-50/70 ring-2 ring-red-500/20 shadow-xs"
                : "border-gray-200 bg-white hover:border-red-300 hover:bg-red-50/20"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-red-500" />
                Pause Store Orders
              </span>
              {manualOverride === "closed" && (
                <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-black text-red-800">
                  PAUSED
                </span>
              )}
            </div>
            <p className="mt-2 text-xs text-gray-500 leading-relaxed">
              Instantly blocks checkout for rain, stocktake, or emergencies.
            </p>
          </button>

          {/* Force Open 24/7 */}
          <button
            type="button"
            disabled={editorBusy}
            onClick={() => handleSelectOverride("open")}
            className={`flex flex-col justify-between rounded-xl border p-4 text-left transition active:scale-[0.99] cursor-pointer ${
              manualOverride === "open"
                ? "border-purple-500 bg-purple-50/70 ring-2 ring-purple-500/20 shadow-xs"
                : "border-gray-200 bg-white hover:border-purple-300 hover:bg-purple-50/20"
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-gray-900 flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-purple-500" />
                Force Open 24/7
              </span>
              {manualOverride === "open" && (
                <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-black text-purple-800">
                  FORCED OPEN
                </span>
              )}
            </div>
            <p className="mt-2 text-xs text-gray-500 leading-relaxed">
              Bypasses schedule for festival rushes and late-night sales.
            </p>
          </button>
        </div>
      </div>

      {/* 3. Delivery Rush / Surge Modifier (Independent Toggle) */}
      <div
        className={`rounded-2xl border p-5 shadow-xs transition-all ${
          isPeakHours
            ? "border-amber-300 bg-gradient-to-br from-amber-50/60 via-white to-orange-50/20 ring-1 ring-amber-300/50"
            : "border-gray-200 bg-white"
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition ${
                isPeakHours
                  ? "bg-amber-500 text-white shadow-xs"
                  : "bg-gray-100 text-gray-500"
              }`}
            >
              <Zap size={18} className={isPeakHours ? "fill-current" : ""} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-gray-900">
                  Delivery Rush / Surge Mode
                </h2>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-black uppercase ${
                    isPeakHours
                      ? "bg-amber-100 text-amber-950 border border-amber-300"
                      : "bg-emerald-50 text-emerald-800 border border-emerald-200"
                  }`}
                >
                  {isPeakHours ? "⚡ Rush Mode ACTIVE" : "Normal Speed (Same Day Local Delivery)"}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-gray-500">
                Independent modifier: extends delivery window and alerts customers without closing the store.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={editorBusy}
            onClick={() => handleTogglePeakHours()}
            className={`flex items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold transition active:scale-95 shrink-0 cursor-pointer ${
              isPeakHours
                ? "bg-amber-600 text-white hover:bg-amber-700 shadow-xs"
                : "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 shadow-2xs"
            }`}
          >
            {togglingPeak ? (
              <LoadingSpinner size={13} />
            ) : (
              <Zap size={13} className={isPeakHours ? "fill-current" : ""} />
            )}
            {togglingPeak ? "Updating..." : isPeakHours ? "Turn OFF Rush Mode" : "⚡ Turn ON Rush Mode"}
          </button>
        </div>

        {/* Quick Scenario Chips */}
        <div className="mt-4 pt-3.5 border-t border-gray-100">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-bold text-gray-600">
              Quick Rush Scenarios (1-Click):
            </span>
            <button
              type="button"
              onClick={() => setShowCustomPeak(!showCustomPeak)}
              className="text-[11px] font-bold text-amber-800 hover:underline cursor-pointer"
            >
              {showCustomPeak ? "Hide Custom Text" : "✏️ Custom Wording"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {RUSH_PRESETS.map((preset) => {
              const isCurrent =
                isPeakHours &&
                peakDeliveryText === preset.deliveryText &&
                peakNoticeMessage === preset.notice;

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectRushPreset(preset)}
                  disabled={editorBusy}
                  className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition active:scale-95 cursor-pointer ${
                    isCurrent
                      ? "border-amber-500 bg-amber-500 text-white shadow-2xs"
                      : "border-gray-200 bg-white text-gray-700 hover:border-amber-300 hover:bg-amber-50/30"
                  }`}
                >
                  <span>{preset.label}</span>
                  <span
                    className={`rounded-md px-1.5 py-0.2 text-[10px] ${
                      isCurrent
                        ? "bg-white/20 text-white font-extrabold"
                        : "bg-gray-100 text-gray-500"
                    }`}
                  >
                    {preset.tag}
                  </span>
                </button>
              );
            })}
          </div>

          {showCustomPeak && (
            <div className="mt-3.5 grid grid-cols-1 gap-3 pt-3 border-t border-gray-100 sm:grid-cols-2 animate-in fade-in duration-150">
              <div>
                <label className="block text-[11px] font-bold text-gray-700 mb-1">
                  Peak Delivery Time Label
                </label>
                <input
                  type="text"
                  value={peakDeliveryText}
                  onChange={(e) => setPeakDeliveryText(e.target.value)}
                  placeholder="Delivery in 2–3 hours"
                  className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-900 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-gray-700 mb-1">
                  Normal Delivery Time Label
                </label>
                <input
                  type="text"
                  value={normalDeliveryText}
                  onChange={(e) => setNormalDeliveryText(e.target.value)}
                  placeholder="Same Day Local Delivery"
                  className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-900 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-gray-700 mb-1">
                  Customer Notice Message (Banner across Cart & Checkout)
                </label>
                <input
                  type="text"
                  value={peakNoticeMessage}
                  onChange={(e) => setPeakNoticeMessage(e.target.value)}
                  placeholder="High order volume in progress. Deliveries may take 2–3 hours today."
                  className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-900 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 4. Weekly Operating Schedule */}
      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-4">
          <div>
            <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
              <Calendar size={16} className="text-gray-500" />
              Weekly Operating Schedule
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Set standard daily shift hours (IST 24-hour time).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-gray-400 mr-1">Presets:</span>
            {SHIFT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleApplyShiftPreset(preset)}
                className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-100 hover:border-gray-300 transition cursor-pointer"
              >
                {preset.label.replace(/^[^\w\s]+\s*/, "")}
              </button>
            ))}
            <button
              type="button"
              onClick={() => handleApplyAllDays("monday")}
              className="rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-100 hover:border-gray-300 transition cursor-pointer"
            >
              Copy Mon to All
            </button>
          </div>
        </div>

        {/* 7-day clean schedule rows */}
        <div className="divide-y divide-gray-100 rounded-xl border border-gray-100 overflow-hidden">
          {DAYS_OF_WEEK.map(({ key, label, isWeekend }) => {
            const dayConfig = schedule[key] || {
              open: "09:00",
              close: "22:00",
              enabled: true,
            };

            return (
              <div
                key={key}
                className={`flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-center sm:justify-between transition ${
                  dayConfig.enabled ? "bg-white" : "bg-gray-50/70"
                }`}
              >
                <div className="flex items-center gap-3 min-w-[150px]">
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      type="checkbox"
                      checked={dayConfig.enabled}
                      onChange={(e) =>
                        handleScheduleChange(key, "enabled", e.target.checked)
                      }
                      className="peer sr-only"
                    />
                    <div className="peer h-5 w-9 rounded-full bg-gray-200 after:absolute after:top-[2px] after:left-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-emerald-600 peer-checked:after:translate-x-full peer-focus:outline-none" />
                  </label>
                  <span className="text-xs font-bold text-gray-900">{label}</span>
                  {isWeekend && (
                    <span className="rounded-md bg-gray-100 px-1.5 py-0.2 text-[10px] font-semibold text-gray-500">
                      Weekend
                    </span>
                  )}
                </div>

                {dayConfig.enabled ? (
                  <div className="flex items-center gap-2 text-xs">
                    <input
                      type="time"
                      value={dayConfig.open}
                      onChange={(e) =>
                        handleScheduleChange(key, "open", e.target.value)
                      }
                      className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-gray-800 shadow-2xs focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    <span className="text-gray-400 font-medium">to</span>
                    <input
                      type="time"
                      value={dayConfig.close}
                      onChange={(e) =>
                        handleScheduleChange(key, "close", e.target.value)
                      }
                      className="rounded-lg border border-gray-200 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-gray-800 shadow-2xs focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    {dayConfig.open > dayConfig.close && (
                      <span className="rounded-md bg-purple-50 px-2 py-0.5 text-[10px] font-bold text-purple-700">
                        🌙 Overnight (+1 Day)
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-xs font-medium text-gray-400">
                    Closed all day (No orders accepted)
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 5. Closed Store Notice */}
      <div className="rounded-2xl border border-gray-200 bg-white p-5 shadow-xs">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between mb-3">
          <div>
            <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
              <MessageSquare size={16} className="text-gray-500" />
              Closed Store Notice
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Message shown to customers when the store is outside operating hours or paused.
            </p>
          </div>
        </div>

        {/* Quick preset chips */}
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          {CLOSED_PRESETS.map((preset) => {
            const isSelected = closedMessage.trim() === preset.text.trim();
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectClosedPreset(preset)}
                disabled={editorBusy}
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition active:scale-95 cursor-pointer ${
                  isSelected
                    ? "border-emerald-500 bg-emerald-50 text-emerald-800 font-bold"
                    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <input
          type="text"
          value={closedMessage}
          onChange={(e) => setClosedMessage(e.target.value)}
          placeholder="e.g. Our store is currently closed for new orders. We operate daily from 9:00 AM to 10:00 PM IST."
          className="w-full rounded-xl border border-gray-200 p-2.5 text-xs text-gray-900 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
        />
      </div>

      {/* 6. Floating Action Dock for Unsaved Changes */}
      {isScheduleDirty && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-[92%] max-w-md animate-in slide-in-from-bottom duration-200">
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-gray-900 p-3.5 text-white shadow-2xl ring-1 ring-white/10">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle size={16} className="text-amber-400 shrink-0" />
              <span className="text-xs font-bold truncate">Unsaved schedule changes</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDiscardSchedule}
                className="rounded-xl border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-bold text-gray-300 hover:text-white transition cursor-pointer"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={editorBusy}
                className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-500 transition active:scale-95 cursor-pointer disabled:opacity-50"
              >
                {saving ? <LoadingSpinner size={12} /> : <Save size={12} />}
                <span>{saving ? "Saving..." : "Save"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default StoreHours;
