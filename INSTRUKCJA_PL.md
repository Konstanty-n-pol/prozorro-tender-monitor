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
| `EXCEL_TO` | adres dla agenta Excel (gdy inny niż `EMAIL_TO`) | nie |
| `ANTHROPIC_API_KEY` | klucz z console.anthropic.com, do wersji EN | dla wersji EN |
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

## Obserwowani zamawiający (DPA i inni)

Pole `buyers` na najwyższym poziomie `keywords.local.json` (obok `blocks`). Każdy przetarg tych zamawiających trafia do raportu niezależnie od słów kluczowych i w każdym statusie:

```json
"buyers": [
  { "edrpou": "44725823", "name": "DPA (MON)" }
]
```

- `edrpou`: kod ЄДРПОУ zamawiającego (44725823 = ДП МОУ «Агенція оборонних закупівель»).
- `name`: tytuł sekcji w raporcie.

Kolejnego zamawiającego dopisujesz jako nowy wiersz w tej liście, a potem wklejasz plik ponownie do sekretu `KEYWORDS_JSON`.

Jak to działa:
- Zbieranie rozpoznaje zamawiającego już w feedzie (pole `procuringEntity`), w tym samym przebiegu co słowa kluczowe. Nie ma drugiego skanu.
- Przetarg obserwowanego zamawiającego jest pobierany ponownie, gdy zmieni się w feedzie. Do raportu trafia tylko ważna zmiana: status, budżet, termin składania ofert, zwycięzca albo ukryty dostawca.
- W raporcie sekcja „🛡 DPA (MON)” jest na samej górze. Karty mają oznaczenia 🆕 Новий / 🔄 Змінено, a ⭐ pokazuje zgodność z Twoimi blokami (Starlink, Generatory, Drony…).
- „🔒 приховано” oznacza, że zwycięzca jest wybrany, ale jego nazwa nie jest opublikowana.
- Przetargi obserwowanych zamawiających nie są ukrywane po terminie składania ofert, bo zwycięzca i zmiany pojawiają się później.

### Dociągnięcie starszych przetargów (backfill)

Monitor śledzi obserwowanych zamawiających od chwili ich dodania. Starsze przetargi dociąga workflow **backfill** (Actions → backfill → Run workflow, pole „Ile dni wstecz”, domyślnie 30). Przegląda feed Prozorro od tej daty (dla 30 dni ok. 30–60 min), zapisuje przetargi zamawiających z `buyers` w każdym statusie i aktualizuje już zapisane. Zwykłych przetargów nie rusza, a punkt startu godzinowego zbierania zostaje bez zmian. Można go uruchomić ponownie bez duplikatów. Dociągnięte przetargi pojawią się w najbliższym raporcie jako 🆕.

## Agent Excel (podsumowanie mailem)

Workflow `excel` wysyła mailem plik `.xlsx` ze wszystkimi przetargami z bazy z ostatnich N dni. Arkusze:

| Arkusz | Zawartość |
|---|---|
| Podsumowanie | liczba i suma budżetów na blok, obserwowani zamawiający, top 10 zamawiających i zwycięzców |
| Przetargi | przetargi z bloków słów: blok, kategorie, numer (link), tytuł, zamawiający, budżet, termin, status, CPV, zwycięzca |
| DPA (MON) | przetargi obserwowanych zamawiających, z kolumnami: zgodne z blokami, dostawca ukryty, ostatnia zmiana |
| Zwycięzcy | każdy zwycięzca z nazwą: EDRPOU, kwota, data, czyli gotowa lista konkurencji |

Kiedy działa:
- **Automatycznie:** w poniedziałki ok. 08:40 (czas kijowski), za ostatnie 7 dni.
- **Ręcznie:** zakładka Actions → `excel` → **Run workflow**. Wpisz adres e-mail i liczbę dni (1–366).

Dokąd wysyła: adres wpisany przy ręcznym uruchomieniu, w przeciwnym razie sekret `EXCEL_TO`, a jeśli go nie ma, `EMAIL_TO`. Kilka adresów oddziel przecinkiem. Adres wpisany ręcznie jest widoczny w historii uruchomień publicznego repo. Stałego odbiorcę lepiej wpisać jako sekret `EXCEL_TO`.

Daty w pliku są w czasie kijowskim, a sumy obejmują tylko kwoty w UAH.

Lokalnie: `npm run excel -- --days 30 --to adres@gmail.com` albo `npm run excel -- --dry --out plik.xlsx` (sam plik, bez wysyłki).

## Wersja angielska z kwotami w EUR

Po zbudowaniu Excela (raport dzienny i agent tygodniowy) monitor tworzy jego kopię po angielsku, z kwotami w EUR obok kwot w UAH, i dołącza ją do tego samego maila jako `*_EN.xlsx`. Prompt, według którego to zbudowano, leży w `docs/prompts/prompt_agent_tlumaczenie_EN_EUR.txt`.

Włączenie:
1. Klucz API z https://console.anthropic.com → sekret `ANTHROPIC_API_KEY`.
2. W `keywords.local.json`: `"translate": { "enabled": true, "currency": "EUR" }`, a potem wklejenie pliku do sekretu `KEYWORDS_JSON`.

Jak to działa:
- **Kurs:** oficjalny kurs NBU z dnia raportu (bank.gov.ua). Liczy go kod, bez modelu. Kurs, datę i źródło wpisuję w pierwszym wierszu każdego arkusza albo pod tytułem arkusza Summary. Inne waluty przeliczam przez UAH.
- **Stałe teksty** (nagłówki, statusy, jednostki, nazwy arkuszy) tłumaczy mapa w kodzie (`src/translate/glossary.ts`), bez modelu.
- **Wolne teksty** (tytuły, pozycje, zamawiający, zwycięzcy, zmiany, nazwy bloków) idą do modelu `claude-haiku-5-5`, ale tylko unikalne i tylko te, których nie ma w cache (tabela `translations` w Neon). Nazwy zamawiających i zwycięzców powtarzają się, więc z czasem prawie wszystko pochodzi z cache.
- **Bez tłumaczenia:** numery przetargów, linki, CPV, EDRPOU, liczby, daty i słowa kluczowe.
- **Log uruchomienia** pokazuje: liczbę unikalnych tekstów, ile z cache, ile wysłanych, tokeny wejścia/wyjścia.

Gdy coś nie działa, raport i tak wychodzi:
- **brak klucza albo błąd API:** idzie tylko wersja UA, a mail dostaje dopisek;
- **NBU niedostępny:** użyty jest ostatni zapisany kurs (tabela `fx_rates`), z oznaczeniem;
- **zła odpowiedź modelu:** jedna ponowna próba, potem w komórce zostaje oryginał (i nie trafia do cache).

Koszt (szacunek): Haiku kosztuje 0,10 USD za 1 mln tokenów wejścia i 0,50 USD za 1 mln tokenów wyjścia. Dzień z ok. 500 przetargami to ok. 2 centy USD, zwykły dzień z cache poniżej 1 centa, czyli łącznie poniżej 0,50 USD miesięcznie. Dokładne liczby tokenów są w logu każdego uruchomienia.

## Baza danych: migracje

Kod sam aktualizuje bazę przy każdym uruchomieniu (`initDb` w `src/db/models.ts`): tworzy brakujące tabele i dodaje nowe kolumny poleceniami `ADD COLUMN IF NOT EXISTS`. Istniejące dane zostają, a ponowne uruchomienie niczego nie psuje. Nic nie musisz robić ręcznie.

Tabele dla wersji EN: `translations` (cache tłumaczeń) i `fx_rates` (kursy NBU).

Kolumny dodane dla DPA w tabeli `tenders`: `watched_buyer` (EDRPOU obserwowanego zamawiającego, z indeksem), `supplier_hidden`, `changed_at`, `change_note`. Dodany jest też indeks na `procuring_entity_edrpou`.

## Alert awaryjny

Jeśli przyjdzie „⚠️ Збір тендерів не відпрацьовував…”:
1. Actions → `collect` → ostatni przebieg → czerwony krok → przeczytaj błąd.
2. Najczęstsze przyczyny: Neon uśpiony / limit, chwilowa awaria API Prozorro (samo przejdzie), wyłączone harmonogramy.
3. Uruchom `collect` ręcznie. Nic nie ginie: monitor pamięta pozycję w feedzie.

## Zwycięzcy i ceny (przetargi z bloków)

Trafiony przetarg zostaje w bazie także po terminie ofert. Kiedy w feedzie zmieni status (aukcja, kwalifikacja, wybór zwycięzcy), zbieranie pobiera go ponownie i zapisuje zwycięzcę, kwotę umowy i ceny pozycji. Do raportu trafia tylko wybór zwycięzcy: sekcja „Визначено переможця” w Telegramie i arkusz **Rozstrzygnięte** w Excelu. Kroki pośrednie zapisują się po cichu.

Każdy arkusz raportu ma kolumny **Kwota zwycięzcy**, **Cena jedn.** i **Źródło ceny**:
- `umowa`: cena za jednostkę z podpisanej umowy (przetargi konkurencyjne zwykle ją podają),
- `wyliczona`: kwota zwycięzcy ÷ ilość, tylko gdy przetarg ma jedną pozycję (typowe dla zakupów bez przetargu),
- puste: brak umowy albo kilka pozycji bez cen w umowie.

Ceny dotyczą przetargów zapisanych od 18.12.2026. Starszych przetargów z bloków monitor nie ma (patrz Ograniczenia).

## Grupy produktów i modele (podsumowanie tygodniowe)

Poniedziałkowe podsumowanie ma dwa arkusze do analizy tego, co faktycznie kupują. Obejmują pozycje przetargów z bloków, które pojawiły się albo dostały zwycięzcę w danym tygodniu:

| Arkusz | Co zawiera |
|---|---|
| Grupy produktów | grupa = blok › kategoria (› klasa mocy dla generatorów i magazynów energii, np. „Generatory › Diesel › 5–10 kW”); liczba pozycji i przetargów, ilość w sztukach, mediana / min / max ceny jedn. (UAH), liczba zwycięzców, najczęstszy zwycięzca i zamawiający, najczęstsze modele, przykładowe opisy |
| Modele (kandydaci) | marka i model wyciągnięte z opisu pozycji (np. „DEYE SUN-6K”, „Starlink Mini”), z ceną i zwycięzcami; to lista kandydatów do ręcznego wyboru, nie gotowy katalog |

Plan: przez miesiąc obserwujemy grupy, potem wybieramy 10–20 modeli i porównujemy ich ceny w Prozorro z cenami zakupu.

## Ograniczenia

- GitHub wyłącza harmonogramy po 60 dniach bez aktywności w repo: raz na 2 miesiące zrób dowolny commit.
- Monitor bierze nowe przetargi otwarte (active.tendering/enquiries) oraz zakupy bez przetargu (z nazwą zwycięzcy). Raz zapisane przetargi śledzi dalej aż do zwycięzcy. Historii sprzed uruchomienia nie dociąga: oficjalny feed nie podaje tytułów ani CPV, więc dla 6–12 miesięcy trzeba by osobno pobrać miliony przetargów.
- Feed jest pobierany razem z danymi zamawiającego, więc każda strona jest większa (ok. 2 MB na 1000 rekordów). Przy kilku tysiącach zmian na przebieg to wciąż kilka minut.
- Obserwowani zamawiający są śledzeni od momentu włączenia. Starsze przetargi dociąga ręcznie workflow backfill (patrz wyżej).
- Tylko Prozorro. SmartTender to platforma w systemie Prozorro, więc jego przetargi są już w feedzie. TED/UNGM wymagają osobnego źródła.
