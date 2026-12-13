# BeeQu im Apple App Store

## Status im Repository

- Die App nutzt Capacitor (`com.beequ.app` / `BeeQu`). iOS verwendet `contentInset: "never"`; die Oberfläche berücksichtigt die Safe Areas über CSS.
- Die Store-App lädt ihre Web-Oberfläche aus dem IPA-Paket. `server.url` darf im Release-Build nicht auf die Website zeigen; die Web-App unter `beequ.de` bleibt davon unabhängig.
- Das iOS-Projekt wird mit `@capacitor/ios` erst auf macOS über `npm run ios:add` erzeugt.
- Die Preis-Seite startet den bestehenden Stripe-Checkout und das Stripe-Kundenportal. Pro und Team schalten digitale App-Funktionen frei. Diese Zahlungsstrecke darf nicht unverändert in einer iOS-App für Käufe digitaler Funktionen verwendet werden; dafür muss StoreKit / In-App Purchase integriert werden.
- Eine Kontolöschung ist in der Profilseite vorhanden. Vor der Einreichung muss der Ablauf auch in der nativen App geprüft werden.
- Push-Benachrichtigungen verwenden bereits das Capacitor-Push-Plugin. Für iOS müssen APNs und die Push-Capability in Apple Developer/Xcode eingerichtet und auf echten Geräten getestet werden.
- Die referenzierten App-Icons liegen unter `public/icons`. App-Store-Connect-Screenshots und die Store-Metadaten müssen separat erstellt werden.

## Voraussetzungen

- Apple Developer Account und App-Store-Connect-Zugriff
- macOS mit einer aktuellen Xcode-Version; iOS-Build, Signierung und Upload sind nicht auf Windows möglich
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
2. Push Notifications aktivieren und APNs-Key/Provisioning für das Backend einrichten, falls Push in Version 1 enthalten ist.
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
4. In App Store Connect zuerst den App-Eintrag mit der Bundle-ID
   `com.beequ.app` anlegen. In Codemagic die YAML-Konfiguration laden bzw.
   aktualisieren und den Workflow starten.

Ein erfolgreicher TestFlight-Upload bedeutet noch keine App-Store-Freigabe:
Abos, Datenschutzangaben, Metadaten und die App müssen weiterhin geprüft und
in App Store Connect zur Review eingereicht werden.

## Vor der Einreichung zu erledigen

### Muss vor einem Review geklärt bzw. umgesetzt werden

- [x] RevenueCat-/StoreKit-Abläufe im Frontend vorbereitet: Angebot laden, Kauf starten, Käufe wiederherstellen und Apple-Abos verwalten.
- [ ] Apple- und RevenueCat-Zugangsdaten, Produkte und Entitlements in App Store Connect/RevenueCat einrichten.
- [ ] Käufe über den Server mit RevenueCat verifizieren und den Storekit-/Abo-Status mit dem bestehenden Planmodell synchronisieren.
- [x] Die iOS-Oberfläche trennt Apple-Abos vom Stripe-Webcheckout; Stripe bleibt für Web-Käufe bestehen.
- [ ] Produkt-IDs, Preise, Laufzeiten und die Review-Informationen in App Store Connect konsistent zu den In-App-Käufen konfigurieren.
- [ ] Eine öffentliche Datenschutzerklärung und Support-Kontakt-URL bereitstellen; dieselben Angaben in App Store Connect eintragen.
- [ ] App-Privacy-Angaben anhand aller tatsächlich erhobenen Daten und SDKs ausfüllen; Datenpraktiken von Supabase, Stripe (Web), Push und ggf. KI-Diensten berücksichtigen.
- [ ] Kontolöschung in der App durchtesten und sicherstellen, dass sie das Konto und die zugehörigen Daten tatsächlich löscht.
- [ ] APNs-Konfiguration, Berechtigungsdialog und Push-Registrierung mit Produktions-Build auf einem echten iPhone prüfen.
- [ ] App-Store-Metadaten, Altersfreigabe, lokalisierte Beschreibung, Support-/Datenschutz-URLs und Screenshots für die geforderten Gerätegrößen erstellen.
- [ ] Export-Compliance-/Verschlüsselungsfragen in App Store Connect beantworten und Review-Zugang bzw. Testhinweise vorbereiten.

### Vor dem Upload

- [ ] `@capacitor/ios` und das erzeugte iOS-Projekt versioniert aufnehmen.
- [ ] Produktions-Build ohne Entwicklungsserver und ohne lokale Test- oder Geheimnisse erstellen.
- [ ] Anmeldung, Registrierung, Passwort-Wiederherstellung, Kontolöschung und relevante Berechtigungsdialoge im Review-Build testen.
- [ ] StoreKit-Käufe und Wiederherstellung mit Apples Sandbox- bzw. TestFlight-Testern durchspielen.
- [ ] Datenschutzangaben, Abonnementbedingungen, Preise und tatsächliche App-Funktionen nochmals abgleichen.

## Einschränkung dieser Vorbereitung

Diese Checkliste ist keine App-Store-Freigabe. Das iOS-Projekt, die StoreKit-Integration, die Apple-Signierung und der Upload stehen noch aus. Ohne Zugriff auf macOS/Xcode kann der iOS-Build hier nicht erzeugt oder auf einem iPhone validiert werden.
