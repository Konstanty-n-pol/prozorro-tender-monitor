# Monitor przetargów Prozorro: instrukcja (PL)

Na bazie: https://github.com/KazymyrYan/prozorro-tender-monitor (licencja MIT), rozbudowany o:
- raport e-mailem (Gmail) obok Telegrama albo zamiast niego,
- osobne słowa, wykluczenia, kody CPV i kategorie dla każdego bloku (`src/filter/blocks.ts`).

Co robi: zbiera nowe przetargi z Prozorro (harmonogram co godzinę, w praktyce co 3–5 h) i filtruje je według 6 bloków:
BESS / fotowoltaika, Generatory, Starlink, Drony, Automatyka / Robotyka, Rozdzielnice SN/WN. W dni robocze po 08:30 czasu kijowskiego
(07:30 CET) wysyła raport mailem i/lub na Telegram.

## Sekrety (GitHub → Settings → Secrets and variables → Actions)

| Nazwa | Skąd | Wymagany |
|---|---|---|
| `DATABASE_URL` | neon.tech → projekt → Connection string | tak |
| `KEYWORDS_JSON` | cała zawartość `keywords.local.json` | tak |
| `SMTP_USER` | Twój adres Gmail | dla maila |
| `SMTP_PASS` | hasło aplikacji Gmail (16 znaków), NIE zwykłe hasło | dla maila |
| `EMAIL_TO` | adres odbiorcy (kilka: po przecinku) | dla maila |
| `TELEGRAM_BOT_TOKEN` | @BotFather → `/newbot` | dla Telegrama |
| `TELEGRAM_CHAT_ID` | `https://api.telegram.org/bot<TOKEN>/getUpdates` → `chat.id` | dla Telegrama |

Wystarczy jeden kanał: mail albo Telegram.

Hasło aplikacji Gmail: konto Google → Bezpieczeństwo → Weryfikacja dwuetapowa (musi być włączona) → Hasła do aplikacji → utwórz „Prozorro”.

## Pierwsze uruchomienie

1. Actions → włącz workflowy.
2. `collect` → *Run workflow*. Pierwszy przebieg cofa się o 24 h i trwa kilka–kilkanaście minut.
3. `report` → *Run workflow*. Ręczne uruchomienie wysyła raport od razu.
4. Sprawdź skrzynkę i Telegram.

## Zmiana słów kluczowych

Edytuj `keywords.local.json` i wklej go ponownie do sekretu `KEYWORDS_JSON`
(albo: `gh secret set KEYWORDS_JSON < keywords.local.json`).
Plik celowo nie trafia do publicznego repo (`.gitignore`), żeby nikt nie widział, czego szukasz.

Składnia bloku:

| Pole | Znaczenie |
|---|---|
| `keywords` | frazy po ukraińsku; `stem*` = końcówka do 4 liter, `stem**` = dowolne przedłużenie (jak wyszukiwanie fragmentu), słowa frazy w dowolnej kolejności |
| `exclude` | frazy odrzucające: w tytule odrzucają cały przetarg dla tego bloku, w pozycji tylko tę pozycję |
| `cpv` | kody, które same wystarczą, żeby przetarg trafił do bloku (z podkodami) |
| `cpvExclude` | pozycje z tymi kodami nie liczą się dla bloku (np. paliwo do generatorów) |
| `cpvPrefixes` | przy dopasowaniu tylko po słowie przetarg musi mieć pozycję z CPV zaczynającym się od tych cyfr (np. `31`, `09`) |
| `minAmount` | przetargi z budżetem poniżej tej kwoty (UAH) są pomijane; bez budżetu przechodzą |
| `weak` | słowa „słabe”: przetarg przychodzi z ⚪ na końcu sekcji |
| `categories` | etykiety na karcie (słowa lub CPV), np. Diesel / Awaryjne / Serwis |

## Alert awaryjny

Jeśli przyjdzie „⚠️ Збір тендерів не відпрацьовував…”:
1. Actions → `collect` → ostatni przebieg → czerwony krok → przeczytaj błąd.
2. Najczęstsze przyczyny: Neon uśpiony / limit, chwilowa awaria API Prozorro (samo przejdzie), wyłączone harmonogramy.
3. Uruchom `collect` ręcznie. Nic nie ginie: monitor pamięta pozycję w feedzie.

## Ograniczenia

- GitHub wyłącza harmonogramy po 60 dniach bez aktywności w repo: raz na 2 miesiące zrób dowolny commit.
- Monitor bierze przetargi otwarte (active.tendering/enquiries) oraz zakupy bez przetargu (z nazwą zwycięzcy).
- Tylko Prozorro. SmartTender to platforma w systemie Prozorro, więc jego przetargi są już w feedzie. TED/UNGM wymagają osobnego źródła.
