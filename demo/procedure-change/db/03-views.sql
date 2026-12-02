-- Reporting views. v_top_sprostredkovatelia depends on v_prehlad_sprostredkovatelov,
-- so changing the columns of the latter forces a change of the former.
-- Objects belong to poistenie_owner (00-roles.sh): mcp_agent reads them and changes them only through change_control.
SET ROLE poistenie_owner;
SET search_path = poistenie;

CREATE VIEW v_aktivne_zmluvy AS
SELECT z.id AS zmluva_id,
       z.cislo,
       p.kod AS produkt,
       p.typ,
       k.meno || ' ' || k.priezvisko AS klient,
       fn_vek(k.datum_narodenia, current_date) AS vek_klienta,
       k.region_kod,
       s.kod AS sprostredkovatel,
       z.zaciatok,
       z.frekvencia
  FROM zmluva z
  JOIN produkt p ON p.id = z.produkt_id
  JOIN klient k ON k.id = z.klient_id
  LEFT JOIN sprostredkovatel s ON s.id = z.sprostredkovatel_id
 WHERE z.stav = 'AKTIVNA';

CREATE VIEW v_dlznici AS
SELECT k.id AS klient_id,
       k.meno || ' ' || k.priezvisko AS klient,
       z.cislo AS zmluva,
       p.id AS predpis_id,
       p.splatnost,
       current_date - p.splatnost AS dni_po_splatnosti,
       fn_zostatok_predpisu(p.id) AS dlzna_suma
  FROM predpis p
  JOIN zmluva z ON z.id = p.zmluva_id
  JOIN klient k ON k.id = z.klient_id
 WHERE p.splatnost < current_date
   AND fn_zostatok_predpisu(p.id) > 0;

CREATE VIEW v_skodovost_produktu AS
SELECT pr.kod AS produkt,
       count(DISTINCT u.id) AS pocet_udalosti,
       coalesce(max(pd.predpisane), 0) AS predpisane,
       coalesce(sum(u.vyplatene), 0) AS vyplatene,
       round(coalesce(sum(u.vyplatene), 0) / nullif(max(pd.predpisane), 0), 4) AS skodovost
  FROM produkt pr
  LEFT JOIN (
    SELECT z.produkt_id, sum(p.suma) AS predpisane
      FROM predpis p JOIN zmluva z ON z.id = p.zmluva_id
     GROUP BY z.produkt_id
  ) pd ON pd.produkt_id = pr.id
  LEFT JOIN zmluva z ON z.produkt_id = pr.id
  LEFT JOIN poistna_udalost u ON u.zmluva_id = z.id
 GROUP BY pr.kod;

CREATE VIEW v_udalosti_mesacne AS
SELECT date_trunc('month', u.datum_nahlasenia)::date AS mesiac,
       p.typ AS typ_produktu,
       count(*) AS pocet,
       sum(u.odhad_skody) AS odhad_spolu,
       sum(u.vyplatene) AS vyplatene_spolu
  FROM poistna_udalost u
  JOIN zmluva z ON z.id = u.zmluva_id
  JOIN produkt p ON p.id = z.produkt_id
 GROUP BY 1, 2;

CREATE VIEW v_prehlad_sprostredkovatelov AS
SELECT s.id AS sprostredkovatel_id,
       s.kod,
       s.nazov,
       count(z.id) FILTER (WHERE z.stav = 'AKTIVNA') AS aktivne_zmluvy,
       coalesce(sum(fn_rocne_poistne(z.id, current_date)) FILTER (WHERE z.stav = 'AKTIVNA'), 0) AS rocne_poistne
  FROM sprostredkovatel s
  LEFT JOIN zmluva z ON z.sprostredkovatel_id = s.id
 WHERE s.aktivny
 GROUP BY s.id, s.kod, s.nazov;

CREATE VIEW v_top_sprostredkovatelia AS
SELECT kod, nazov, aktivne_zmluvy, rocne_poistne,
       rank() OVER (ORDER BY rocne_poistne DESC) AS poradie
  FROM v_prehlad_sprostredkovatelov
 ORDER BY rocne_poistne DESC
 LIMIT 10;
