import { Eye, EyeOff } from 'lucide-react';
import '../styles/auth.css';

// Auge-Button im Passwortfeld: Passwort sichtbar machen / verbergen.
// onMouseDown verhindert, dass das Feld beim Klick den Fokus verliert.
export default function PwToggle({ shown, onToggle }) {
  return (
    <button
      type="button"
      className="bq-pw-toggle"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
      aria-label={shown ? 'Passwort verbergen' : 'Passwort anzeigen'}
      aria-pressed={shown}
    >
      {shown ? <EyeOff size={18} /> : <Eye size={18} />}
    </button>
  );
}
