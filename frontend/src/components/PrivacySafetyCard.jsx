import { useEffect, useState } from 'react';
import { Ban, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { useModerationStore } from '../store/moderationStore';
import { useTaskStore } from '../store/taskStore';
import { hasAiConsent, revokeAiConsent } from '../lib/aiConsent';

// Profil-Karte „Privatsphäre & Sicherheit": blockierte Nutzer verwalten und
// die Einwilligung zur KI-Verarbeitung widerrufen.
export default function PrivacySafetyCard() {
  const addToast = useTaskStore((s) => s.addToast);
  const blocked = useModerationStore((s) => s.blocked);
  const loaded = useModerationStore((s) => s.loaded);
  const loadBlocks = useModerationStore((s) => s.loadBlocks);
  const unblockUser = useModerationStore((s) => s.unblockUser);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [aiConsent, setAiConsent] = useState(hasAiConsent());

  useEffect(() => {
    if (open && !loaded) loadBlocks();
  }, [open, loaded, loadBlocks]);

  const handleUnblock = async (u) => {
    setBusyId(u.id);
    try {
      await unblockUser(u.id);
      addToast(`Blockierung von ${u.name || 'Nutzer'} aufgehoben`);
    } catch (err) {
      addToast(err?.message || 'Aufheben fehlgeschlagen', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeAi = () => {
    revokeAiConsent();
    setAiConsent(false);
    addToast('KI-Einwilligung widerrufen. Du wirst vor der nächsten KI-Nutzung erneut gefragt.');
  };

  return (
    <div className="profile-section-card">
      <button className="profile-action-row" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <div className="profile-action-left">
          <div className="profile-action-icon" style={{ background: 'rgba(255,59,48,0.1)', color: '#FF3B30' }}>
            <Ban size={18} />
          </div>
          <div>
            <div className="profile-action-title">Blockierte Nutzer</div>
            <div className="profile-action-subtitle">
              {loaded ? `${blocked.length} blockiert` : 'Blockierungen verwalten'}
            </div>
          </div>
        </div>
        {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
      </button>

      {open && (
        <div className="mod-blocked-list">
          {!loaded && <div className="profile-action-subtitle">Wird geladen…</div>}
          {loaded && blocked.length === 0 && (
            <div className="profile-action-subtitle">
              Du hast niemanden blockiert. Im Gruppenchat kannst du über das Fähnchen an
              einer Nachricht Inhalte melden oder Nutzer blockieren.
            </div>
          )}
          {blocked.map((u) => (
            <div key={u.id} className="mod-blocked-row">
              <span className="mod-blocked-name">{u.name || 'Unbekannter Nutzer'}</span>
              <button type="button" disabled={busyId === u.id} onClick={() => handleUnblock(u)}>
                {busyId === u.id ? '…' : 'Aufheben'}
              </button>
            </div>
          ))}
        </div>
      )}

      {aiConsent && (
        <button className="profile-action-row" onClick={handleRevokeAi}>
          <div className="profile-action-left">
            <div className="profile-action-icon" style={{ background: 'rgba(0,122,255,0.1)', color: '#007AFF' }}>
              <Sparkles size={18} />
            </div>
            <div>
              <div className="profile-action-title">KI-Einwilligung widerrufen</div>
              <div className="profile-action-subtitle">Eingaben werden dann nicht mehr an Mistral AI gesendet</div>
            </div>
          </div>
          <ChevronRight size={18} />
        </button>
      )}
    </div>
  );
}
