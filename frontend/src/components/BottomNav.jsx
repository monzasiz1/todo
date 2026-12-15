import { NavLink } from 'react-router-dom';
import { LayoutDashboard, CalendarDays, User, Plus, UsersRound, Sparkles } from 'lucide-react';

export default function BottomNav({ onAddClick, addOpen = false }) {
  return (
    <nav className="bottom-nav">
      <NavLink to="/app" end={true} className={({ isActive }) => `bottom-nav-item ${isActive ? 'active' : ''}`}>
        <LayoutDashboard size={22} />
        <span>Home</span>
      </NavLink>
      <NavLink to="/app/calendar" className={({ isActive }) => `bottom-nav-item ${isActive ? 'active' : ''}`}>
        <CalendarDays size={22} />
        <span>Kalender</span>
      </NavLink>

      <button
        className={`bottom-nav-fab${addOpen ? ' is-open' : ''}`}
        onClick={onAddClick}
        aria-label="Erstellen – manuell oder mit KI"
      >
        <span className="bottom-nav-fab-halo" aria-hidden="true" />
        <span className="bottom-nav-fab-core" aria-hidden="true">
          <span className="bottom-nav-fab-shine" />
          <Plus size={26} strokeWidth={2.6} className="bottom-nav-fab-plus" />
        </span>
        <span className="bottom-nav-fab-spark" aria-hidden="true">
          <Sparkles size={10} strokeWidth={2.6} />
        </span>
      </button>

      <NavLink to="/app/groups" className={({ isActive }) => `bottom-nav-item ${isActive ? 'active' : ''}`}>
        <UsersRound size={22} />
        <span>Gruppen</span>
      </NavLink>
      <NavLink to="/app/profile" className={({ isActive }) => `bottom-nav-item ${isActive ? 'active' : ''}`}>
        <User size={22} />
        <span>Profil</span>
      </NavLink>
    </nav>
  );
}
