# Gastzugänge für Termine

Pro- und Team-Nutzer können zu einem eigenen Termin Personen **ohne Account** per Link einladen.
Gäste geben nur einen Namen ein und sehen ausschließlich diesen einen Termin.

## Architektur

Es gibt kein eigenes Event-System: Gäste hängen an der bestehenden Tabelle `tasks`.

| Tabelle | Zweck |
|---|---|
| `task_guest_invites` | Einladungslink. Gespeichert wird nur der SHA-256-Hash des Tokens. |
| `task_guests` | Gastprofil: Name (pro Termin eindeutig), Rechte, Ablaufdatum |
| `task_guest_sessions` | Sitzungstoken eines Gasts (Hash) |
| `task_event_items` | „Aufgaben zum Termin“, die Mitglieder und Gäste übernehmen können |
| `tasks.enable_event_items` | Schalter für die Aufgaben, Standard aus (wie `enable_group_rsvp` bei der Abstimmung) |
| `task_comments.guest_id`, `task_votes.guest_id` | Kommentare und Zusagen von Gästen in den **bestehenden** Tabellen (`user_id` ist dafür nullable) |
| `guest_rate_limits` | Zähler für das Rate Limiting (Schlüssel gehasht) |

Die Migration läuft automatisch und nur einmal pro Datenbank (`ensureGuestSchema` → `schemaOnce`).
Bestehende Zeilen bleiben unverändert gültig.

- Server-Bibliothek: `api/_lib/guestAccess.js`
- Endpoint: `api/guest-access.js` (Route `/api/guest-access/*`)
- Gastansicht: `/gast/:token` → `frontend/src/pages/GuestEventPage.jsx`
- Organisator-Oberfläche: Termin → ⋮ → „Gast einladen…“ (`GuestAccessSheet.jsx`),
  Abschnitt „Gäste“ in der Termin-Detailansicht (`EventGuestsSection.jsx`)
- Plan-Feature: `guestAccess` (Pro, Team) in `api/_lib/plans.js` und `frontend/src/lib/plans.js`

## Aufgaben zum Termin

Die Aufgaben sind wie die Abstimmung optional und standardmäßig aus.
Eingeschaltet werden sie mit dem Schalter „Aufgaben (z. B. Mitbringliste) aktivieren“ beim Erstellen
oder Bearbeiten eines Termins. Das geht für jeden Termin, auch ohne Gruppe.
Umschalten dürfen der Ersteller und Personen mit Bearbeitungsrecht (`PUT /api/guest-access/items/settings`).
Bei Serien gilt der Schalter für die ganze Serie.

Die Aufgaben erscheinen als eigene Karte im Stil der Abstimmung (`EventItemsCard.jsx`):
in der Detailansicht direkt unter der Abstimmung, auf der Gastseite für Gäste mit `view_items`.
Ist die Funktion aus, ist die Karte unsichtbar und der Server lehnt Änderungen mit `409 items_disabled` ab.
Vorhandene Aufgaben bleiben gespeichert und sind beim erneuten Einschalten wieder da.

## Gastnamen

Ein Name darf pro Termin nur einmal vorkommen (Unique-Index `task_guests(task_id, LOWER(name))`).
Er darf auch nicht dem Namen des Organisators, eines Gruppenmitglieds oder einer freigegebenen Person entsprechen.
Ein vergebener Name wird **nie übernommen**: Der Beitritt endet mit `409 name_taken`, und es entsteht keine Sitzung.
So kann niemand, der einen Link hat, sich als ein anderer Gast ausgeben oder dessen Daten sehen.

Ein Gast bleibt nur über die Sitzung auf seinem Gerät angemeldet.
Wer sie verliert (anderes Gerät, Browserdaten gelöscht), bittet den Organisator, ihn zu entfernen und neu einzuladen.
Danach ist sein Name wieder frei. Namen abgelaufener Gäste werden beim nächsten Beitritt sofort frei.

## Link-Vorschau

Messenger (WhatsApp, iMessage, Telegram, Slack …) holen sich für die Vorschau
kein JavaScript. `vercel.json` leitet deshalb **jeden** Aufruf von `/gast/:token` an
`GET /api/guest-access/page/:token`. Die Funktion liefert die normale App-Seite
(`frontend/dist/index.html`, per `includeFiles` gebuendelt) und ersetzt im `<head>`
Titel und Beschreibung durch Open-Graph-Tags. (Eine Weiterleitung nur fuer Bots per
User-Agent greift nicht, weil das CDN `index.html` unabhaengig vom User-Agent cacht.)
Inhalt der Tags: „Einladung: <Titel>“, Vorname
des Organisators, Datum/Uhrzeit und „Tritt als Gast bei – ohne Account und ohne
App.“ Das Label des Links (z. B. der Name des Gasts) erscheint nie. Bei
ungültigen oder abgelaufenen Links kommt eine allgemeine Einladung. Menschen
bekommen wie bisher die App.

## Berechtigungen

Werden pro Einladung vergeben und können pro Gast angepasst werden. Jede Aktion wird **serverseitig**
geprüft (`perms.<key>` im Handler):
`view_event` (immer an), `view_participants`, `vote`, `comment`, `view_items`, `claim_items`,
`complete_own_items`, `view_notes`, `view_files`, `invite_guests`, `edit_event`.

Standard ist „Teilnehmen“: ansehen, Teilnehmerliste, zu- und absagen, kommentieren, Aufgaben übernehmen
und abhaken. Notizen, Dateien, Einladen und Bearbeiten sind ausgeschaltet.
Ein Gast, der weitere Gäste einlädt, kann höchstens seine eigenen Rechte und seine eigene Restlaufzeit weitergeben.

## Sicherheit

- Tokens: 32 Byte aus `crypto.randomBytes` (base64url). In der Datenbank liegen nur SHA-256-Hashes.
- Gast-Authentifizierung über `Authorization: Guest <token>`. Bearer-JWTs von Nutzern öffnen keine Gastsitzung und umgekehrt.
- Jede Abfrage prüft `expires_at > NOW()` für Gast **und** Einladung. Ein Widerruf löscht die Zeilen, dadurch ist der Token sofort wertlos.
- Rate Limits über Postgres, funktionieren über alle Serverless-Instanzen hinweg:
  60 Link-Aufrufe pro 10 Minuten und IP, 10 Beitritte pro 10 Minuten je IP und Link,
  120 Anfragen pro Minute und Gast, 20 Kommentare pro 10 Minuten.
- Dateien werden über kurzlebige (15 Minuten), an Gast und Datei gebundene JWTs ausgeliefert. Bei jedem Abruf werden Recht und Ablauf erneut geprüft.
- Gäste sehen vom Organisator nur den Vornamen und von Mitgliedern nur Name und Farbe. E-Mail-Adressen und Avatar-URLs werden nicht ausgeliefert.
- `/gast/*` wird mit `noindex` und `Referrer-Policy: no-referrer` ausgeliefert.

## Ablauf und Löschung

Laufzeiten: 24 Std., 3, 7, 14 oder 30 Tage oder ein eigenes Datum (höchstens 90 Tage).
Nach Ablauf, bei Widerruf durch den Organisator oder wenn der Gast seinen Zugang selbst beendet, wird gelöscht:

- Einladung, Gastprofil und Name, Sitzungen
- Kommentare und Zusagen des Gasts (`ON DELETE CASCADE`)

Übernommene Aufgaben werden wieder frei (`SET NULL`).
Termin, registrierte Teilnehmer und deren Daten werden **nie** angefasst.
Das physische Löschen übernehmen der Cron (`api/cron/notifications.js`, alle 10 Minuten) und gedrosselt auch normale Requests.

Widerrufen und Gäste entfernen ist immer erlaubt, auch nach einem Downgrade.
Links erstellen, erneuern und Rechte ändern ist nur mit Pro oder Team möglich.
Bestehende Links laufen nach einem Downgrade bis zu ihrem Ablauf weiter.

## Tests

```bash
npm test                                   # Unit- und Handler-Tests (ohne Datenbank)
TEST_DATABASE_URL=postgres://... npm test  # zusätzlich End-to-End gegen echte Postgres
```

Der End-to-End-Test (`tests/guest-access/integration.test.js`) deckt die Abnahmeszenarien 1–13 ab.
Er läuft in einem temporären Schema und weigert sich, gegen `DATABASE_URL` zu laufen.
In CI läuft alles über `.github/workflows/api-tests.yml` mit einem Postgres-Service.
