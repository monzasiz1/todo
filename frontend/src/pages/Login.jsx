import { useEffect, useState } from 'react';
import '../styles/auth.css';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { api, API_BASE_URL } from '../utils/api';
import PeekingBuddies from '../components/PeekingBuddies';
import { useAuthKeyboardDock } from '../hooks/useAuthKeyboardDock';
import { motion, AnimatePresence } from 'framer-motion';
import { AlertCircle, ArrowLeft, ArrowRight, Key, Mail, ShieldCheck } from 'lucide-react';
import PwToggle from '../components/PwToggle';

const ease = [0.25, 0.46, 0.45, 0.94];

export default function Login() {
  useAuthKeyboardDock();
  const location = useLocation();
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw]     = useState(false);
  const [step, setStep]        = useState('credentials'); // 'credentials' | '2fa' | 'forgot' | 'reset'
  // Passwort vergessen: Code per E-Mail, dann neues Passwort setzen.
  const [resetCode, setResetCode] = useState('');
  const [newPw, setNewPw]         = useState('');
  const [newPw2, setNewPw2]       = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetInfo, setResetInfo] = useState('');
  const [resetDone, setResetDone] = useState(false);
  const [tfaCode, setTfaCode]   = useState('');
  const { login, loading, error, clearError } = useAuthStore();
  const navigate = useNavigate();
  const setCelebrating = useAuthStore((s) => s.setCelebrating);
  const [party, setParty] = useState(false);

  // Server schon beim Öffnen der Login-Seite "aufwecken" (Vercel-Kaltstart),
  // während der Nutzer noch tippt — dann ist der eigentliche Login schneller.
  useEffect(() => {
    fetch(`${API_BASE_URL}/auth/me?warm=1`, { cache: 'no-store' }).catch(() => {});
  }, []);

  // Geschafft: Kerlchen jubeln kurz, dann weiter in die App.
  const finishWithParty = (to) => {
    document.activeElement?.blur?.();
    setParty(true);
    setTimeout(() => {
      navigate(to, { replace: true });
      setCelebrating(false);
    }, 650);
  };

  const goForgot = () => {
    clearError();
    setResetError('');
    setResetInfo('');
    setStep('forgot');
  };

  const backToLogin = () => {
    setResetError('');
    setResetInfo('');
    setResetCode('');
    setNewPw('');
    setNewPw2('');
    setStep('credentials');
  };

  const requestResetCode = async () => {
    setResetError('');
    const mail = email.trim();
    if (!mail) { setResetError('Bitte gib deine E-Mail-Adresse ein.'); return; }
    setResetBusy(true);
    try {
      await api.forgotPassword(mail);
      setResetInfo(`Falls ein Konto zu  existiert, haben wir dir einen 6-stelligen Code geschickt. Er ist 15 Minuten gültig – schau auch im Spam-Ordner nach.`);
      setStep('reset');
    } catch (err) {
      setResetError(err?.message || 'Code konnte nicht gesendet werden.');
    } finally {
      setResetBusy(false);
    }
  };

  const submitNewPassword = async () => {
    setResetError('');
    if (resetCode.length !== 6) { setResetError('Bitte gib den 6-stelligen Code aus der E-Mail ein.'); return; }
    if (newPw.length < 6) { setResetError('Das neue Passwort braucht mindestens 6 Zeichen.'); return; }
    if (newPw !== newPw2) { setResetError('Die Passwörter stimmen nicht überein.'); return; }
    setResetBusy(true);
    try {
      await api.resetPassword(email.trim(), resetCode, newPw);
      setPassword('');
      backToLogin();
      setResetDone(true);
    } catch (err) {
      setResetError(err?.message || 'Passwort konnte nicht gesetzt werden.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (step === 'forgot') { await requestResetCode(); return; }
    if (step === 'reset') { await submitNewPassword(); return; }
    clearError();
    setResetDone(false);
    // Nach erfolgreichem Login zur ursprünglich angefragten Seite zurück (z.B. Share-Link auf Task)
    const from = location.state?.from;
    const redirectTo = from?.pathname
      ? `${from.pathname}${from.search || ''}${from.hash || ''}`
      : '/app';
    setCelebrating(true); // PublicRoute soll nicht sofort wegleiten
    const result = step === 'credentials'
      ? await login(email, password)
      : await login(email, password, tfaCode);
    if (result === true) { finishWithParty(redirectTo); return; }
    setCelebrating(false);
    if (step === 'credentials' && result?.requires2FA) setStep('2fa');
  };

  // Hinweis nach Passwort-Reset anzeigen
  const showPwReset = resetDone || location.search.includes('pwreset=1');
  const isResetFlow = step === 'forgot' || step === 'reset';
  const shownError = isResetFlow ? resetError : error;

  return (
    <div className="bq-auth-page">
      <div className="bq-auth-form-panel">
        <PeekingBuddies celebrate={party} />
        {showPwReset && (
          <motion.div
            className="bq-auth-success"
            initial={{ opacity: 0, y: -18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.38 }}
            style={{ margin: '0 auto 18px auto', maxWidth: 340 }}
          >
            <ShieldCheck size={18} style={{ color: '#34C759', marginRight: 8, minWidth: 18 }} />
            <span>Passwort erfolgreich geändert.<br />Bitte melde dich mit dem neuen Passwort an.</span>
          </motion.div>
        )}
        <motion.div
          className="bq-auth-form-inner"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, ease }}
        >
          {/* Logo */}
          <div className="bq-auth-card-logo">
            <img src="/icons/icon.png" alt="BeeQu" />
            <span>BeeQu</span>
          </div>
          <div className="bq-auth-form-head">
            <h1>{step === '2fa' ? '2FA-Code eingeben'
              : step === 'forgot' ? 'Passwort vergessen?'
              : step === 'reset' ? 'Neues Passwort'
              : 'Willkommen zurück'}</h1>
            <p>{step === '2fa'
              ? 'Öffne deine Authenticator-App und gib den 6-stelligen Code ein.'
              : step === 'forgot'
                ? 'Gib deine E-Mail-Adresse ein. Wir schicken dir einen Code zum Zurücksetzen.'
                : step === 'reset'
                  ? 'Code aus der E-Mail eingeben und ein neues Passwort festlegen.'
                  : 'Bei deinem BeeQu-Konto anmelden'}
            </p>
          </div>
          {resetInfo && step === 'reset' && (
            <div className="bq-auth-success" style={{ marginBottom: 12 }}>
              <Mail size={16} style={{ minWidth: 16, marginTop: 2 }} />
              <span>{resetInfo}</span>
            </div>
          )}
          {shownError && (
            <motion.div
              className="bq-auth-error"
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <AlertCircle size={15} />
              <span>{shownError}</span>
            </motion.div>
          )}
          <form className="bq-auth-form" onSubmit={handleSubmit}>
            <AnimatePresence mode="wait">
              {step === 'credentials' ? (
                <motion.div key="creds" className="bq-auth-form"
                  initial={{ opacity: 0, x: -16 }} animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -16 }} transition={{ duration: 0.2 }}
                  style={{ display: 'contents' }}>
                  <div className="bq-field">
                    <label htmlFor="email">E-Mail-Adresse</label>
                    <div className="bq-input-wrap">
                      <Mail size={16} className="bq-input-icon" />
                      <input id="email" type="email" placeholder="du@example.com"
                        value={email} onChange={(e) => setEmail(e.target.value)}
                        required autoComplete="email" />
                    </div>
                  </div>
                  <div className="bq-field">
                    <label htmlFor="password">Passwort</label>
                    <div className="bq-input-wrap">
                      <Key size={16} className="bq-input-icon" />
                      <input id="password" type={showPw ? 'text' : 'password'} placeholder="Dein Passwort"
                        className="has-pw-toggle"
                        value={password} onChange={(e) => setPassword(e.target.value)}
                        required autoComplete="current-password" />
                      <PwToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
                    </div>
                    <button type="button" className="bq-auth-forgot-link" onClick={goForgot}>
                      Passwort vergessen?
                    </button>
                  </div>
                </motion.div>
              ) : step === 'forgot' ? (
                <motion.div key="forgot" style={{ display: 'contents' }}
                  initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.2 }}>
                  <div className="bq-field">
                    <label htmlFor="forgot-email">E-Mail-Adresse</label>
                    <div className="bq-input-wrap">
                      <Mail size={16} className="bq-input-icon" />
                      <input id="forgot-email" type="email" placeholder="du@example.com"
                        value={email} onChange={(e) => setEmail(e.target.value)}
                        required autoComplete="email" autoFocus />
                    </div>
                  </div>
                </motion.div>
              ) : step === 'reset' ? (
                <motion.div key="reset" style={{ display: 'contents' }}
                  initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.2 }}>
                  <div className="bq-field">
                    <label htmlFor="reset-code">6-stelliger Code</label>
                    <div className="bq-input-wrap">
                      <ShieldCheck size={16} className="bq-input-icon" />
                      <input id="reset-code" type="text" inputMode="numeric"
                        pattern="[0-9]*" maxLength={6} placeholder="000000"
                        value={resetCode} onChange={(e) => setResetCode(e.target.value.replace(/\D/g, ''))}
                        required autoFocus autoComplete="one-time-code"
                        style={{ letterSpacing: '0.3em', fontSize: '1.3rem', fontWeight: 700 }} />
                    </div>
                  </div>
                  <div className="bq-field">
                    <label htmlFor="new-pw">Neues Passwort</label>
                    <div className="bq-input-wrap">
                      <Key size={16} className="bq-input-icon" />
                      <input id="new-pw" type={showPw ? 'text' : 'password'} placeholder="Mind. 6 Zeichen"
                        className="has-pw-toggle"
                        value={newPw} onChange={(e) => setNewPw(e.target.value)}
                        required minLength={6} autoComplete="new-password" />
                      <PwToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
                    </div>
                  </div>
                  <div className="bq-field">
                    <label htmlFor="new-pw2">Neues Passwort wiederholen</label>
                    <div className="bq-input-wrap">
                      <Key size={16} className="bq-input-icon" />
                      <input id="new-pw2" type={showPw ? 'text' : 'password'} placeholder="Noch einmal eingeben"
                        className="has-pw-toggle"
                        value={newPw2} onChange={(e) => setNewPw2(e.target.value)}
                        required minLength={6} autoComplete="new-password" />
                      <PwToggle shown={showPw} onToggle={() => setShowPw((v) => !v)} />
                    </div>
                  </div>
                  <button type="button" className="bq-auth-forgot-link" onClick={requestResetCode} disabled={resetBusy}>
                    Code erneut senden
                  </button>
                </motion.div>
              ) : (
                <motion.div key="tfa" style={{ display: 'contents' }}
                  initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 16 }} transition={{ duration: 0.2 }}>
                  <div className="bq-field">
                    <label htmlFor="tfacode">6-stelliger Code</label>
                    <div className="bq-input-wrap">
                      <ShieldCheck size={16} className="bq-input-icon" />
                      <input id="tfacode" type="text" inputMode="numeric"
                        pattern="[0-9]*" maxLength={6} placeholder="000000"
                        value={tfaCode} onChange={(e) => setTfaCode(e.target.value.replace(/\D/g, ''))}
                        required autoFocus
                        style={{ letterSpacing: '0.3em', fontSize: '1.3rem', fontWeight: 700 }} />
                    </div>
                  </div>
                  <button type="button" className="bq-auth-back-btn"
                    onClick={() => { setStep('credentials'); setTfaCode(''); clearError(); }}>
                    <ArrowLeft size={18} />
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
            <button type="submit" className="bq-auth-submit" disabled={isResetFlow ? resetBusy : loading}>
              {(isResetFlow ? resetBusy : loading)
                ? <span className="bq-auth-spinner" />
                : step === 'forgot'
                  ? <>Code senden <ArrowRight size={16} /></>
                : step === 'reset'
                  ? <>Passwort speichern <ShieldCheck size={16} /></>
                : step === '2fa'
                  ? <>Bestätigen <ShieldCheck size={16} /></>
                  : <>Anmelden <ArrowRight size={16} /></>
              }
            </button>
          </form>
          {isResetFlow ? (
            <div className="bq-auth-switch">
              <button type="button" className="bq-auth-back-link" onClick={backToLogin}>
                <ArrowLeft size={15} />Zurück zur Anmeldung
              </button>
            </div>
          ) : (
            <div className="bq-auth-switch">
              <span>Noch kein Konto?</span>
              <Link to="/register">Kostenlos registrieren</Link>
            </div>
          )}
          <p className="bq-auth-consent">
            <Link to="/datenschutz">Datenschutz</Link>
            {' · '}
            <Link to="/agb">AGB</Link>
            {' · '}
            <Link to="/impressum">Impressum</Link>
          </p>
        </motion.div>
      </div>
    </div>
  );
}
