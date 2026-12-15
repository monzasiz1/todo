import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, Flag, Search, X } from 'lucide-react';

/**
 * Kompakte Filterleiste fuers Dashboard:
 *  - Suchfeld (Pille) + Prioritaet
 *  - Desktop: schmale Segment-Leiste rechts neben der Suche
 *  - Handy/Tablet: ein Knopf, der ein kleines Menue oeffnet (nichts wird abgeschnitten)
 */
export default function DashboardFilter({ priorities, counts, search, priority, onSearch, onPriority }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef(null);
  const active = priorities.find((p) => p.value === priority) || priorities[0];

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const countOf = (p) => (p.value ? (counts[p.value] || 0) : counts.all);
  const pick = (value) => { onPriority(value); setMenuOpen(false); };

  return (
    <div className="dash-filter" ref={wrapRef}>
      <label className={`dash-filter-search ${search ? 'has-value' : ''}`}>
        <Search size={16} className="dash-filter-search-icon" />
        <input
          type="text"
          placeholder="Suchen"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          enterKeyHint="search"
          aria-label="Aufgaben und Termine suchen"
        />
        {search && (
          <button type="button" className="dash-filter-clear" aria-label="Suche leeren" onClick={() => onSearch('')}>
            <X size={12} />
          </button>
        )}
      </label>

      {/* Desktop: Segment-Leiste */}
      <div className="dash-filter-seg" role="tablist" aria-label="Nach Priorität filtern">
        {priorities.map((p) => {
          const isActive = p.value === priority;
          return (
            <button
              key={p.value || 'all'}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`dash-filter-seg-btn ${isActive ? 'active' : ''}`}
              style={p.color ? { '--chip-color': p.color } : undefined}
              onClick={() => onPriority(p.value)}
              title={`${p.label} (${countOf(p)})`}
            >
              {p.color && <span className="dash-filter-dot" />}
              {p.label}
            </button>
          );
        })}
      </div>

      {/* Handy/Tablet: Knopf + Menue */}
      <div className="dash-filter-menu-wrap">
        <button
          type="button"
          className={`dash-filter-prio-btn ${priority ? 'is-set' : ''}`}
          style={active.color ? { '--chip-color': active.color } : undefined}
          onClick={() => setMenuOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label="Priorität filtern"
        >
          {priority ? <span className="dash-filter-dot" /> : <Flag size={15} />}
          <span className="dash-filter-prio-label">{priority ? active.label : 'Priorität'}</span>
          <ChevronDown size={14} className={`dash-filter-prio-chev ${menuOpen ? 'open' : ''}`} />
        </button>

        <AnimatePresence>
          {menuOpen && (
            <motion.div
              className="dash-filter-menu"
              role="menu"
              initial={{ opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
            >
              {priorities.map((p) => {
                const isActive = p.value === priority;
                return (
                  <button
                    key={p.value || 'all'}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isActive}
                    className={`dash-filter-menu-item ${isActive ? 'active' : ''}`}
                    style={p.color ? { '--chip-color': p.color } : undefined}
                    onClick={() => pick(p.value)}
                  >
                    {p.color ? <span className="dash-filter-dot" /> : <span className="dash-filter-dot is-all" />}
                    <span className="dash-filter-menu-label">{p.label}</span>
                    <span className="dash-filter-menu-count">{countOf(p)}</span>
                    <Check size={15} className="dash-filter-menu-check" />
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
