import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Check, Sparkles, Users, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { PLANS } from '../lib/plans';
import { api } from '../utils/api';
import { useAuthStore } from '../store/authStore';
import { useBillingPlan } from '../hooks/useBillingPlan';
import {
  getAppleEntitlementId,
  getApplePackages,
  isNativeIOS,
  purchaseApplePackage,
  restoreApplePurchases,
} from '../lib/applePurchases';

const PLAN_ICONS = { free: Zap, pro: Sparkles, team: Users };
const APPLE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';
const APPLE_STANDARD_EULA_URL = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';
const PLAN_HIGHLIGHTS = {
  free: ['Bis zu 30 Aufgaben', '2 eigene Kategorien', '1 eigene Gruppe · max. 3 Mitglieder', 'Budget mit max. 20 Einträgen', 'Nur 5 KI-Anfragen / Monat'],
  pro:  ['Unbegrenzte Aufgaben & Kategorien', '200 KI-Anfragen / Monat', 'Unbegrenztes Budget', '2 eigene Gruppen · bis 5 Mitglieder', 'Wiederkehrende Aufgaben', 'Kalender-Sync · Anhänge · Statistiken'],
  team: ['Alles aus Pro', 'Unbegrenzte eigene Gruppen & Mitglieder', 'Team-Chat & geteilte Aufgaben', 'Rollen, Rechte & Admin-Tools', '1.000 KI-Anfragen / Monat', 'Prioritäts-Support'],
};

// Webpreise je Plan & Intervall; die nativen iOS-Preise kommen aus StoreKit.
const PRICING = {
  pro:  {
    month: { amount: '2,99 €',  suffix: '/Monat' },
    year:  { amount: '29,99 €', suffix: '/Jahr', hint: '≈ 2,50 €/Mon · ~16% sparen' },
  },
  team: {
    month: { amount: '9,99 €',  suffix: '/Monat' },
    year:  { amount: '99,99 €', suffix: '/Jahr', hint: '≈ 8,33 €/Mon · 2 Monate gratis' },
  },
};

/**
 * UpgradeModal
 *
 * Props:
 *   onClose()           – called when modal should close
 *   feature (optional)  – e.g. 'ai' | 'groups' | 'categories'
 *                         shown as context in the header
 *   recommendPlan       – 'pro' | 'team'  (default: 'pro')
 */
export default function UpgradeModal({ onClose, feature, recommendPlan = 'pro' }) {
  const [loading, setLoading] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [appleLoadError, setAppleLoadError] = useState(null);
  const [interval, setInterval] = useState('month'); // 'month' | 'year'
  const [applePackages, setApplePackages] = useState({});
  const [restoring, setRestoring] = useState(false);
  const { user } = useAuthStore();
  const refreshUser = useAuthStore((state) => state.refreshUser);
  const userId = user?.id;
  const nativeIOS = isNativeIOS();
  const {
    plan: serverPlan,
    subscriptionSource,
    loading: billingPlanLoading,
    error: billingPlanError,
  } = useBillingPlan();
  const currentPlan = serverPlan || user?.plan || 'free';
  const hasPaidPlan = currentPlan === 'pro' || currentPlan === 'team';
  const activeProvider = subscriptionSource || (hasPaidPlan ? 'stripe' : null);

  useEffect(() => {
    if (!nativeIOS || !userId) return undefined;
    let active = true;
    getApplePackages(userId)
      .then((packages) => {
        if (active) setApplePackages(packages);
      })
      .catch((error) => {
        if (active) setAppleLoadError(error);
      });
    return () => { active = false; };
  }, [nativeIOS, userId]);

  const featureLabels = {
    ai: 'KI-Eingabe',
    groups: 'Gruppen',
    categories: 'Mehr Kategorien',
    recurringTasks: 'Wiederkehrende Aufgaben',
    statistics: 'Statistiken',
    attachments: 'Anhänge',
    budgetEntries: 'Unbegrenztes Budget',
    aiCalls: 'Mehr KI-Anfragen',
  };

  const handleUpgrade = async (planId) => {
    if (hasPaidPlan) {
      if (activeProvider === 'apple' || !nativeIOS) {
        return handleManage();
      }
      setErrorMsg('Für dieses Konto ist bereits ein Abo aktiv. Ein weiteres Abo kann hier nicht gestartet werden.');
      return;
    }

    setLoading(planId);
    setErrorMsg(null);
    try {
      if (nativeIOS) {
        if (billingPlanLoading || billingPlanError || !serverPlan) {
          throw new Error(billingPlanError?.message || 'Der Abo-Status konnte nicht geprüft werden.');
        }
        const aPackage = applePackages[`${planId}_${interval}`];
        if (!aPackage) throw new Error('Dieses Abo ist im App Store noch nicht verfügbar.');
        const eligibility = await api.checkAppleSubscriptionEligibility();
        if (eligibility?.allowed !== true) {
          throw new Error('Für dieses Konto ist kein neuer Apple-Abo-Kauf möglich.');
        }

        const { customerInfo } = await purchaseApplePackage(userId, aPackage);
        const entitlementId = getAppleEntitlementId(planId);
        if (!customerInfo?.entitlements?.active?.[entitlementId]) {
          throw new Error('Apple hat den Kauf nicht als aktives Abo bestätigt.');
        }
        const synced = await api.verifyAppleSubscription();
        if (synced?.plan !== planId && !(planId === 'pro' && synced?.plan === 'team')) {
          throw new Error('Der Kauf ist erfolgt, aber BeeQu konnte den Abo-Status noch nicht bestätigen. Bitte versuche „Käufe wiederherstellen“.');
        }
        await refreshUser();
        onClose();
        window.location.reload();
        return;
      }

      const { url } = await api.createCheckoutSession(planId, interval);
      if (!url) throw new Error('Keine Checkout-URL erhalten');
      // Vor dem Redirect merken, damit die Success-Page weiss, was bestellt wurde.
      try {
        sessionStorage.setItem('bq:pendingUpgrade', JSON.stringify({
          plan: planId, interval, ts: Date.now(),
        }));
      } catch { /* ignore */ }
      window.location.assign(url);
    } catch (err) {
      console.error(err);
      setErrorMsg(err?.message || 'Checkout konnte nicht gestartet werden');
      setLoading(null);
    }
  };

  const handleManage = async () => {
    if (activeProvider === 'apple') {
      window.location.assign(APPLE_SUBSCRIPTIONS_URL);
      return;
    }
    if (nativeIOS) {
      setErrorMsg('Dieses Abo wird außerhalb der iOS-App verwaltet. Es wurde kein weiteres Abo gestartet.');
      return;
    }

    setLoading('portal');
    setErrorMsg(null);
    try {
      const { url } = await api.getBillingPortalUrl();
      if (!url) throw new Error('Keine Portal-URL erhalten');
      window.location.assign(url);
    } catch (err) {
      console.error(err);
      setErrorMsg(err?.message || 'Portal konnte nicht geöffnet werden');
      setLoading(null);
    }
  };

  const handleRestorePurchases = async () => {
    setRestoring(true);
    setErrorMsg(null);
    try {
      await restoreApplePurchases(userId);
      await api.verifyAppleSubscription();
      await refreshUser();
      window.location.reload();
    } catch (error) {
      console.error(error);
      setErrorMsg(error?.message || 'Käufe konnten nicht wiederhergestellt werden.');
    } finally {
      setRestoring(false);
    }
  };

  return createPortal(
    <AnimatePresence>
      <motion.div
        className="modal-overlay upgrade-modal-overlay"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      >
        <motion.div
          className="upgrade-modal"
          onClick={(e) => e.stopPropagation()}
          initial={{ opacity: 0, scale: 0.93, y: 24 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.93, y: 24 }}
          transition={{ type: 'spring', damping: 28, stiffness: 340 }}
        >
          {/* Close */}
          <button className="upgrade-modal-close" onClick={onClose}><X size={18} /></button>

          {/* Header */}
          <div className="upgrade-modal-head">
            <div className="upgrade-modal-badge">
              <Sparkles size={16} />
              Upgrade
            </div>
            <h2 className="upgrade-modal-title">
              {feature
                ? `${featureLabels[feature] ?? feature} freischalten`
                : 'Mehr aus BeeQu herausholen'}
            </h2>
            <p className="upgrade-modal-sub">
              Wähle den passenden Plan und leg sofort los.
            </p>
          </div>

          {/* Monat/Jahr-Toggle */}
          <div className="upgrade-interval-toggle" role="tablist" aria-label="Abrechnungsintervall">
            <button
              type="button"
              role="tab"
              aria-selected={interval === 'month'}
              className={`upgrade-interval-btn ${interval === 'month' ? 'active' : ''}`}
              onClick={() => setInterval('month')}
            >
              Monatlich
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={interval === 'year'}
              className={`upgrade-interval-btn ${interval === 'year' ? 'active' : ''}`}
              onClick={() => setInterval('year')}
            >
              Jährlich
              {!nativeIOS && <span className="upgrade-interval-save">−17%</span>}
            </button>
          </div>

          {/* Plan cards */}
          <div className="upgrade-plans-grid">
            {(['pro', 'team']).map((planId) => {
              const plan = PLANS[planId];
              const Icon = PLAN_ICONS[planId];
              const isRecommended = planId === recommendPlan;
              const isLoading = loading === planId;
              const price = PRICING[planId]?.[interval];
              const aPackage = applePackages[`${planId}_${interval}`];
              const isCurrent = currentPlan === planId;
              const appleCanPurchase = !nativeIOS
                || (!billingPlanLoading && !billingPlanError && serverPlan === 'free' && !!aPackage);

              return (
                <div
                  key={planId}
                  className={`upgrade-plan-card ${isRecommended ? 'recommended' : ''}`}
                >
                  {isRecommended && (
                    <div className="upgrade-plan-badge">Empfohlen</div>
                  )}

                  <div className="upgrade-plan-head">
                    <div className="upgrade-plan-icon">
                      <Icon size={18} />
                    </div>
                    <div>
                      <div className="upgrade-plan-name">{plan.label}</div>
                      <div className="upgrade-plan-price">
                        <strong>{nativeIOS ? aPackage?.product?.priceString || 'Nicht verfügbar' : price?.amount}</strong>
                        <span className="upgrade-plan-price-suffix">
                          {nativeIOS ? `/${interval === 'year' ? 'Jahr' : 'Monat'}` : price?.suffix}
                        </span>
                      </div>
                      {!nativeIOS && price?.hint && (
                        <div className="upgrade-plan-price-hint">{price.hint}</div>
                      )}
                    </div>
                  </div>

                  <ul className="upgrade-plan-features">
                    {PLAN_HIGHLIGHTS[planId].map((f) => (
                      <li key={f}>
                        <Check size={13} className="upgrade-check" />
                        {f}
                      </li>
                    ))}
                  </ul>

                  <button
                    className={`upgrade-plan-btn ${isRecommended ? 'primary' : 'secondary'}`}
                    onClick={() => handleUpgrade(planId)}
                    disabled={!!loading || isCurrent || (nativeIOS && (hasPaidPlan || !appleCanPurchase))}
                  >
                    {isCurrent
                      ? 'Aktueller Plan'
                      : isLoading
                        ? 'Wird gestartet…'
                        : hasPaidPlan && nativeIOS
                          ? 'Abo bereits aktiv'
                          : nativeIOS ? `${plan.label} abonnieren` : `${plan.label} wählen`}
                  </button>
                </div>
              );
            })}
          </div>

          {(errorMsg || appleLoadError || billingPlanError) && (
            <div className="upgrade-modal-error" role="alert">
              {errorMsg || appleLoadError?.message || billingPlanError?.message}
            </div>
          )}

          {nativeIOS && hasPaidPlan && activeProvider !== 'apple' && (
            <p className="upgrade-modal-footer" role="status">
              Für dieses Konto ist bereits ein Abo aktiv. Ein weiteres Abo wird in der iOS-App nicht gestartet.
            </p>
          )}

          {hasPaidPlan && (!nativeIOS || activeProvider === 'apple') && (
            <button
              type="button"
              className="upgrade-modal-manage"
              onClick={handleManage}
              disabled={loading === 'portal'}
            >
              {loading === 'portal'
                ? 'Wird geöffnet…'
                : activeProvider === 'apple' ? 'Apple-Abo verwalten' : 'Abo verwalten / kündigen'}
            </button>
          )}

          {nativeIOS && (
            <>
              <button
                type="button"
                className="upgrade-modal-manage"
                onClick={handleRestorePurchases}
                disabled={restoring || !!loading}
              >
                {restoring ? 'Käufe werden wiederhergestellt…' : 'Käufe wiederherstellen'}
              </button>
              <p className="upgrade-modal-footer">
                Die Zahlung wird nach der Kaufbestätigung deinem Apple Account belastet. Das Abo verlängert
                sich automatisch, sofern du es nicht mindestens 24 Stunden vor Ende des Abrechnungszeitraums
                kündigst. Verwalten oder kündigen kannst du es in deinen Apple-Aboeinstellungen.
                {' '}
                <Link to="/datenschutz">Datenschutzerklärung</Link>
                {' · '}
                <Link to="/agb">AGB</Link>{' · '}<a href={APPLE_STANDARD_EULA_URL} target="_blank" rel="noreferrer">Apple Standard-EULA</a>{' · '}<Link to="/impressum">Impressum</Link>
              </p>
            </>
          )}

          {!nativeIOS && (
            <p className="upgrade-modal-footer">
              Sichere Zahlung über Stripe · Zum Laufzeitende kündbar.
              {' '}<Link to="/agb">AGB</Link>{' · '}<Link to="/datenschutz">Datenschutz</Link>{' · '}<Link to="/impressum">Impressum</Link>
            </p>
          )}
        </motion.div>
      </motion.div>
    </AnimatePresence>,
    document.body
  );
}

