import { Lock } from 'lucide-react';

// Einheitliches Pro-Siegel fuer gesperrte Funktionen (ueberall gleich).
export default function ProBadge({ className = '' }) {
  return (
    <span className={`pro-lock-badge${className ? ` ${className}` : ''}`}>
      <Lock size={10} strokeWidth={2.6} /> PRO
    </span>
  );
}
