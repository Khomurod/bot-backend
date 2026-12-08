import React, { useCallback, useEffect, useState } from "react";
import * as api from "../../api";
import PageFailure from "../../components/PageFailure";
import { Banner } from "./fields";
import StatusCard from "./recruiterAssistant/StatusCard";
import OwnerCard from "./recruiterAssistant/OwnerCard";
import CredentialsCard from "./recruiterAssistant/CredentialsCard";
import SourcesCard from "./recruiterAssistant/SourcesCard";
import RulesCard from "./recruiterAssistant/RulesCard";
import HoursCard from "./recruiterAssistant/HoursCard";
import RecentCard from "./recruiterAssistant/RecentCard";
import ChatCard from "./recruiterAssistant/ChatCard";
import ContactsCard from "./recruiterAssistant/ContactsCard";
import LessonsCard from "./recruiterAssistant/LessonsCard";
import ModelStatsCard from "./recruiterAssistant/ModelStatsCard";
import HiringCard from "./recruiterAssistant/HiringCard";

/**
 * Settings → Recruiter Assistant. docs/architecture/recruiter-assistant.md.
 *
 * The owner's own Telegram account, talking to third-party recruiters. In
 * stage 1 it only reads and drafts ("Shadow"): every draft goes to the owner
 * in the Wenze bot, and nothing is sent to anybody else.
 *
 * Super administrators only (the server refuses everyone else). Credentials
 * are typed in and never shown again. The mode cannot leave Off until the
 * owner was reached, the credentials, rules and chats are saved — the server
 * says what is missing and the Shadow button stays disabled until then.
 *
 * A failed read shows the failure and a retry, never a form drawn from defaults.
 */
export default function RecruiterAssistantTab() {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const load = useCallback(async () => {
    setLoading(true); setLoadError(null);
    try {
      const data = await api.getRecruiterAssistant();
      if (!data?.settings) throw new Error("The server did not send the Recruiter Assistant settings.");
      setView(data);
    } catch (err) {
      setView(null);
      setLoadError(err);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn) => {
    setBusy(true); setMessage(null);
    try { await fn(); } catch (err) { setMessage({ type: "error", text: err.message }); } finally { setBusy(false); }
  };

  const save = (patch, done) => run(async () => {
    setView(await api.updateRecruiterAssistant(patch));
    setMessage({ type: "success", text: done });
  });

  /** @returns {Promise<boolean>} whether it was saved, so the card can empty its fields. */
  const saveCredentials = async (payload, done) => {
    let saved = false;
    await run(async () => {
      setView(await api.saveRecruiterAssistantCredentials(payload));
      setMessage({ type: "success", text: done });
      saved = true;
    });
    return saved;
  };

  const clearCredentials = () => run(async () => {
    setView(await api.clearRecruiterAssistantCredentials());
    setMessage({ type: "success", text: "The credentials were removed and the assistant is off." });
  });

  const refreshFolders = () => run(async () => {
    const out = await api.refreshRecruiterAssistantTelegram();
    if (out.settings) setView(out);
    const words = {
      started: "Reading your Telegram folders. Press Refresh on the page in a minute to see them.",
      asked: "The running assistant reads your folders within a minute.",
      busy: "Already reading your folders. Try again in a minute.",
    };
    setMessage({ type: "success", text: words[out.outcome] || "Asked." });
  });

  const removeLesson = (id) => run(async () => {
    setView(await api.removeRecruiterAssistantLesson(id));
    setMessage({ type: "success", text: `Lesson #${id} removed.` });
  });

  const testMessage = () => run(async () => {
    const out = await api.sendRecruiterAssistantTestMessage();
    if (out.ok) {
      if (out.settings) setView(out);
      setMessage({ type: "success", text: "The test message arrived." });
    } else {
      setMessage({ type: "error", text: out.message || "The test message could not be sent." });
    }
  });

  if (loading) return <div className="loading"><div className="spinner"></div> Loading…</div>;
  if (!view) return <PageFailure error={loadError} where="Recruiter Assistant settings" onRetry={load} />;

  const props = { view, settings: view.settings, busy, save };
  return (
    <div>
      <p style={{ color: "var(--text-muted)", marginTop: 0 }}>
        Your own Telegram account, talking to third-party recruiters. It reads the recruiter groups and your chats
        with recruiters, decides with Claude what you would answer, and checks every draft against hard rules
        (no money above your fee limit, no CPM above your limit, no card numbers, SSNs or links). In{" "}
        <strong>Shadow</strong> every draft comes to you in the Wenze bot and nothing is sent; in{" "}
        <strong>Ask me first</strong> a draft is sent only after you press ✅ under it.
        Send <code>/recruiter</code> to the Wenze bot to see its status or pause it.
      </p>
      <Banner message={message} />
      <StatusCard {...props} />
      <ChatCard onApplied={setView} />
      <LessonsCard view={view} busy={busy} onRemove={removeLesson} />
      <OwnerCard {...props} onTest={testMessage} />
      <CredentialsCard {...props} onSave={saveCredentials} onClear={clearCredentials} />
      <SourcesCard {...props} onRefreshFolders={refreshFolders} />
      <ContactsCard {...props} />
      <HiringCard {...props} />
      <RulesCard {...props} />
      <HoursCard {...props} />
      <ModelStatsCard view={view} />
      <RecentCard view={view} onRefresh={load} busy={busy} />
    </div>
  );
}
