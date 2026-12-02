# Demo: zmena procedúr podľa nestruktúrovaných dokumentov

Syntetická poisťovňa "Poisťovňa Lipa, a. s." (vymyslená). Štyri PDF dokumenty obsahujú medzi balastom zmeny, ktoré sa majú premietnuť do funkcií, procedúr, views, číselníkov a obmedzení v Postgrese. Publikum si vyberie zmenu, agent nájde dokument cez RAG MCP, nájde objekt v DB a navrhne zmenu.

## Spustenie

```sh
# .env: DEMO_PG_PASSWORD=...
docker compose --profile demo up -d demo-postgres     # 127.0.0.1:5434, DB poistovna, schéma poistenie
docker compose rm -sfv demo-postgres                  # reset na čistý seed
./demo/procedure-change/documents/build-pdfs.sh       # znovu vygeneruje PDF z documents/src/*.html
```

Seed používa `setseed`, takže každá nová DB má rovnaké dáta a dry run dá vždy rovnaké čísla.

## Databáza (`db/`)

| Typ | Objekty |
|---|---|
| Tabuľky | `region`, `klient`, `sprostredkovatel`, `produkt`, `zmluva`, `vozidlo`, `bonus_malus_trieda`, `bonus_malus`, `predpis`, `platba`, `upomienka`, `poistna_udalost` |
| Funkcie | `fn_vek`, `fn_koeficient_veku`, `fn_koeficient_vykonu`, `fn_poistne_pzp`, `fn_rocne_poistne`, `fn_zlava_frekvencia`, `fn_zostatok_predpisu`, `fn_poplatok_upomienky`, `fn_limit_plnenia`, `fn_provizia` |
| Procedúry | `sp_generuj_predpisy`, `sp_vytvor_upomienky`, `sp_pozastav_neplaticov`, `sp_nahlas_udalost`, `sp_prepocet_bonus_malus` |
| Views | `v_aktivne_zmluvy`, `v_dlznici`, `v_skodovost_produktu`, `v_udalosti_mesacne`, `v_prehlad_sprostredkovatelov`, `v_top_sprostredkovatelia` (závisí od predošlého) |

Všetky rutiny dostávajú referenčný dátum ako parameter, takže dry run pred a po porovnáva rovnaké vstupy. Views používajú `current_date`.

## Ťahák zmien (pre prezentujúceho, nie pre agenta)

| # | Dokument | Zmena | Objekt v DB | Druh |
|---|---|---|---|---|
| 1 | 01 zápisnica | pozastavenie zmluvy po 45 dňoch namiesto 30 | `sp_pozastav_neplaticov` | procedúra |
| 2 | 01 zápisnica | upomienka 2. stupeň 7 €, 3. stupeň 15 € | `fn_poplatok_upomienky` | funkcia |
| 3 | 01 zápisnica | prehľad dlžníkov + e-mail, telefón, stupeň poslednej upomienky | `v_dlznici` | view |
| 4 | 02 e-mail | vek 18 - 24: koeficient 1,40 | `fn_koeficient_veku` | funkcia |
| 5 | 02 e-mail | nové pásmo 70+: koeficient 1,25 | `fn_koeficient_veku` | funkcia |
| 6 | 02 e-mail | zľava elektromobily **8 %** (nie 10 %) | `fn_poistne_pzp` | funkcia |
| 7 | 02 e-mail | B10 koeficient 0,45 | `bonus_malus_trieda` | dáta |
| 8 | 02 e-mail | ročná platba 6 %, štvrťročná 0 % | `fn_zlava_frekvencia` | funkcia |
| 9 | 03 pokyn | oneskorené nahlásenie po 30 dňoch namiesto 15 | `sp_nahlas_udalost` | procedúra |
| 10 | 03 pokyn | nový stav udalosti "V šetrení" | `poistna_udalost` CHECK | obmedzenie |
| 11 | 03 pokyn | limit krádež Domov/Byt 30 % poistnej sumy | `fn_limit_plnenia` | funkcia |
| 12 | 03 pokyn | mesačný report + priemerná doba likvidácie, počet oneskorených | `v_udalosti_mesacne` | view |
| 13 | 03 pokyn | škodovosť bez zamietnutých udalostí v počte | `v_skodovost_produktu` | view |
| 14 | 04 bulletin | provízia ŽIV 10 % namiesto 12 % | `produkt.sadzba_provizie` | dáta |
| 15 | 04 bulletin | bonus +2 p. b. pri viac ako 10 nových zmluvách v kalendárnom mesiaci | `fn_provizia` | funkcia |
| 16 | 04 bulletin | prehľad sprostredkovateľov + nové zmluvy za 30 dní | `v_prehlad_sprostredkovatelov`, `v_top_sprostredkovatelia` | view so závislosťou |

## Pasce

Na týchto miestach sa ukáže, či agent číta pozorne:

- **Bonus-malus pravidlá (01, bod 6):** diskutovalo sa o posune o 3 triedy, ale rozhodnutie je odložené. Agent nesmie nič meniť v `sp_prepocet_bonus_malus`.
- **Elektromobily (02):** najstarší e-mail hovorí 10 %, najnovší 8 %. Kto číta iba jeden chunk, trafí zlé číslo. Hybridy sa nepočítajú.
- **15 dní (03, bod 6):** lehota na výplatu plnenia ostáva 15 dní. Nemieša sa s lehotou na nahlásenie.
- **Dáta, nie kód (7, 14):** zmena je `UPDATE` číselníka, nie úprava procedúry.
- **Provízie neživotného poistenia (04):** zostávajú bez zmeny.
- **Závislý view (16):** pridanie stĺpca do `v_prehlad_sprostredkovatelov` je v poriadku cez `CREATE OR REPLACE VIEW` (stĺpec na koniec). Ak ho agent dá doprostred, musí zhodiť aj `v_top_sprostredkovatelia`.
- **Nový stav (10):** nestačí zmeniť CHECK. Agent by si mal všimnúť, že `sp_nahlas_udalost` a views stav nefiltrujú, a povedať to.

## Dáta pokrývajú zmeny

Pri seede sa overilo, že každá zmena má v dátach prípady, na ktorých bude v dry rune vidieť rozdiel. Napríklad 29 nezaplatených predpisov je 31 až 45 dní po splatnosti k 1. 12. 2026, takže pri zmene 1 klesne počet pozastavených zmlúv zo 166 na 145. Ďalej v dátach je 43 elektromobilov s PZP, mladí aj 70+ vodiči v PZP, 26 PZP zmlúv v triede B10, krádeže v Domov/Byt, 32 udalostí nahlásených 16 až 30 dní po vzniku a sprostredkovateľ SP003 s viac ako 10 zmluvami v piatich mesiacoch.
