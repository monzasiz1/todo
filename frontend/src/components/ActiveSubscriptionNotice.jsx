import { motion } from 'framer-motion';
import { BadgeCheck, Check } from 'lucide-react';

// Hinweis in der iOS-App, wenn das Konto bereits ein Abo hat, das außerhalb
// der App abgeschlossen wurde. Bewusst ohne Link/Verweis auf externe
// Kauf- oder Verwaltungsseiten (App Store Guideline 3.1.1).
export default function ActiveSubscriptionNotice({ planId, compact = false }) {
  const planLabel = planId === 'team' ? 'Team' : 'Pro';

  return (
    <motion.aside
      className={`active-sub-notice${compact ? ' compact' : ''}`}
      role="status"
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 380, damping: 30 }}
    >
      <span className="active-sub-notice-glow" aria-hidden="true" />
      <div className="active-sub-notice-head">
        <span className="active-sub-notice-icon" aria-hidden="true">
          <BadgeCheck size={22} strokeWidth={2.2} />
        </span>
        <div className="active-sub-notice-titles">
          <span className="active-sub-notice-kicker">Abo aktiv</span>
          <strong>Du nutzt bereits BeeQu {planLabel}</strong>
        </div>
        <span className="active-sub-notice-badge">{planLabel}</span>
      </div>
      <p className="active-sub-notice-text">
        Dein Abo ist mit deinem Konto verknüpft und gilt automatisch auch hier in der App.
        Ein zweites Abo ist nicht nötig.
      </p>
      <ul className="active-sub-notice-list">
        <li><Check size={13} strokeWidth={3} /> Alle {planLabel}-Funktionen freigeschaltet</li>
        <li><Check size={13} strokeWidth={3} /> Keine doppelte Abbuchung</li>
      </ul>
    </motion.aside>
  );
}
