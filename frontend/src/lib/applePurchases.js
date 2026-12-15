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
