# BeeQu im Apple App Store

## Status im Repository

- Die App nutzt Capacitor (`com.beequ.app` / `BeeQu`). iOS verwendet `contentInset: "never"`; die Oberfläche berücksichtigt die Safe Areas über CSS.
- Die Store-App lädt ihre Web-Oberfläche aus dem IPA-Paket. `server.url` darf im Release-Build nicht auf die Website zeigen; die Web-App unter `beequ.de` bleibt davon unabhängig.
- Das iOS-Projekt wird mit `@capacitor/ios` auf macOS über `npm run ios:add` erzeugt. Der Codemagic-Workflow erledigt das auf einem entfernten macOS-Runner; ein lokales Mac-Gerät ist dafür nicht nötig.
- Die Web-App nutzt weiterhin Stripe Checkout und das Stripe-Kundenportal. Die native iOS-App kauft und verwaltet digitale Abos ausschließlich über Apple In-App Purchase (StoreKit, via RevenueCat). Bestehende Stripe-Kunden behalten ihren Zugang; ein zweites Abo über den anderen Anbieter wird verhindert.
- Ein Team-Abo kostet einmalig pro Team-Inhaber, nicht pro eingeladenem Mitglied. Mitglieder erhalten dadurch Team-Funktionen; persönliche Pro-Funktionen setzen weiterhin einen eigenen Pro-Plan voraus.
- Eine Kontolöschung ist in der Profilseite vorhanden. Vor der Einreichung muss der Ablauf auch in der nativen App geprüft werden.
- iOS-Push verwendet APNs direkt; der APNs-Gerätetoken des Capacitor-Plugins wird nicht als FCM-Token behandelt. Der Codemagic-Build ergänzt die AppDelegate-Callbacks und das Push-Entitlement im generierten iOS-Projekt. Apple Push Notifications muss für die App-ID aktiviert sein; anschließend sind Versand und Tap-Navigation auf echten Geräten zu testen.
- Die referenzierten App-Icons liegen unter `public/icons`. App-Store-Connect-Screenshots und die Store-Metadaten müssen separat erstellt werden.

## Voraussetzungen

- Apple Developer Account und App-Store-Connect-Zugriff
- Für lokale iOS-Builds: macOS mit einer aktuellen Xcode-Version. Alternativ baut und signiert Codemagic die App auf einem entfernten macOS-Runner, auch wenn lokal Windows verwendet wird.
- Produktions-API-URL und erreichbare Datenschutz- und Support-Seiten
- App-Store-Connect-Einträge für die digitalen Abonnements

## iOS-Projekt auf dem Mac anlegen

Im Verzeichnis `frontend` ausführen:

```bash
npm install @capacitor/ios@^8.5.0
npm run ios:add
npm run ios:sync
npm run ios:open
```

In Xcode anschließend:

1. Das Team und die Bundle-ID `com.beequ.app` unter **Signing & Capabilities** konfigurieren.
2. Push Notifications aktivieren und ein passendes Provisioning-Profil verwenden. APNs-Schlüssel und Servervariablen für den Backend-Versand einrichten.
3. App-Icon, Launch Screen, Versionsnummer und Build-Nummer kontrollieren.
4. Auf unterstützten iPhone-Größen und auf einem echten Gerät testen; insbesondere Login, API-Verbindung, Push, Offline-Verhalten, Account-Löschung und Abo-Wiederherstellung.
5. Archiv erstellen und über Xcode Organizer zu App Store Connect hochladen.

## Automatischer Build mit Codemagic

Im Repository liegt eine `codemagic.yaml`. Nach dem Push auf GitHub und dem
Aktualisieren der Konfiguration in Codemagic kann der Workflow **BeeQu iOS -
TestFlight** gestartet werden. Er baut die Web-App, erzeugt/synchronisiert das
Capacitor-iOS-Projekt auf macOS, signiert die App und lädt den Build zu
TestFlight hoch. Für den iOS-Build setzt der Workflow `CAPACITOR_BUILD=true`,
damit Vite relative Asset-Pfade in das lokale IPA-Bundle schreibt. Die API
bleibt über `VITE_API_BASE_URL` erreichbar; die Website wird nicht ersetzt oder
mit der Store-App gekoppelt. Vor dem Upload prüft der Workflow, ob das IPA den
lokalen Web-Einstiegspunkt und die Assets tatsächlich enthält. Er reicht die App
nicht automatisch zur App-Store-Prüfung ein.

Vor dem ersten Build in Codemagic:

1. Unter **Team integrations → Developer Portal** den App-Store-Connect-Key
   einrichten. Der Integrationsname in Codemagic muss mit `app_store_connect`
   in `codemagic.yaml` übereinstimmen (aktuell **BeeQuApp**).
2. Unter **Code signing identities** eine passende Apple-Distribution-
   Signatur und ein App-Store-Provisioning-Profil für `com.beequ.app`
   bereitstellen. Alternativ die automatische Signierung über die eingerichtete
   Developer-Portal-Integration verwenden.
3. Die geheime Variablengruppe **beequ-ios-build** mit den Build-Variablen
   `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` und
   `VITE_REVENUECAT_IOS_API_KEY` anlegen. `VITE_API_BASE_URL` soll auf die
   erreichbare HTTPS-Produktions-API inklusive `/api` zeigen; fehlt die
   Variable oder ist sie ungültig, verwendet der native Build
   `https://www.beequ.de/api` als Fallback. Geheime Werte nicht in die
   YAML-Datei oder ins Git-Repository schreiben.
4. Für den APNs-Versand die folgenden serverseitigen Vercel-Variablen setzen: `APNS_AUTH_KEY` (vollständiger Inhalt der Apple-`.p8`-Datei), `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID=com.beequ.app` und `APNS_ENVIRONMENT=production`. Der Key muss für den Apple Push Notifications service aktiviert sein. Für lokale Development-Builds kann `APNS_ENVIRONMENT=sandbox` verwendet werden; TestFlight/App Store benötigen `production`. Die `.p8`-Datei und ihre Inhalte niemals in Codemagic-Build-Logs, `VITE_`-Variablen oder Git ablegen.
5. In App Store Connect zuerst den App-Eintrag mit der Bundle-ID
   `com.beequ.app` anlegen. In Codemagic die YAML-Konfiguration laden bzw.
   aktualisieren und den Workflow starten.

Vor dem ersten Push-Build außerdem in **Certificates, Identifiers & Profiles**
für die App-ID `com.beequ.app` die Capability **Push Notifications** aktivieren
und ein passendes App-Store-Provisioning-Profil erzeugen bzw. Codemagic die
automatische Signierung aktualisieren lassen. Der Workflow erstellt das
`aps-environment`-Entitlement mit `production`; der TestFlight-Build nutzt
deshalb denselben APNs-Produktionsendpunkt wie die spätere Store-App.

Ein erfolgreicher TestFlight-Upload bedeutet noch keine App-Store-Freigabe:
Abos, Datenschutzangaben, Metadaten und die App müssen weiterhin geprüft und
in App Store Connect zur Review eingereicht werden.

## Apple-Abos in App Store Connect und RevenueCat

Die native App erwartet diese vier Auto-Renewable-Subscription-Produkt-IDs:

| Plan | Intervall | Produkt-ID |
| --- | --- | --- |
| Pro | monatlich | `com.beequ.app.pro.monthly` |
| Pro | jährlich | `com.beequ.app.pro.yearly` |
| Team | monatlich | `com.beequ.app.team.monthly` |
| Team | jährlich | `com.beequ.app.team.yearly` |

1. In App Store Connect alle vier Produkte als Auto-Renewable Subscriptions
   anlegen, mit klaren Namen, Laufzeiten, Preisen und Review-Metadaten. Für
   Upgrades/Downgrades sollten sie derselben Subscription Group angehören;
   Team muss dort die höhere Service-Stufe sein. Der iOS-Teampreis ist ein
   Festpreis pro Team-Abonnement (Team-Inhaber), nicht eine variable
   Stripe-Sitzplatzabrechnung. Ein Abo des Team-Inhabers reicht für die Team-Funktionen eingeladener Mitglieder; persönliche Pro-Funktionen bleiben davon getrennt. Die iOS-App zeigt den Preis aus dem Store an.
2. In RevenueCat die App mit Bundle-ID `com.beequ.app` verbinden. Die
   Entitlements exakt `pro` und `team` anlegen und den jeweiligen Produkten
   zuordnen. Das aktuelle Offering muss Pakete enthalten, deren Produkte zu
   den vier IDs oben passen.
3. In RevenueCat einen Webhook auf
   `https://www.beequ.de/api/billing/apple-webhook` einrichten. Als
   Authorization-Wert `Bearer <REVENUECAT_WEBHOOK_AUTH_TOKEN>` verwenden.
   Den gleichen Token als serverseitige Vercel-Variable speichern.
4. Serverseitig in Vercel setzen: `REVENUECAT_SECRET_API_KEY`,
   `REVENUECAT_WEBHOOK_AUTH_TOKEN`, `REVENUECAT_PRO_ENTITLEMENT=pro` und
   `REVENUECAT_TEAM_ENTITLEMENT=team`. In Codemagic nur den öffentlichen
   RevenueCat Apple SDK Key als `VITE_REVENUECAT_IOS_API_KEY` sowie die beiden
   Entitlement-Namen setzen. Den Secret API Key niemals als `VITE_`-Variable
   eintragen oder ins Repository committen.
5. Sandbox/TestFlight-Käufe, Verlängerung, Ablauf, Wiederherstellung und
   Abo-Verwaltung testen. Nach einem Kauf muss RevenueCat das aktive
   Entitlement serverseitig bestätigen; der Nutzerplan wird nicht allein
   anhand einer Client-Antwort freigeschaltet.

## Vor der Einreichung zu erledigen

### Muss vor einem Review geklärt bzw. umgesetzt werden

- [x] Native iOS-Käufe, Preis/Angebot, Käufe wiederherstellen und Apple-Aboverwaltung über RevenueCat; Stripe bleibt der Zahlungsweg der Web-App.
- [ ] Apple- und RevenueCat-Zugangsdaten, Produkte und Entitlements in App Store Connect/RevenueCat einrichten.
- [x] Käufe serverseitig über RevenueCat verifizieren und Webhook-Änderungen in das bestehende Planmodell synchronisieren.
- [x] Bestehende Abos werden nach ihrem Zahlungsanbieter verwaltet; native Käufe starten keinen zweiten Checkout für ein aktives Abo.
- [ ] Produkt-IDs, Preise, Laufzeiten und die Review-Informationen in App Store Connect konsistent zu den In-App-Käufen konfigurieren.
- [ ] Eine öffentliche Datenschutzerklärung und Support-Kontakt-URL bereitstellen; dieselben Angaben in App Store Connect eintragen.
- [ ] App-Privacy-Angaben anhand aller tatsächlich erhobenen Daten und SDKs ausfüllen; Datenpraktiken von Supabase, Stripe (Web), Push und ggf. KI-Diensten berücksichtigen.
- [ ] Kontolöschung in der App durchtesten und sicherstellen, dass sie das Konto und die zugehörigen Daten tatsächlich löscht.
- [ ] APNs-Schlüssel und Push-Capability einrichten; Registrierung, Empfang im Vordergrund/Hintergrund und Tap-Navigation mit einem TestFlight-Build auf einem echten iPhone prüfen.
- [ ] App-Store-Metadaten, Altersfreigabe, lokalisierte Beschreibung, Support-/Datenschutz-URLs und Screenshots für die geforderten Gerätegrößen erstellen.
- [ ] Export-Compliance-/Verschlüsselungsfragen in App Store Connect beantworten und Review-Zugang bzw. Testhinweise vorbereiten.

### Vor dem Upload

- [ ] Sicherstellen, dass der Codemagic-Workflow das iOS-Projekt erzeugt und synchronisiert; das generierte Projekt muss nicht versioniert werden, wenn der Workflow es reproduzierbar erstellt.
- [ ] Produktions-Build ohne Entwicklungsserver und ohne lokale Test- oder Geheimnisse erstellen.
- [ ] Anmeldung, Registrierung, Passwort-Wiederherstellung, Kontolöschung und relevante Berechtigungsdialoge im Review-Build testen.
- [ ] StoreKit-Käufe und Wiederherstellung mit Apples Sandbox- bzw. TestFlight-Testern durchspielen.
- [ ] Datenschutzangaben, Abonnementbedingungen, Preise und tatsächliche App-Funktionen nochmals abgleichen.

## Einschränkung dieser Vorbereitung

Diese Checkliste ist keine App-Store-Freigabe. Die Zahlungsabläufe sind im
Repository implementiert, müssen aber nach Einrichtung der Apple-Produkte und
RevenueCat-Konfiguration in Sandbox/TestFlight geprüft werden. Der vorhandene
Codemagic-Workflow baut, signiert und lädt die iOS-App hoch; die Freigabe und
Store-Metadaten müssen weiterhin in App Store Connect erledigt werden.
