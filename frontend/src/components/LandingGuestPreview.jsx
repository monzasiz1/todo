import { useEffect, useRef } from 'react';
import {
  ShieldCheck, CalendarCheck, CalendarDays, Clock, UserRound, MapPin, FileText, ThumbsUp, ThumbsDown,
  CheckCircle2, ListChecks, Circle, Hand, Paperclip, Download, StickyNote, ChevronDown, UsersRound,
  MessageCircle, Send, Smile, UserPlus, LogOut, Sparkles,
} from 'lucide-react';
import AvatarBadge from './AvatarBadge';

const LISA = { name: 'Lisa', color: '#007AFF' };
const MAX = { name: 'Max', color: '#34C759' };
const SOPHIE = { name: 'Sophie', color: '#FF9500' };
const JONAS = { name: 'Jonas', color: '#5AC8FA' };
const EMMA = { name: 'Emma', color: '#AF52DE' };

// Komplette Gastansicht (wie /gast/:token) als Landing-Vorschau.
// Scrollt langsam einmal durch die ganze Seite und wieder zurück; Hover pausiert.
export default function LandingGuestPreview() {
  const viewportRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => {
    const vp = viewportRef.current;
    const sc = scrollRef.current;
    if (!vp || !sc) return undefined;
    const measure = () => {
      const dist = Math.max(0, sc.scrollHeight - vp.clientHeight);
      sc.style.setProperty('--gx-dist', `${dist}px`);
      // ca. 45 px pro Sekunde, damit man mitlesen kann
      sc.style.setProperty('--gx-dur', `${Math.max(16, Math.round((dist / 45) * 2.6))}s`);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(vp);
    ro.observe(sc);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="lp-gx">
      <div className="lp-gx-top">
        <span className="lp-gx-tag"><ShieldCheck size={13} /> Gastzugang · noch 7 Tage</span>
      </div>
      <div className="lp-gx-title">
        <CalendarCheck size={24} className="lp-gx-title-ic" />
        <div>
          <strong>Geburtstagsparty Lisa</strong>
          <div className="lp-gx-badges">
            <span className="lp-gx-type">Termin</span>
            <span className="lp-gx-me"><AvatarBadge {...MAX} size={16} /> Du bist Gast · Max</span>
          </div>
        </div>
      </div>

      <div className="lp-gx-viewport" ref={viewportRef}>
        <div className="lp-gx-scroll" ref={scrollRef}>
          {/* Datum · Uhrzeit · Organisator · Ort */}
          <div className="lp-gx-grid">
            <div className="lp-gx-field">
              <span className="lp-gx-field-ic"><CalendarDays size={15} /></span>
              <div><em>Datum</em><strong>Sa., 14. März 2026</strong></div>
            </div>
            <div className="lp-gx-field">
              <span className="lp-gx-field-ic"><Clock size={15} /></span>
              <div><em>Uhrzeit</em><strong className="lp-gx-time"><b>19:30</b><span>→</span><b>23:30</b></strong></div>
            </div>
            <div className="lp-gx-field">
              <span className="lp-gx-field-ic is-blue"><UserRound size={15} /></span>
              <div><em>Organisiert von</em><strong>Lisa Weber</strong></div>
            </div>
            <div className="lp-gx-field">
              <span className="lp-gx-field-ic is-pink"><MapPin size={15} /></span>
              <div><em>Ort</em><strong>Café am Markt</strong></div>
            </div>
          </div>

          {/* Details */}
          <div className="lp-gx-desc">
            <div className="lp-gx-desc-head"><FileText size={14} /> Details</div>
            <p>Ich werde 30 und feiere mit euch! 🎂</p>
            <p><span>•</span> Essen gibt&apos;s ab 20 Uhr</p>
            <p><span>•</span> Bringt gute Laune mit</p>
          </div>

          {/* Abstimmung */}
          <div className="lp-gx-card is-vote">
            <div className="lp-gx-head">
              <span className="lp-gx-ic"><ThumbsUp size={14} /></span>
              <div className="lp-gx-head-text"><strong>Abstimmung</strong><span>4 von 5 haben abgestimmt</span></div>
              <span className="lp-gx-pill is-yes"><CheckCircle2 size={11} /> Du bist dabei</span>
            </div>
            <div className="lp-gx-bar"><i className="is-yes" style={{ width: '60%' }} /><i className="is-no" style={{ width: '20%' }} /></div>
            <div className="lp-gx-vote">
              <span className="is-yes is-active"><ThumbsUp size={14} /> Bin dabei</span>
              <span className="is-no"><ThumbsDown size={14} /> Kann nicht</span>
            </div>
            <div className="lp-gx-stats">
              <div className="is-yes">
                <em><ThumbsUp size={10} /> Zugesagt</em>
                <div><span className="lp-gx-stack">
                  <AvatarBadge {...LISA} size={18} /><AvatarBadge {...MAX} size={18} /><AvatarBadge {...SOPHIE} size={18} />
                </span><b>3</b></div>
              </div>
              <div className="is-no">
                <em><ThumbsDown size={10} /> Abgesagt</em>
                <div><span className="lp-gx-stack"><AvatarBadge {...JONAS} size={18} /></span><b>1</b></div>
              </div>
              <div className="is-open">
                <em><Clock size={10} /> Offen</em>
                <div><span className="lp-gx-stack"><AvatarBadge {...EMMA} size={18} /></span><b>1</b></div>
              </div>
            </div>
          </div>

          {/* Aufgaben */}
          <div className="lp-gx-card is-items">
            <div className="lp-gx-head">
              <span className="lp-gx-ic"><ListChecks size={14} /></span>
              <div className="lp-gx-head-text"><strong>Aufgaben</strong><span>2 von 3 übernommen · 1 erledigt</span></div>
            </div>
            <div className="lp-gx-bar"><i className="is-yes" style={{ width: '33%' }} /><i className="is-claimed" style={{ width: '33%' }} /></div>
            <div className="lp-gx-item is-done">
              <CheckCircle2 size={16} className="lp-gx-check" />
              <div><span>Kuchen backen</span><small><AvatarBadge {...MAX} size={16} /> Max <i>Gast</i></small></div>
            </div>
            <div className="lp-gx-item">
              <Circle size={16} className="lp-gx-check" />
              <div><span>Getränke</span><small><AvatarBadge {...LISA} size={16} /> Lisa</small></div>
            </div>
            <div className="lp-gx-item">
              <Circle size={16} className="lp-gx-check" />
              <div><span>Musik-Playlist</span></div>
              <b className="lp-gx-claim"><Hand size={12} /> Übernehmen</b>
            </div>
          </div>

          {/* Dateien */}
          <div className="lp-gx-card is-files">
            <div className="lp-gx-head">
              <span className="lp-gx-ic"><Paperclip size={14} /></span>
              <div className="lp-gx-head-text"><strong>Dateien</strong><span>2 Dateien vom Organisator</span></div>
            </div>
            <div className="lp-gx-file-img"><span>🎈</span><small>Einladung.jpg</small></div>
            <div className="lp-gx-file-row">
              <span className="lp-gx-file-ic"><FileText size={15} /></span>
              <div><strong>Anfahrt.pdf</strong><span>240 KB</span></div>
              <Download size={14} className="lp-gx-file-dl" />
            </div>
          </div>

          {/* Notizen */}
          <div className="lp-gx-card is-notes">
            <div className="lp-gx-head">
              <span className="lp-gx-ic"><StickyNote size={14} /></span>
              <div className="lp-gx-head-text"><strong>Notizen</strong><span>2 Notizen zum Termin</span></div>
            </div>
            <div className="lp-gx-note"><strong>Geschenkidee</strong><span>2. März</span><ChevronDown size={15} /></div>
            <div className="lp-gx-note"><strong>Dresscode</strong><span>5. März</span><ChevronDown size={15} /></div>
          </div>

          {/* Teilnehmer */}
          <div className="lp-gx-card is-people">
            <div className="lp-gx-head">
              <span className="lp-gx-ic"><UsersRound size={14} /></span>
              <div className="lp-gx-head-text"><strong>Teilnehmer</strong><span>5 Personen · 3 Gäste</span></div>
            </div>
            <div className="lp-gx-person">
              <AvatarBadge {...LISA} size={28} />
              <div><strong>Lisa Weber</strong><span>Organisiert den Termin</span></div>
              <i className="is-org">Organisator</i>
            </div>
            <div className="lp-gx-person is-me">
              <AvatarBadge {...MAX} size={28} />
              <div><strong>Max (du)</strong><span>Per Link eingeladen</span></div>
              <i>Gast</i>
            </div>
            <div className="lp-gx-person">
              <AvatarBadge {...SOPHIE} size={28} />
              <div><strong>Sophie</strong><span>Per Link eingeladen</span></div>
              <i>Gast</i>
            </div>
          </div>

          {/* Kommentare */}
          <div className="lp-gx-comments">
            <div className="lp-gx-desc-head"><MessageCircle size={14} /> Kommentare</div>
            <div className="lp-gx-comment">
              <div className="lp-gx-comment-top"><AvatarBadge {...LISA} size={20} /><strong>Lisa Weber</strong><time>2. März, 18:10</time></div>
              <p>Freu mich riesig auf euch! 🥳</p>
            </div>
            <div className="lp-gx-comment">
              <div className="lp-gx-comment-top"><AvatarBadge {...MAX} size={20} /><strong>Max <i>Gast</i></strong><time>2. März, 18:24</time></div>
              <p>Ich bring den Kuchen mit 🍰</p>
            </div>
            <div className="lp-gx-input">
              <Smile size={15} /><span>Kommentar schreiben...</span><b><Send size={13} /></b>
            </div>
          </div>

          {/* Weitere Gäste einladen */}
          <div className="lp-gx-card is-invite">
            <div className="lp-gx-head">
              <span className="lp-gx-ic"><UserPlus size={14} /></span>
              <div className="lp-gx-head-text"><strong>Weitere Gäste einladen</strong><span>Per Link – ganz ohne Account</span></div>
            </div>
            <div className="lp-gx-seg"><span>24 Std.</span><span className="is-active">3 Tage</span><span>Max.</span></div>
            <div className="lp-gx-hint"><ShieldCheck size={13} /><span>Der neue Gast bekommt höchstens deine Rechte – und bleibt nie länger als du.</span></div>
            <div className="lp-gx-create"><UserPlus size={14} /> Einladungslink erstellen</div>
          </div>

          <div className="lp-gx-leave"><LogOut size={13} /> Gastzugang beenden &amp; meine Daten löschen</div>

          <div className="lp-gx-footer">
            <p>Dieses Event wurde mit <strong>BeeQu</strong> organisiert.</p>
            <span><Sparkles size={12} /> Eigenen Kalender erstellen</span>
          </div>
        </div>
      </div>
    </div>
  );
}
