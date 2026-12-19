import { BarChart3, Plus, X } from 'lucide-react';

const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' };
const subRowStyle = { ...rowStyle, fontSize: '0.9em', color: 'var(--text-secondary)' };
const MAX_OPTIONS = 20;

/**
 * Einstellungen der "Umfrage zum Termin" (wie bei WhatsApp) fuer die
 * Formulare Erstellen/Bearbeiten. value = { enabled, question, multi,
 * allow_add, options? } – options nur beim Erstellen (withOptions), danach
 * werden Antworten direkt in der Umfrage-Karte verwaltet.
 */
export default function EventPollSettingsFields({ value, onChange, withOptions = false }) {
  const v = value || {};
  const set = (patch) => onChange({ ...v, ...patch });
  const options = Array.isArray(v.options) ? v.options : [];

  const setOption = (i, label) => set({ options: options.map((o, idx) => (idx === i ? label : o)) });
  const removeOption = (i) => set({ options: options.filter((_, idx) => idx !== i) });
  const addOption = () => { if (options.length < MAX_OPTIONS) set({ options: [...options, ''] }); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <label style={rowStyle}>
        <BarChart3 size={14} style={{ color: '#5856D6' }} />
        <span style={{ flex: 1 }}>Umfrage (z. B. „Was essen wir?“) aktivieren</span>
        <button
          type="button"
          role="switch"
          aria-checked={v.enabled === true}
          className={`manual-task-allday-btn${v.enabled ? ' on' : ''}`}
          onClick={() => set({
            enabled: !v.enabled,
            // Beim ersten Einschalten zwei leere Antworten vorbereiten
            ...(withOptions && !v.enabled && options.length === 0 ? { options: ['', ''] } : {}),
          })}
        />
      </label>

      {v.enabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingLeft: 22 }}>
          <input
            type="text"
            className="task-edit-input"
            value={v.question || ''}
            maxLength={200}
            placeholder="Frage, z. B. Was essen wir?"
            aria-label="Frage der Umfrage"
            onChange={(e) => set({ question: e.target.value })}
          />

          {withOptions && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {options.map((o, i) => (
                <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="text"
                    className="task-edit-input"
                    value={o}
                    maxLength={120}
                    placeholder={`Antwort ${i + 1}`}
                    aria-label={`Antwort ${i + 1}`}
                    onChange={(e) => setOption(i, e.target.value)}
                    style={{ flex: 1 }}
                  />
                  <button type="button" className="ga-icon-btn" aria-label="Antwort entfernen" title="Antwort entfernen"
                    onClick={() => removeOption(i)}>
                    <X size={14} />
                  </button>
                </div>
              ))}
              {options.length < MAX_OPTIONS && (
                <button type="button" onClick={addOption}
                  style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 4,
                    background: 'none', border: 'none', padding: '2px 0', cursor: 'pointer',
                    color: '#5856D6', fontWeight: 600, fontSize: '0.9em' }}>
                  <Plus size={14} /> Antwort hinzufügen
                </button>
              )}
            </div>
          )}

          <label style={subRowStyle}>
            <span style={{ flex: 1 }}>Mehrere Antworten erlauben</span>
            <button
              type="button"
              role="switch"
              aria-checked={v.multi === true}
              className={`manual-task-allday-btn${v.multi ? ' on' : ''}`}
              onClick={() => set({ multi: !v.multi })}
            />
          </label>
          <label style={subRowStyle}>
            <span style={{ flex: 1 }}>Teilnehmer dürfen Antworten ergänzen</span>
            <button
              type="button"
              role="switch"
              aria-checked={v.allow_add !== false}
              className={`manual-task-allday-btn${v.allow_add !== false ? ' on' : ''}`}
              onClick={() => set({ allow_add: v.allow_add === false })}
            />
          </label>
        </div>
      )}
    </div>
  );
}
