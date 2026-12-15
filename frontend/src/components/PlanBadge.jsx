import { Sparkles, Crown, Leaf, Lock } from 'lucide-react';

// Einheitliche Plan-Plakette (Free / Pro / Team) für Seitenleiste, Profil,
// Preisseite, Upgrade-Fenster und gesperrte Funktionen.
//   <PlanBadge plan="pro" />            Standard
//   <PlanBadge plan="team" size="lg" />  größer (Profil, Preisseite)
//   <PlanBadge plan="pro" locked />      "Pro" mit Schloss (gesperrte Funktion)
const META = {
  free: { label: 'Free', Icon: Leaf },
  pro: { label: 'Pro', Icon: Sparkles },
  team: { label: 'Team', Icon: Crown },
};

export default function PlanBadge({ plan = 'free', size = 'sm', locked = false, className = '', title }) {
  const id = META[plan] ? plan : 'free';
  const { label, Icon } = META[id];
  const iconSize = size === 'lg' ? 13 : size === 'xs' ? 9 : 11;
  const IconEl = locked ? Lock : Icon;

  return (
    <span
      className={`plan-tag plan-tag-${id} plan-tag-${size}${locked ? ' plan-tag-locked' : ''}${className ? ` ${className}` : ''}`}
      title={title || `BeeQu ${label}`}
    >
      <IconEl size={iconSize} strokeWidth={2.6} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
