-- Synthetic data. setseed makes every fresh database identical, so dry-run numbers repeat across demos.
-- Objects belong to poistenie_owner (00-roles.sh): mcp_agent reads them and changes them only through change_control.
SET ROLE poistenie_owner;
SET search_path = poistenie;
SELECT setseed(0.4242);

INSERT INTO region (kod, nazov, koeficient) VALUES
  ('BA', 'Bratislavský kraj', 1.20),
  ('TT', 'Trnavský kraj', 1.00),
  ('TN', 'Trenčiansky kraj', 0.95),
  ('NR', 'Nitriansky kraj', 0.95),
  ('ZA', 'Žilinský kraj', 1.00),
  ('BB', 'Banskobystrický kraj', 0.95),
  ('PO', 'Prešovský kraj', 0.90),
  ('KE', 'Košický kraj', 1.05);

INSERT INTO bonus_malus_trieda (trieda, poradie, koeficient) VALUES
  ('M2', 1, 1.50), ('M1', 2, 1.25), ('Z', 3, 1.00),
  ('B1', 4, 0.95), ('B2', 5, 0.90), ('B3', 6, 0.85), ('B4', 7, 0.80), ('B5', 8, 0.75),
  ('B6', 9, 0.70), ('B7', 10, 0.65), ('B8', 11, 0.60), ('B9', 12, 0.55), ('B10', 13, 0.50);

INSERT INTO sprostredkovatel (kod, nazov, aktivny) VALUES
  ('SP001', 'Finančná brána s.r.o.', true),
  ('SP002', 'Istota Partners s.r.o.', true),
  ('SP003', 'Poradca Dunaj s.r.o.', true),
  ('SP004', 'TatraFin Consulting a.s.', true),
  ('SP005', 'Rodinné financie s.r.o.', true),
  ('SP006', 'Auto Kryt s.r.o.', true),
  ('SP007', 'Východná finančná s.r.o.', true),
  ('SP008', 'Malý maklér, Ing. Pavol Kret', true),
  ('SP009', 'Stredoslovenská poradenská s.r.o.', true),
  ('SP010', 'Bezpečný domov s.r.o.', true),
  ('SP011', 'Záhorie Finance s.r.o.', false),
  ('SP012', 'Novum Broker s.r.o.', true);

INSERT INTO produkt (kod, nazov, typ, zakladna_sadzba, sadzba_provizie) VALUES
  ('PZP_STANDARD', 'PZP Štandard', 'PZP', 180.00, 0.1500),
  ('PZP_PLUS', 'PZP Plus s asistenciou', 'PZP', 220.00, 0.1500),
  ('HAV_KOMFORT', 'Havarijné poistenie Komfort', 'HAV', 35.00, 0.1200),
  ('DOM_DOMOV', 'Poistenie nehnuteľnosti Domov', 'DOM', 1.20, 0.1800),
  ('DOM_BYT', 'Poistenie domácnosti Byt', 'DOM', 0.90, 0.1800),
  ('ZIV_ISTOTA', 'Životné poistenie Istota', 'ZIV', 600.00, 0.1200),
  ('ZIV_RIZIKO', 'Rizikové životné poistenie', 'ZIV', 300.00, 0.1200);

-- 400 clients; the age spread covers every band of fn_koeficient_veku, including 70+.
INSERT INTO klient (meno, priezvisko, datum_narodenia, region_kod, email, telefon, vytvoreny)
SELECT m.meno,
       m.priezvisko,
       date '2026-12-01' - (19 * 365 + floor(random() * 66 * 365))::int,
       (ARRAY['BA','BA','TT','TN','NR','ZA','BB','PO','KE','KE'])[1 + floor(random() * 10)::int],
       lower(translate(m.meno || '.' || m.priezvisko, 'áäčďéíĺľňóôŕšťúýžÁČĎÉÍĽŇÓŠŤÚÝŽ', 'aacdeillnoorstuyzACDEILNOSTUYZ'))
         || g || '@example.com',
       '+421 9' || lpad((floor(random() * 100000000))::int::text, 8, '0'),
       date '2021-01-01' + floor(random() * 2100)::int
  FROM generate_series(1, 400) AS g
  CROSS JOIN LATERAL (
    SELECT CASE WHEN random() < 0.5
             THEN (ARRAY['Peter','Martin','Jozef','Ján','Michal','Tomáš','Lukáš','Marek','Juraj','Andrej','Milan','Pavol'])[1 + floor(random() * 12)::int]
             ELSE (ARRAY['Mária','Jana','Eva','Zuzana','Katarína','Lucia','Monika','Veronika','Anna','Martina','Ivana','Simona'])[1 + floor(random() * 12)::int]
           END AS meno,
           g AS dep  -- referencing g makes the subquery run per row, not once
  ) AS n
  CROSS JOIN LATERAL (
    SELECT n.meno, n.dep,
           CASE WHEN n.meno ~ 'a$'
             THEN (ARRAY['Kováčová','Horváthová','Vargová','Tóthová','Nagyová','Baloghová','Szabóová','Molnárová','Lukáčová','Novotná','Kráľová','Hudáková'])[1 + floor(random() * 12)::int]
             ELSE (ARRAY['Kováč','Horváth','Varga','Tóth','Nagy','Balogh','Szabó','Molnár','Lukáč','Novotný','Kráľ','Hudák'])[1 + floor(random() * 12)::int]
           END AS priezvisko
  ) AS m;

-- 820 contracts: 700 spread over 2022-01 to 2026-11, then 120 in 2026 H2 sold mostly by
-- three intermediaries, so some months cross the commission-bonus threshold.
INSERT INTO zmluva (cislo, klient_id, produkt_id, sprostredkovatel_id, uzatvorena, zaciatok, koniec, stav, frekvencia, suma_poistenia)
SELECT 'ZM' || (2026000000 + g)::text,
       1 + floor(random() * 400)::int,
       x.produkt_id,
       CASE WHEN g > 700 THEN (ARRAY[3,3,3,8,8,4])[1 + floor(random() * 6)::int]
            WHEN random() < 0.12 THEN NULL
            ELSE 1 + floor(random() * 12)::int END,
       x.uzatvorena,
       x.uzatvorena + floor(random() * 10)::int,
       NULL,
       'AKTIVNA',
       (ARRAY['MESACNE','MESACNE','MESACNE','STVRTROCNE','STVRTROCNE','POLROCNE','ROCNE','ROCNE'])[1 + floor(random() * 8)::int],
       CASE x.produkt_id
         WHEN 3 THEN round((8000 + random() * 52000)::numeric, -2)
         WHEN 4 THEN round((120000 + random() * 280000)::numeric, -3)
         WHEN 5 THEN round((20000 + random() * 60000)::numeric, -3)
         WHEN 6 THEN round((20000 + random() * 80000)::numeric, -3)
         WHEN 7 THEN round((20000 + random() * 80000)::numeric, -3)
       END
  FROM generate_series(1, 820) AS g
  CROSS JOIN LATERAL (
    SELECT (ARRAY[1,1,1,2,2,3,3,4,4,5,5,6,7])[1 + floor(random() * 13)::int] AS produkt_id,
           CASE WHEN g > 700 THEN date '2026-06-01' + floor(random() * 175)::int
                ELSE date '2022-01-01' + floor(random() * 1790)::int END AS uzatvorena,
           g AS dep
  ) AS x;

-- Some contracts already ended.
UPDATE zmluva
   SET stav = 'UKONCENA', koniec = zaciatok + 365
 WHERE id % 13 = 0 AND zaciatok < date '2025-06-01';

-- Vehicles for motor contracts; roughly every tenth is electric.
INSERT INTO vozidlo (zmluva_id, ecv, vin, palivo, vykon_kw, rok_vyroby)
SELECT z.id,
       (ARRAY['BA','BL','TT','TN','NR','ZA','BB','PO','KE','SC'])[1 + floor(random() * 10)::int]
         || lpad(floor(random() * 1000)::int::text, 3, '0')
         || chr(65 + floor(random() * 26)::int) || chr(65 + floor(random() * 26)::int),
       'TMB' || upper(substr(md5(z.id::text), 1, 14)),
       (ARRAY['BENZIN','BENZIN','BENZIN','BENZIN','NAFTA','NAFTA','NAFTA','HYBRID','ELEKTRO','LPG'])[1 + floor(random() * 10)::int],
       40 + floor(random() * 150)::int,
       2008 + floor(random() * 18)::int
  FROM zmluva z
  JOIN produkt p ON p.id = z.produkt_id
 WHERE p.typ IN ('PZP', 'HAV');

-- Electric cars have no tiny engines; keep the data plausible.
UPDATE vozidlo SET vykon_kw = greatest(vykon_kw, 70) WHERE palivo = 'ELEKTRO';

INSERT INTO bonus_malus (zmluva_id, trieda, platne_od)
SELECT z.id,
       t.trieda,
       greatest(z.zaciatok, date '2025-01-01' + floor(random() * 600)::int)
  FROM zmluva z
  JOIN produkt p ON p.id = z.produkt_id
  CROSS JOIN LATERAL (SELECT 1 + floor(random() * 13)::int AS poradie, z.id AS dep) AS r
  JOIN bonus_malus_trieda t ON t.poradie = r.poradie
 WHERE p.typ = 'PZP';

-- Instalments for 2026 through the real procedure, then drop those before a contract started.
CALL sp_generuj_predpisy(2026);
DELETE FROM predpis p USING zmluva z
 WHERE z.id = p.zmluva_id AND p.obdobie_do < z.zaciatok;

-- Payments: most instalments due before 2026-11-25 are paid, some partially, some not at all.
INSERT INTO platba (predpis_id, datum, suma, sposob)
SELECT p.id,
       p.splatnost - floor(random() * 10)::int,
       CASE WHEN r.v < 0.03 THEN round(p.suma / 2, 2) ELSE p.suma END,
       (ARRAY['PREVOD','PREVOD','INKASO','INKASO','KARTA','HOTOVOST'])[1 + floor(random() * 6)::int]
  FROM predpis p
  CROSS JOIN LATERAL (SELECT random() AS v, p.id AS dep) AS r
 WHERE p.splatnost < date '2026-11-25'
   AND r.v < CASE WHEN p.splatnost < date '2026-09-01' THEN 0.995 ELSE 0.88 END;

CALL sp_vytvor_upomienky(date '2026-11-30');

-- 2026 claims with a realistic reporting delay: most within 10 days, some late.
INSERT INTO poistna_udalost (zmluva_id, datum_udalosti, datum_nahlasenia, typ, stav, odhad_skody, vyplatene, datum_uzavretia, oneskorene_nahlasenie)
SELECT c.zmluva_id,
       c.datum_udalosti,
       c.datum_udalosti + c.oneskorenie,
       c.typ,
       c.stav,
       c.odhad,
       CASE WHEN c.stav = 'UZAVRETA' THEN round(c.odhad * (0.6 + random() * 0.4)::numeric, 2) ELSE 0 END,
       CASE WHEN c.stav IN ('UZAVRETA', 'ZAMIETNUTA') THEN c.datum_udalosti + c.oneskorenie + 5 + floor(random() * 80)::int END,
       c.oneskorenie > 15
  FROM (
    SELECT z.id AS zmluva_id,
           greatest(z.zaciatok, date '2026-01-01') + floor(random() * (date '2026-11-15' - greatest(z.zaciatok, date '2026-01-01')))::int AS datum_udalosti,
           CASE WHEN random() < 0.7 THEN floor(random() * 11)::int
                WHEN random() < 0.66 THEN 11 + floor(random() * 20)::int
                ELSE 31 + floor(random() * 30)::int END AS oneskorenie,
           CASE p.typ
             WHEN 'PZP' THEN (ARRAY['MAJETOK','MAJETOK','MAJETOK','ZDRAVIE'])[1 + floor(random() * 4)::int]
             WHEN 'HAV' THEN (ARRAY['MAJETOK','MAJETOK','SKLO','KRADEZ'])[1 + floor(random() * 4)::int]
             WHEN 'DOM' THEN (ARRAY['ZATOPENIE','ZATOPENIE','KRADEZ','POZIAR','SKLO'])[1 + floor(random() * 5)::int]
             ELSE (ARRAY['ZDRAVIE','ZDRAVIE','ZDRAVIE','UMRTIE'])[1 + floor(random() * 4)::int]
           END AS typ,
           (ARRAY['NAHLASENA','V_LIKVIDACII','V_LIKVIDACII','ZAMIETNUTA','UZAVRETA','UZAVRETA','UZAVRETA','UZAVRETA'])[1 + floor(random() * 8)::int] AS stav,
           round((CASE p.typ WHEN 'PZP' THEN 300 + random() * random() * 6000
                             WHEN 'HAV' THEN 200 + random() * random() * 5000
                             WHEN 'DOM' THEN 100 + random() * random() * 2500
                             ELSE 500 + random() * random() * 5000 END)::numeric, 2) AS odhad
      FROM generate_series(1, 200) AS g
      CROSS JOIN LATERAL (SELECT 1 + floor(random() * 700)::int + (g * 0) AS zid) AS pick
      JOIN zmluva z ON z.id = pick.zid
      JOIN produkt p ON p.id = z.produkt_id
     WHERE z.zaciatok < date '2026-10-15'
  ) AS c;

-- Nothing is reported or closed after the demo's reference date.
UPDATE poistna_udalost
   SET datum_nahlasenia = date '2026-11-30',
       oneskorene_nahlasenie = date '2026-11-30' - datum_udalosti > 15
 WHERE datum_nahlasenia > date '2026-11-30';
UPDATE poistna_udalost SET datum_uzavretia = NULL WHERE datum_uzavretia > date '2026-11-30';
UPDATE poistna_udalost SET stav = 'V_LIKVIDACII', vyplatene = 0
 WHERE stav IN ('UZAVRETA', 'ZAMIETNUTA') AND datum_uzavretia IS NULL;

ANALYZE;
