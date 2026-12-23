import { useLayoutEffect, useRef, useState } from "react";
import type { Invoke, Site } from "./index";
import { t } from "@zicode/studio-sdk";
type Mode = "off" | "check" | "pull" | "both";
type Settings = { mode: Mode; minutes: number };
type ReceiptEvent = { root: string; message: string; persistent: boolean };

function readReceiptMessage(root: string): string {
  try {
    const stored = JSON.parse(localStorage.getItem("studio.blog.receipt:" + root) ?? "null")?.message;
    return typeof stored === "string" ? stored : "";
  } catch {
    return "";
  }
}
export function ScheduledSync({
  root,
  local = false,
  blocked,
  invoke,
  refresh,
}: {
  root: string;
  local?: boolean;
  blocked: boolean;
  invoke: Invoke;
  refresh: (site: Site) => unknown;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const temporaryMessage = useRef<string | null>(null);
  const load = async () => {
    if (saving) return;
    setSaving(true);
    setSettings(null);
    setError("");
    try {
      const sites = await invoke<(Settings & { root: string })[]>({ action: "listSchedules" });
      setSettings(sites.find((site) => site.root === root) ?? { mode: "off", minutes: 30 });
      setMessage(temporaryMessage.current ?? readReceiptMessage(root));
    } catch {
      setError(t("Could not load sync settings."));
    } finally {
      setSaving(false);
    }
  };
  const configure = async (next: Settings) => {
    setSaving(true);
    try {
      await invoke({
        action: "configureSchedule",
        site: root,
        text: JSON.stringify({ mode: next.mode, minutes: next.minutes }),
      });
      setSettings(next);
      window.dispatchEvent(new Event("studio:blog-schedule-changed"));
    } catch {
      setSettings(null);
      setError(t("Could not save sync settings."));
    } finally {
      setSaving(false);
    }
  };
  useLayoutEffect(() => {
    const before = (e: Event) => {
      if ((e as CustomEvent).detail === root && blocked) e.preventDefault();
    };
    const synced = (e: Event) => {
      const detail = (e as CustomEvent<{ root: string; site: Site }>).detail;
      if (detail?.root === root && detail.site?.root === root && !blocked) void refresh(detail.site);
    };
    const receipt = (e: Event) => {
      const { detail } = e as CustomEvent<ReceiptEvent>;
      if (detail?.root !== root) return;
      temporaryMessage.current = detail.persistent ? null : detail.message;
      setMessage(detail.message);
    };
    window.addEventListener("studio:blog-before-sync", before);
    window.addEventListener("studio:blog-synced", synced);
    window.addEventListener("studio:blog-receipt", receipt);
    return () => {
      window.removeEventListener("studio:blog-before-sync", before);
      window.removeEventListener("studio:blog-synced", synced);
      window.removeEventListener("studio:blog-receipt", receipt);
    };
  }, [root, blocked, refresh]);
  return (
    <details
      className="blog-sync"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary>{t(local ? "Scheduled local sync" : "Scheduled GitHub sync")}</summary>
      {saving && !settings && <p role="status">{t("Loading…")}</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button type="button" className="ui-button" onClick={() => void load()}>
            {t("Retry loading sync settings")}
          </button>
        </>
      )}
      {settings && (
        <>
          <label>
            {t("Sync mode")}{" "}
            <select
              disabled={saving}
              value={settings.mode}
              onChange={(e) => void configure({ ...settings, mode: e.target.value as Mode })}
            >
              <option value="off">{t("Off")}</option>
              <option value="check">{t("Check changes")}</option>
              <option value="pull">{t("Fast-forward clean workspace")}</option>
              <option value="both">{t("Fast-forward and remind me to review and push manually")}</option>
            </select>
          </label>
          <label>
            {t("Interval (minutes)")}{" "}
            <select
              disabled={saving}
              value={settings.minutes}
              onChange={(e) => void configure({ ...settings, minutes: Number(e.target.value) })}
            >
              {[5, 15, 30, 60, 240].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </details>
  );
}
