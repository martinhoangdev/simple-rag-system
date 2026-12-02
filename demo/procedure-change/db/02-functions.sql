-- Functions and procedures the demo agent finds and changes.
-- Every routine takes its reference date as a parameter (no now()), so a dry run compares
-- the old and new definition on identical inputs.
-- Objects belong to poistenie_owner (00-roles.sh): mcp_agent reads them and changes them only through change_control.
SET ROLE poistenie_owner;
SET search_path = poistenie;

-- Age in whole years at a given date.
CREATE FUNCTION fn_vek(p_datum_narodenia date, p_k_datumu date)
RETURNS int
LANGUAGE sql IMMUTABLE
AS $$
  SELECT extract(year FROM age(p_k_datumu, p_datum_narodenia))::int
$$;

-- PZP age factor of the driver (holder).
CREATE FUNCTION fn_koeficient_veku(p_vek int)
RETURNS numeric
LANGUAGE plpgsql IMMUTABLE
AS $$
BEGIN
  IF p_vek < 18 THEN
    RAISE EXCEPTION 'Poistnik musi mat aspon 18 rokov, ma %', p_vek;
  END IF;

  RETURN CASE
    WHEN p_vek <= 24 THEN 1.35
    WHEN p_vek <= 29 THEN 1.15
    WHEN p_vek <= 64 THEN 1.00
    ELSE 1.10
  END;
END;
$$;

-- PZP engine power factor.
CREATE FUNCTION fn_koeficient_vykonu(p_vykon_kw int)
RETURNS numeric
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_vykon_kw <= 55  THEN 0.90
    WHEN p_vykon_kw <= 80  THEN 1.00
    WHEN p_vykon_kw <= 110 THEN 1.20
    ELSE 1.45
  END
$$;

-- Annual PZP premium before the payment-frequency discount.
CREATE FUNCTION fn_poistne_pzp(p_zmluva_id int, p_k_datumu date)
RETURNS numeric
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  v_zaklad   numeric;
  v_vek      int;
  v_vykon    int;
  v_region   numeric;
  v_bm       numeric;
BEGIN
  SELECT p.zakladna_sadzba,
         fn_vek(k.datum_narodenia, p_k_datumu),
         v.vykon_kw,
         r.koeficient,
         coalesce(t.koeficient, 1.00)
    INTO v_zaklad, v_vek, v_vykon, v_region, v_bm
    FROM zmluva z
    JOIN produkt p ON p.id = z.produkt_id
    JOIN klient k ON k.id = z.klient_id
    JOIN region r ON r.kod = k.region_kod
    JOIN vozidlo v ON v.zmluva_id = z.id
    LEFT JOIN bonus_malus b ON b.zmluva_id = z.id
    LEFT JOIN bonus_malus_trieda t ON t.trieda = b.trieda
   WHERE z.id = p_zmluva_id
     AND p.typ = 'PZP';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Zmluva % nie je PZP alebo nema vozidlo', p_zmluva_id;
  END IF;

  RETURN round(v_zaklad
               * fn_koeficient_veku(v_vek)
               * fn_koeficient_vykonu(v_vykon)
               * v_region
               * v_bm, 2);
END;
$$;

-- Annual premium of any contract before the payment-frequency discount.
CREATE FUNCTION fn_rocne_poistne(p_zmluva_id int, p_k_datumu date)
RETURNS numeric
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  v_typ     text;
  v_sadzba  numeric;
  v_suma    numeric;
BEGIN
  SELECT p.typ, p.zakladna_sadzba, z.suma_poistenia
    INTO v_typ, v_sadzba, v_suma
    FROM zmluva z
    JOIN produkt p ON p.id = z.produkt_id
   WHERE z.id = p_zmluva_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Zmluva % neexistuje', p_zmluva_id;
  END IF;

  RETURN CASE v_typ
    WHEN 'PZP' THEN fn_poistne_pzp(p_zmluva_id, p_k_datumu)
    WHEN 'ZIV' THEN v_sadzba
    ELSE round(v_suma * v_sadzba / 1000, 2)   -- HAV, DOM: per mille of the sum insured
  END;
END;
$$;

-- Discount for paying less often.
CREATE FUNCTION fn_zlava_frekvencia(p_frekvencia text)
RETURNS numeric
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_frekvencia
    WHEN 'ROCNE'      THEN 0.05
    WHEN 'POLROCNE'   THEN 0.03
    WHEN 'STVRTROCNE' THEN 0.02
    ELSE 0
  END
$$;

-- Creates the instalments of every active contract for one calendar year.
CREATE PROCEDURE sp_generuj_predpisy(p_rok int)
LANGUAGE plpgsql
AS $$
DECLARE
  z           record;
  v_pocet     int;
  v_mesiacov  int;
  v_suma      numeric;
  v_od        date;
  v_den       int;
  i           int;
BEGIN
  FOR z IN
    SELECT id, frekvencia, zaciatok FROM zmluva WHERE stav = 'AKTIVNA'
  LOOP
    -- Due on the contract's anniversary day of the month (capped at 28 for February).
    v_den := least(extract(day FROM z.zaciatok)::int, 28) - 1;
    v_pocet := CASE z.frekvencia
      WHEN 'ROCNE' THEN 1 WHEN 'POLROCNE' THEN 2 WHEN 'STVRTROCNE' THEN 4 ELSE 12
    END;
    v_mesiacov := 12 / v_pocet;
    v_suma := round(fn_rocne_poistne(z.id, make_date(p_rok, 1, 1))
                    * (1 - fn_zlava_frekvencia(z.frekvencia)) / v_pocet, 2);

    FOR i IN 0 .. v_pocet - 1 LOOP
      v_od := make_date(p_rok, 1, 1) + make_interval(months => i * v_mesiacov);
      INSERT INTO predpis (zmluva_id, obdobie_od, obdobie_do, suma, splatnost)
      VALUES (z.id, v_od, (v_od + make_interval(months => v_mesiacov))::date - 1, v_suma, v_od + v_den)
      ON CONFLICT (zmluva_id, obdobie_od) DO NOTHING;
    END LOOP;
  END LOOP;
END;
$$;

-- Unpaid remainder of an instalment.
CREATE FUNCTION fn_zostatok_predpisu(p_predpis_id int)
RETURNS numeric
LANGUAGE sql STABLE
AS $$
  SELECT p.suma - coalesce((SELECT sum(pl.suma) FROM platba pl WHERE pl.predpis_id = p.id), 0)
    FROM predpis p
   WHERE p.id = p_predpis_id
$$;

-- Reminder fee by reminder level.
CREATE FUNCTION fn_poplatok_upomienky(p_stupen int)
RETURNS numeric
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_stupen
    WHEN 1 THEN 0
    WHEN 2 THEN 5
    WHEN 3 THEN 10
  END
$$;

-- Issues reminders for overdue instalments: level 1 after 15 days, 2 after 30, 3 after 45.
CREATE PROCEDURE sp_vytvor_upomienky(p_k_datumu date)
LANGUAGE plpgsql
AS $$
DECLARE
  r        record;
  v_stupen int;
BEGIN
  FOR r IN
    SELECT p.id, p_k_datumu - p.splatnost AS dni
      FROM predpis p
     WHERE p.splatnost < p_k_datumu
       AND fn_zostatok_predpisu(p.id) > 0
  LOOP
    v_stupen := CASE
      WHEN r.dni >= 45 THEN 3
      WHEN r.dni >= 30 THEN 2
      WHEN r.dni >= 15 THEN 1
    END;
    CONTINUE WHEN v_stupen IS NULL;

    INSERT INTO upomienka (predpis_id, datum, stupen, poplatok)
    VALUES (r.id, p_k_datumu, v_stupen, fn_poplatok_upomienky(v_stupen))
    ON CONFLICT (predpis_id, stupen) DO NOTHING;
  END LOOP;
END;
$$;

-- Suspends active contracts with an instalment unpaid for more than 30 days after its due date.
CREATE PROCEDURE sp_pozastav_neplaticov(p_k_datumu date, INOUT p_pocet int DEFAULT 0)
LANGUAGE plpgsql
AS $$
DECLARE
  c_lehota CONSTANT int := 30;
BEGIN
  UPDATE zmluva z
     SET stav = 'POZASTAVENA'
   WHERE z.stav = 'AKTIVNA'
     AND EXISTS (
       SELECT 1
         FROM predpis p
        WHERE p.zmluva_id = z.id
          AND p.splatnost < p_k_datumu - c_lehota
          AND fn_zostatok_predpisu(p.id) > 0
     );
  GET DIAGNOSTICS p_pocet = ROW_COUNT;
END;
$$;

-- Maximum payout for one claim.
CREATE FUNCTION fn_limit_plnenia(p_zmluva_id int, p_typ_udalosti text)
RETURNS numeric
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  v_typ   text;
  v_suma  numeric;
BEGIN
  SELECT p.typ, z.suma_poistenia INTO v_typ, v_suma
    FROM zmluva z JOIN produkt p ON p.id = z.produkt_id
   WHERE z.id = p_zmluva_id;

  RETURN CASE
    WHEN v_typ = 'PZP' AND p_typ_udalosti = 'ZDRAVIE' THEN 5240000
    WHEN v_typ = 'PZP'                                THEN 1050000
    WHEN v_typ = 'DOM' AND p_typ_udalosti = 'KRADEZ'  THEN round(v_suma * 0.20, 2)
    WHEN v_typ = 'DOM' AND p_typ_udalosti = 'SKLO'    THEN least(v_suma, 1500)
    ELSE v_suma
  END;
END;
$$;

-- Registers a claim. A claim reported more than 15 days after the event is flagged as late.
CREATE PROCEDURE sp_nahlas_udalost(
  p_zmluva_id         int,
  p_datum_udalosti    date,
  p_datum_nahlasenia  date,
  p_typ               text,
  p_odhad             numeric,
  INOUT p_udalost_id  int DEFAULT NULL
)
LANGUAGE plpgsql
AS $$
DECLARE
  c_lehota_nahlasenia CONSTANT int := 15;
  v_limit numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM zmluva
     WHERE id = p_zmluva_id
       AND zaciatok <= p_datum_udalosti
       AND (koniec IS NULL OR koniec >= p_datum_udalosti)
       AND stav <> 'UKONCENA'
  ) THEN
    RAISE EXCEPTION 'Zmluva % nebola v case udalosti platna', p_zmluva_id;
  END IF;

  IF p_datum_nahlasenia < p_datum_udalosti THEN
    RAISE EXCEPTION 'Datum nahlasenia je pred datumom udalosti';
  END IF;

  v_limit := fn_limit_plnenia(p_zmluva_id, p_typ);
  IF p_odhad > v_limit THEN
    RAISE NOTICE 'Odhad % prevysuje limit plnenia %', p_odhad, v_limit;
  END IF;

  INSERT INTO poistna_udalost (zmluva_id, datum_udalosti, datum_nahlasenia, typ, stav,
                               odhad_skody, oneskorene_nahlasenie)
  VALUES (p_zmluva_id, p_datum_udalosti, p_datum_nahlasenia, p_typ, 'NAHLASENA',
          least(p_odhad, v_limit),
          p_datum_nahlasenia - p_datum_udalosti > c_lehota_nahlasenia)
  RETURNING id INTO p_udalost_id;
END;
$$;

-- Yearly bonus-malus move: no paid claim = one class up, one = two down, more = four down.
CREATE PROCEDURE sp_prepocet_bonus_malus(p_k_datumu date)
LANGUAGE plpgsql
AS $$
DECLARE
  r        record;
  v_posun  int;
  v_min    int;
  v_max    int;
BEGIN
  SELECT min(poradie), max(poradie) INTO v_min, v_max FROM bonus_malus_trieda;

  FOR r IN
    SELECT b.zmluva_id, t.poradie,
           (SELECT count(*) FROM poistna_udalost u
             WHERE u.zmluva_id = b.zmluva_id
               AND u.vyplatene > 0
               AND u.datum_udalosti > b.platne_od
               AND u.datum_udalosti <= p_k_datumu) AS skody
      FROM bonus_malus b
      JOIN bonus_malus_trieda t ON t.trieda = b.trieda
     WHERE b.platne_od <= p_k_datumu - interval '1 year'
  LOOP
    v_posun := CASE WHEN r.skody = 0 THEN 1 WHEN r.skody = 1 THEN -2 ELSE -4 END;

    UPDATE bonus_malus
       SET trieda = (SELECT trieda FROM bonus_malus_trieda
                      WHERE poradie = greatest(v_min, least(v_max, r.poradie + v_posun))),
           platne_od = p_k_datumu
     WHERE zmluva_id = r.zmluva_id;
  END LOOP;
END;
$$;

-- Commission of an intermediary for contracts concluded in a period:
-- first-year premium times the product's commission rate.
CREATE FUNCTION fn_provizia(p_sprostredkovatel_id int, p_od date, p_do date)
RETURNS numeric
LANGUAGE sql STABLE
AS $$
  SELECT coalesce(round(sum(fn_rocne_poistne(z.id, z.zaciatok) * p.sadzba_provizie), 2), 0)
    FROM zmluva z
    JOIN produkt p ON p.id = z.produkt_id
   WHERE z.sprostredkovatel_id = p_sprostredkovatel_id
     AND z.uzatvorena BETWEEN p_od AND p_do
$$;
