const PRODUCT_IDS = {
  pro: {
    month: 'com.beequ.app.pro.monthly',
    year: 'com.beequ.app.pro.yearly',
  },
  team: {
    month: 'com.beequ.app.team.monthly',
    year: 'com.beequ.app.team.yearly',
  },
};

let configuredUserId = null;
let purchasesPromise = null;

export function isNativeIOS() {
  return typeof window !== 'undefined'
    && window.Capacitor?.getPlatform?.() === 'ios';
}

// Capacitor-Plugins sind Proxys, die auch für `then` eine native Methode
// liefern. Ein Promise, das mit dem Plugin selbst erfüllt wird, hält es
// deshalb für ein Promise und wartet ewig. Das Plugin darum nie direkt aus
// einem Promise oder einer async-Funktion zurückgeben, sondern verpackt.
async function getPurchases(userId) {
  if (!isNativeIOS()) throw new Error('Apple In-App-Käufe sind nur in der iOS-App verfügbar.');
  if (!userId) throw new Error('Bitte melde dich an, bevor du ein Abo verwaltest.');

  const apiKey = import.meta.env.VITE_REVENUECAT_IOS_API_KEY;
  if (!apiKey) throw new Error('Die iOS-Käufe sind noch nicht konfiguriert.');

  const userIdString = String(userId);
  const { Purchases } = await import('@revenuecat/purchases-capacitor');
  if (!purchasesPromise) {
    purchasesPromise = Purchases.configure({
      apiKey,
      appUserID: userIdString,
    }).then(() => {
      configuredUserId = userIdString;
    }).catch((error) => {
      purchasesPromise = null;
      throw error;
    });
  }

  await purchasesPromise;
  if (configuredUserId !== userIdString) {
    await Purchases.logIn({ appUserID: userIdString });
    configuredUserId = userIdString;
  }
  return { purchases: Purchases };
}

function describeStoreError(error) {
  const parts = [error?.message || String(error)];
  if (error?.code !== undefined && error?.code !== null) parts.push(`Code ${error.code}`);
  if (error?.underlyingErrorMessage) parts.push(error.underlyingErrorMessage);
  return parts.join(' · ');
}

const STORE_TIMEOUT_MS = 15000;

// Ein haengender Aufruf meldet sonst weder Erfolg noch Fehler.
function withTimeout(promise, step) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Zeitüberschreitung bei: ${step}`)),
      STORE_TIMEOUT_MS
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function getApplePackages(userId) {
  let purchases;
  try {
    ({ purchases } = await withTimeout(getPurchases(userId), 'Verbindung zu RevenueCat'));
  } catch (error) {
    throw new Error(`App-Store-Abos konnten nicht geladen werden: ${describeStoreError(error)}`);
  }
  let offerings;
  try {
    offerings = await withTimeout(purchases.getOfferings(), 'Laden der Produkte');
  } catch (error) {
    throw new Error(`App-Store-Abos konnten nicht geladen werden: ${describeStoreError(error)}`);
  }
  const current = offerings?.current;
  const packages = current?.availablePackages || [];

  const result = Object.fromEntries(
    Object.entries(PRODUCT_IDS).flatMap(([plan, intervals]) =>
      Object.entries(intervals).map(([interval, productId]) => [
        `${plan}_${interval}`,
        packages.find((item) => item.product?.identifier === productId) || null,
      ])
    )
  );

  // Sonst zeigt die Seite nur still „nicht verfügbar“ und niemand sieht, warum.
  if (!Object.values(result).some(Boolean)) {
    const received = packages.map((item) => item.product?.identifier).filter(Boolean);
    throw new Error(
      `App-Store-Abos konnten nicht geladen werden (Angebot: ${current?.identifier || 'keins'}, `
      + `Produkte: ${received.length ? received.join(', ') : 'keine'}).`
    );
  }
  return result;
}

export async function purchaseApplePackage(userId, aPackage) {
  const { purchases } = await getPurchases(userId);
  return purchases.purchasePackage({ aPackage });
}

export async function restoreApplePurchases(userId) {
  const { purchases } = await getPurchases(userId);
  return purchases.restorePurchases();
}

export function getAppleEntitlementId(plan) {
  if (plan === 'team') {
    return import.meta.env.VITE_REVENUECAT_TEAM_ENTITLEMENT || 'team';
  }
  return import.meta.env.VITE_REVENUECAT_PRO_ENTITLEMENT || 'pro';
}

// Pro -> Team liegt in derselben Apple-Abo-Gruppe: Apple stellt sofort um und
// rechnet anteilig ab. Den Kauf deshalb auch mit aktivem Pro-Abo erlauben.
// Team -> Pro ist ein Downgrade, das Apple erst zur Verlaengerung umsetzt;
// das laeuft ueber die Apple-Abo-Verwaltung.
export function isAppleUpgrade(activeProvider, currentPlan, targetPlan) {
  return activeProvider === 'apple' && currentPlan === 'pro' && targetPlan === 'team';
}

// Kauft ein Apple-Abo und gleicht den Status mit dem Server ab. Massgeblich
// ist, was der Server danach als Plan meldet (nicht nur das gekaufte
// Entitlement): Laeuft auf der Apple-ID z. B. schon ein Team-Abo, wertet Apple
// einen Pro-Kauf als spaeteren Downgrade und Team bleibt aktiv.
// Gibt { plan, notice } zurueck; notice ist ein Hinweis fuer den Nutzer.
export async function buyApplePlan({ api, userId, aPackage, targetPlan }) {
  const eligibility = await api.checkAppleSubscriptionEligibility(targetPlan);
  if (eligibility?.allowed !== true) {
    throw new Error('Für dieses Konto ist kein neuer Apple-Abo-Kauf möglich.');
  }

  await purchaseApplePackage(userId, aPackage);

  let synced;
  try {
    synced = await api.verifyAppleSubscription();
  } catch {
    throw new Error('Der Kauf ist erfolgt, aber BeeQu konnte den Abo-Status noch nicht bestätigen. Bitte versuche „Käufe wiederherstellen“.');
  }
  const plan = synced?.plan;
  if (plan === targetPlan) return { plan, notice: null };
  if (targetPlan === 'pro' && plan === 'team') {
    return {
      plan,
      notice: 'Auf deiner Apple-ID ist bereits ein Team-Abo aktiv. Dein Konto nutzt deshalb Team. '
        + 'Ein Wechsel zu Pro gilt bei Apple erst ab der nächsten Verlängerung.',
    };
  }
  if (plan === 'pro' || plan === 'team') {
    throw new Error('Der Kauf ist erfolgt, aber der neue Plan ist noch nicht aktiv. Bitte versuche gleich „Käufe wiederherstellen“.');
  }
  throw new Error('Apple hat den Kauf nicht als aktives Abo bestätigt.');
}
