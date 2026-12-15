import { useEffect, useState } from 'react';
import { Ban, ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { useModerationStore } from '../store/moderationStore';
import { useTaskStore } from '../store/taskStore';
import { hasAiConsent, revokeAiConsent } from '../lib/aiConsent';

// Zeilen für die Profil-Karte „Privatsphäre": blockierte Nutzer verwalten
// (Blockierung aufheben) und die Einwilligung zur KI-Verarbeitung widerrufen.
// Wird innerhalb einer .pv2-card gerendert.
export default function PrivacySafetyCard() {
  const addToast = useTaskStore((s) => s.addToast);
  const blocked = useModerationStore((s) => s.blocked);
  const loaded = useModerationStore((s) => s.loaded);
  const loadBlocks = useModerationStore((s) => s.loadBlocks);
  const unblockUser = useModerationStore((s) => s.unblockUser);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [aiConsent, setAiConsent] = useState(hasAiConsent());

  // Direkt laden, damit die Anzahl schon in der Zeile steht.
  useEffect(() => {
    if (!loaded) loadBlocks();
  }, [loaded, loadBlocks]);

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
    <>
      <button className="pv2-row" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <div className="pv2-row-icon" style={{ background: 'rgba(255,59,48,0.1)', color: '#FF3B30' }}><Ban size={16} /></div>
        <div className="pv2-row-body">
          <span className="pv2-row-title">Blockierte Nutzer</span>
          <span className="pv2-row-sub">
            {!loaded ? 'Wird geladen…' : blocked.length === 0 ? 'Niemand blockiert' : `${blocked.length} blockiert – tippen zum Verwalten`}
          </span>
        </div>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>

      {open && (
        <div className="mod-blocked-list">
          {loaded && blocked.length === 0 && (
            <div className="pv2-row-sub mod-blocked-empty">
              Du hast niemanden blockiert. Im Gruppenchat kannst du über das Fähnchen an
              einer Nachricht Inhalte melden oder Nutzer blockieren.
            </div>
          )}
          {blocked.map((u) => (
            <div key={u.id} className="mod-blocked-row">
              <span className="mod-blocked-name">{u.name || 'Unbekannter Nutzer'}</span>
              <button type="button" disabled={busyId === u.id} onClick={() => handleUnblock(u)}>
                {busyId === u.id ? '…' : 'Blockierung aufheben'}
              </button>
            </div>
          ))}
        </div>
      )}

      {aiConsent && (
        <button className="pv2-row" onClick={handleRevokeAi}>
          <div className="pv2-row-icon" style={{ background: 'rgba(0,122,255,0.1)', color: '#007AFF' }}><Sparkles size={16} /></div>
          <div className="pv2-row-body">
            <span className="pv2-row-title">KI-Einwilligung widerrufen</span>
            <span className="pv2-row-sub">Eingaben werden dann nicht mehr an Mistral AI gesendet</span>
          </div>
          <ChevronRight size={16} />
        </button>
      )}
    </>
  );
}
