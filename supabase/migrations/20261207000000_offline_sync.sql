-- =====================================================================
-- PharmaOpt — synchronisation hors ligne (postes SQLite ↔ Supabase)
-- ---------------------------------------------------------------------
-- Chaque poste travaille sur sa base SQLite locale, avec ou sans Internet, et garde
-- ses écritures dans une file d'attente (sync_outbox). Au retour de la connexion :
--   1. sync_push   envoie la file ; chaque opération porte un op_id unique : la rejouer
--                  ne fait rien (sync_applied_ops), une coupure en plein envoi est sans danger ;
--   2. sync_pull   renvoie ce qui a changé depuis le dernier passage (curseur = transaction).
--
-- Pas de conflit destructeur :
--   * factures, lignes, paiements, journal, audit, mouvements de stock : ajout seul,
--     identifiants (UUID) créés sur le poste → deux postes ne se marchent jamais dessus ;
--   * compteurs (stock, quantité retournée) : le poste envoie une variation (+/−) que le
--     serveur additionne → deux ventes hors ligne du même produit s'ajoutent toujours ;
--   * champs modifiables (fiche produit, client, réglages…) : champ par champ, la
--     modification la plus récente gagne (horloge par champ : field_clock) ; l'autre
--     valeur n'est jamais perdue, elle est consignée dans sync_conflicts.
-- Les droits sont ceux des politiques RLS et des réglages de caisse (pos_can) existants.
-- =====================================================================

-- ---------- Curseur : transaction (xid8) de la dernière écriture de chaque ligne ----------
CREATE OR REPLACE FUNCTION public.sync_touch()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.sync_txid := pg_current_xact_id();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories','products','clients','invoices','invoice_items','payments',
                           'stock_movements','import_batches','sales_entries','audit_log','pos_settings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS sync_txid xid8 NOT NULL DEFAULT pg_current_xact_id()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %1$s_sync_touch ON public.%1$I', t);
    EXECUTE format('CREATE TRIGGER %1$s_sync_touch BEFORE UPDATE ON public.%1$I
                    FOR EACH ROW EXECUTE FUNCTION public.sync_touch()', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %1$s_sync_idx ON public.%1$I (organization_id, sync_txid)', t);
  END LOOP;
  -- Horloge par champ ({ "price": "2026-12-07T10:00:00Z", … }) des tables modifiables.
  FOREACH t IN ARRAY ARRAY['categories','products','clients','invoices','invoice_items',
                           'import_batches','sales_entries','pos_settings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS field_clock JSONB NOT NULL DEFAULT ''{}''::jsonb', t);
  END LOOP;
END $$;

-- ---------- Suppressions (pierres tombales) : les postes les rejouent ----------
-- Pas de clé étrangère vers organizations : une pharmacie supprimée emporte ses lignes
-- en cascade sans que l'enregistrement des suppressions ne bloque.
CREATE TABLE IF NOT EXISTS public.sync_tombstones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL,
  table_name TEXT NOT NULL,
  row_id UUID NOT NULL,
  deleted_by UUID,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sync_txid xid8 NOT NULL DEFAULT pg_current_xact_id()
);
CREATE INDEX IF NOT EXISTS sync_tombstones_sync_idx ON public.sync_tombstones (organization_id, sync_txid);

CREATE OR REPLACE FUNCTION public.sync_record_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.sync_tombstones (organization_id, table_name, row_id, deleted_by)
  VALUES (OLD.organization_id, TG_TABLE_NAME, OLD.id, auth.uid());
  RETURN OLD;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['categories','products','clients'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %1$s_sync_delete ON public.%1$I', t);
    EXECUTE format('CREATE TRIGGER %1$s_sync_delete AFTER DELETE ON public.%1$I
                    FOR EACH ROW EXECUTE FUNCTION public.sync_record_delete()', t);
  END LOOP;
END $$;

-- ---------- Conflits résolus (rien n'est perdu : les deux valeurs sont gardées) ----------
CREATE TABLE IF NOT EXISTS public.sync_conflicts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  table_name TEXT NOT NULL,
  row_id TEXT NOT NULL,
  field TEXT NOT NULL,
  device_value JSONB,
  server_value JSONB,
  -- server_kept : la valeur du serveur était plus récente, celle du poste est consignée ;
  -- device_applied : la valeur du poste est plus récente, l'ancienne valeur est consignée ;
  -- deactivated : suppression impossible (historique lié), la fiche est désactivée.
  resolution TEXT NOT NULL CHECK (resolution IN ('server_kept','device_applied','deactivated')),
  device_id TEXT,
  device_at TIMESTAMPTZ,
  server_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sync_txid xid8 NOT NULL DEFAULT pg_current_xact_id()
);
CREATE INDEX IF NOT EXISTS sync_conflicts_sync_idx ON public.sync_conflicts (organization_id, sync_txid);

-- ---------- Opérations déjà appliquées (idempotence de sync_push) ----------
CREATE TABLE IF NOT EXISTS public.sync_applied_ops (
  op_id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  device_id TEXT,
  applied_by UUID,
  result JSONB NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.sync_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_applied_ops ENABLE ROW LEVEL SECURITY;  -- aucune politique : fonctions seulement
DROP POLICY IF EXISTS "Members read tombstones" ON public.sync_tombstones;
CREATE POLICY "Members read tombstones" ON public.sync_tombstones
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Members read sync conflicts" ON public.sync_conflicts;
CREATE POLICY "Members read sync conflicts" ON public.sync_conflicts
  FOR SELECT USING (public.has_org_role(organization_id));

-- ---------- Outils internes ----------
CREATE OR REPLACE FUNCTION public.sync_columns(p_table TEXT)
RETURNS TEXT[] LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT array_agg(attname::TEXT)
  FROM pg_attribute
  WHERE attrelid = format('public.%I', p_table)::regclass AND attnum > 0 AND NOT attisdropped;
$$;

-- Droits d'écriture d'une opération : mêmes règles que les politiques RLS et pos_can.
CREATE OR REPLACE FUNCTION public.sync_can(org UUID, tbl TEXT, kind TEXT, data JSONB, fields TEXT[])
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  writers BOOLEAN := public.has_org_role(org, ARRAY['owner','manager','stock_manager']);
BEGIN
  CASE tbl
    WHEN 'categories' THEN RETURN writers;
    WHEN 'products' THEN
      -- Une vente ou un retour fait varier le stock : permis à qui peut vendre.
      IF kind = 'update' AND fields <@ ARRAY['stock'] THEN
        RETURN writers OR public.pos_can(org, 'sell');
      END IF;
      RETURN writers;
    WHEN 'clients' THEN
      IF kind = 'delete' THEN RETURN public.has_org_role(org, ARRAY['owner','manager']); END IF;
      RETURN public.pos_can(org, 'sell');
    WHEN 'invoices' THEN
      IF kind = 'delete' THEN RETURN false; END IF;
      IF kind = 'update' AND data->>'status' = 'cancelled' THEN RETURN public.pos_can(org, 'cancel'); END IF;
      RETURN public.pos_can(org, 'sell');
    WHEN 'invoice_items', 'payments' THEN
      RETURN kind <> 'delete' AND public.pos_can(org, 'sell');
    WHEN 'stock_movements' THEN
      IF kind <> 'insert' THEN RETURN false; END IF;
      IF data->>'source_type' = 'invoice' AND data->>'type' IN ('sortie','retour') THEN
        RETURN public.pos_can(org, 'sell');
      END IF;
      RETURN writers;
    WHEN 'sales_entries' THEN
      IF kind = 'insert' THEN RETURN public.has_org_role(org, ARRAY['owner','manager','cashier','stock_manager']); END IF;
      IF kind = 'update' THEN RETURN public.has_org_role(org, ARRAY['owner','manager']); END IF;
      RETURN false;
    WHEN 'import_batches' THEN RETURN kind <> 'delete' AND writers;
    WHEN 'audit_log' THEN RETURN kind = 'insert' AND public.has_org_role(org);
    WHEN 'pos_settings' THEN RETURN kind = 'update' AND public.has_org_role(org, ARRAY['owner']);
    ELSE RETURN false;
  END CASE;
END;
$$;

-- Applique une opération du poste. Lève une exception si elle est refusée.
CREATE OR REPLACE FUNCTION public.sync_apply_op(org UUID, p_device_id TEXT, op JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  tbl TEXT := op->>'table';
  kind TEXT := op->>'kind';
  rid TEXT := op->>'row_id';
  raw JSONB := COALESCE(op->'data', '{}'::jsonb);
  base JSONB := COALESCE(op->'base', '{}'::jsonb);
  deltas JSONB := COALESCE(op->'deltas', '{}'::jsonb);
  at TIMESTAMPTZ := COALESCE((op->>'at')::timestamptz, now());
  keycol TEXT;
  cols TEXT[];
  data JSONB;
  fields TEXT[];
  collist TEXT;
  n INTEGER;
  existing JSONB;
  existing_org UUID;
  server_id UUID;
  clock JSONB;
  changes JSONB := '{}'::jsonb;
  f TEXT;
  v JSONB;
  cur JSONB;
  person TEXT;
BEGIN
  IF tbl IS NULL OR tbl NOT IN ('categories','products','clients','invoices','invoice_items','payments',
                                'stock_movements','import_batches','sales_entries','audit_log','pos_settings') THEN
    RAISE EXCEPTION 'Table non synchronisée : %', tbl USING ERRCODE = '22023';
  END IF;
  IF kind IS NULL OR kind NOT IN ('insert','update','delete') THEN
    RAISE EXCEPTION 'Opération inconnue : %', kind USING ERRCODE = '22023';
  END IF;
  keycol := CASE WHEN tbl = 'pos_settings' THEN 'organization_id' ELSE 'id' END;
  IF tbl = 'pos_settings' THEN rid := org::TEXT; END IF;

  -- Seules les colonnes connues du serveur sont prises ; jamais l'organisation ni le curseur.
  cols := public.sync_columns(tbl);
  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO data
  FROM jsonb_each(raw)
  WHERE key = ANY (cols) AND key NOT IN ('organization_id','sync_txid','field_clock');
  fields := ARRAY(SELECT jsonb_object_keys(data));

  IF NOT public.sync_can(org, tbl, kind, data, fields) THEN
    RAISE EXCEPTION 'Droits insuffisants (% sur %)', kind, tbl USING ERRCODE = '42501';
  END IF;

  -- Les personnes citées (vendeur, auteur…) doivent être membres de la pharmacie.
  FOREACH person IN ARRAY ARRAY['agent_id','recorded_by','created_by','entered_by','imported_by',
                                'performed_by','cancelled_by','updated_by'] LOOP
    IF data ? person AND jsonb_typeof(data->person) = 'string' AND NOT EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.organization_id = org AND m.user_id = (data->>person)::UUID
    ) THEN
      RAISE EXCEPTION 'Utilisateur inconnu de la pharmacie (%)', person USING ERRCODE = '42501';
    END IF;
  END LOOP;

  -- ===== Ajout =====
  IF kind = 'insert' THEN
    -- Un produit absent du serveur (catalogue local non publié) n'empêche pas d'enregistrer
    -- la vente ou la ligne du journal : le nom et le code-barres sont gardés sur la ligne.
    IF tbl IN ('invoice_items','sales_entries') AND jsonb_typeof(data->'product_id') = 'string' AND NOT EXISTS (
      SELECT 1 FROM public.products p WHERE p.id = (data->>'product_id')::UUID AND p.organization_id = org
    ) THEN
      data := data || jsonb_build_object('product_id', NULL);
    END IF;
    data := data || jsonb_build_object('organization_id', org);
    SELECT string_agg(quote_ident(k), ', ') INTO collist FROM jsonb_object_keys(data) AS k;
    EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1)
                    ON CONFLICT DO NOTHING', tbl, collist, collist, tbl)
      USING data;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 1 THEN
      RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'applied');
    END IF;
    -- Déjà présente (même identifiant) : l'opération a déjà été appliquée.
    EXECUTE format('SELECT organization_id FROM public.%I WHERE id = $1::UUID', tbl)
      INTO existing_org USING data->>'id';
    IF existing_org = org THEN
      RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'duplicate');
    ELSIF existing_org IS NOT NULL THEN
      RAISE EXCEPTION 'Identifiant déjà utilisé' USING ERRCODE = '23505';
    END IF;
    -- Même fiche créée sur deux postes (même nom de catégorie, même code-barres) :
    -- le poste reprend l'identifiant du serveur au lieu de créer un doublon.
    IF tbl = 'categories' THEN
      SELECT id INTO server_id FROM public.categories WHERE organization_id = org AND name = data->>'name';
    ELSIF tbl = 'products' AND data->>'barcode' IS NOT NULL THEN
      SELECT id INTO server_id FROM public.products WHERE organization_id = org AND barcode = data->>'barcode';
    END IF;
    IF server_id IS NOT NULL THEN
      RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'remapped', 'server_id', server_id);
    END IF;
    RAISE EXCEPTION 'Enregistrement refusé : valeur déjà utilisée (%)', tbl USING ERRCODE = '23505';
  END IF;

  -- ===== Suppression =====
  IF kind = 'delete' THEN
    IF tbl NOT IN ('categories','products','clients') THEN
      RAISE EXCEPTION 'Suppression interdite sur %', tbl USING ERRCODE = '42501';
    END IF;
    BEGIN
      EXECUTE format('DELETE FROM public.%I WHERE id = $1::UUID AND organization_id = $2', tbl) USING rid, org;
      GET DIAGNOSTICS n = ROW_COUNT;
    EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN
      IF tbl <> 'products' THEN RAISE; END IF;
      -- Un produit qui a un historique de stock ne s'efface pas : il est désactivé.
      UPDATE public.products SET active = false WHERE id = rid::UUID AND organization_id = org;
      INSERT INTO public.sync_conflicts (organization_id, table_name, row_id, field, device_value, server_value,
                                         resolution, device_id, device_at, created_by)
      VALUES (org, tbl, rid, 'active', 'null'::jsonb, 'false'::jsonb, 'deactivated', p_device_id, at, auth.uid());
      RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'deactivated');
    END;
    RETURN jsonb_build_object('op_id', op->>'op_id', 'status', CASE WHEN n = 1 THEN 'applied' ELSE 'gone' END);
  END IF;

  -- ===== Modification (champ par champ) =====
  IF tbl = 'pos_settings' THEN
    INSERT INTO public.pos_settings (organization_id) VALUES (org) ON CONFLICT (organization_id) DO NOTHING;
  END IF;
  EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE t.%I::TEXT = $1 AND t.organization_id = $2 FOR UPDATE',
                 tbl, keycol)
    INTO existing USING rid, org;
  IF existing IS NULL THEN
    -- Supprimée sur le serveur entre-temps : rien à modifier.
    RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'gone');
  END IF;
  clock := COALESCE(existing->'field_clock', '{}'::jsonb);

  FOR f, v IN SELECT key, value FROM jsonb_each(data) LOOP
    CONTINUE WHEN f IN ('id', 'created_at');
    cur := existing->f;
    -- Compteur : la variation du poste s'ajoute à la valeur du serveur.
    IF deltas ? f THEN
      IF cur IS NULL OR jsonb_typeof(cur) = 'null' OR jsonb_typeof(deltas->f) <> 'number' THEN
        changes := changes || jsonb_build_object(f, v);       -- valeur inconnue jusque-là : on prend celle du poste
      ELSE
        changes := changes || jsonb_build_object(f, (cur#>>'{}')::NUMERIC + (deltas->>f)::NUMERIC);
      END IF;
      CONTINUE;
    END IF;
    -- Champ modifié plus récemment ailleurs : la valeur du serveur reste, celle du poste est consignée.
    IF clock ? f AND (clock->>f)::timestamptz > at THEN
      IF cur IS DISTINCT FROM v THEN
        INSERT INTO public.sync_conflicts (organization_id, table_name, row_id, field, device_value, server_value,
                                           resolution, device_id, device_at, server_at, created_by)
        VALUES (org, tbl, rid, f, v, cur, 'server_kept', p_device_id, at, (clock->>f)::timestamptz, auth.uid());
      END IF;
      CONTINUE;
    END IF;
    -- Le poste est plus récent ; si la valeur avait changé ailleurs depuis sa dernière lecture,
    -- l'ancienne valeur du serveur est consignée.
    IF cur IS DISTINCT FROM v AND base ? f AND cur IS DISTINCT FROM base->f THEN
      INSERT INTO public.sync_conflicts (organization_id, table_name, row_id, field, device_value, server_value,
                                         resolution, device_id, device_at, server_at, created_by)
      VALUES (org, tbl, rid, f, v, cur, 'device_applied', p_device_id, at, (clock->>f)::timestamptz, auth.uid());
    END IF;
    changes := changes || jsonb_build_object(f, v);
    IF existing ? 'field_clock' THEN
      clock := clock || jsonb_build_object(f, at);
    END IF;
  END LOOP;

  IF changes = '{}'::jsonb THEN
    RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'applied');
  END IF;
  IF existing ? 'field_clock' THEN
    changes := changes || jsonb_build_object('field_clock', clock);
  END IF;
  SELECT string_agg(quote_ident(k), ', ') INTO collist FROM jsonb_object_keys(changes) AS k;
  EXECUTE format('UPDATE public.%I t SET (%s) = (SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1))
                  WHERE t.%I::TEXT = $2 AND t.organization_id = $3', tbl, collist, collist, tbl, keycol)
    USING changes, rid, org;
  RETURN jsonb_build_object('op_id', op->>'op_id', 'status', 'applied');
END;
$$;

-- ---------- Envoi d'un lot d'opérations du poste ----------
-- Chaque opération est appliquée à part (une refusée n'empêche pas les autres) et une
-- seule fois : un lot renvoyé après une coupure renvoie le même résultat.
CREATE OR REPLACE FUNCTION public.sync_push(p_device_id TEXT, p_ops JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  org UUID := public.current_user_organization_id();
  op JSONB;
  prev JSONB;
  res JSONB;
  results JSONB := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR org IS NULL THEN
    RAISE EXCEPTION 'Synchronisation : utilisateur sans pharmacie' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_ops) IS DISTINCT FROM 'array' OR jsonb_array_length(p_ops) > 500 THEN
    RAISE EXCEPTION 'Synchronisation : lot invalide (500 opérations au plus)' USING ERRCODE = '22023';
  END IF;
  FOR op IN SELECT value FROM jsonb_array_elements(p_ops) LOOP
    BEGIN
      SELECT result INTO prev FROM public.sync_applied_ops WHERE op_id = (op->>'op_id')::UUID;
      IF FOUND THEN
        res := prev;
      ELSE
        res := public.sync_apply_op(org, p_device_id, op);
        INSERT INTO public.sync_applied_ops (op_id, organization_id, device_id, applied_by, result)
        VALUES ((op->>'op_id')::UUID, org, p_device_id, auth.uid(), res);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Refus non mémorisé : le poste pourra renvoyer l'opération une fois le problème réglé.
      res := jsonb_build_object('op_id', op->>'op_id', 'status', 'rejected', 'error', SQLERRM, 'code', SQLSTATE);
    END;
    results := results || jsonb_build_array(res);
  END LOOP;
  RETURN results;
END;
$$;

-- ---------- Lecture des changements depuis un curseur ----------
-- Pagination par (sync_txid, clé). Le poste garde comme prochain curseur le xmin renvoyé :
-- toute transaction plus ancienne est terminée, rien ne peut donc être manqué ; ce qui est
-- plus récent est relu au passage suivant (sans effet, l'application est idempotente).
CREATE OR REPLACE FUNCTION public.sync_pull(p_table TEXT, p_after_txid TEXT DEFAULT '0',
                                            p_after_key TEXT DEFAULT '', p_limit INTEGER DEFAULT 500)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public AS $$
DECLARE
  org UUID := public.current_user_organization_id();
  keycol TEXT;
  lim INTEGER := LEAST(GREATEST(COALESCE(p_limit, 500), 1), 1000);
  rows JSONB;
BEGIN
  IF org IS NULL THEN
    RAISE EXCEPTION 'Synchronisation : utilisateur sans pharmacie' USING ERRCODE = '42501';
  END IF;
  IF p_table NOT IN ('categories','products','clients','invoices','invoice_items','payments','stock_movements',
                     'import_batches','sales_entries','audit_log','pos_settings','sync_tombstones','sync_conflicts') THEN
    RAISE EXCEPTION 'Table non synchronisée : %', p_table USING ERRCODE = '22023';
  END IF;
  keycol := CASE WHEN p_table = 'pos_settings' THEN 'organization_id' ELSE 'id' END;
  EXECUTE format(
    'SELECT COALESCE(jsonb_agg(to_jsonb(t) - ''field_clock'' ORDER BY t.sync_txid, t.%2$I::TEXT), ''[]''::jsonb)
       FROM (SELECT * FROM public.%1$I
              WHERE organization_id = $1
                AND (sync_txid > $2::xid8 OR (sync_txid = $2::xid8 AND %2$I::TEXT > $3))
              ORDER BY sync_txid, %2$I::TEXT
              LIMIT $4) t', p_table, keycol)
    INTO rows USING org, COALESCE(NULLIF(p_after_txid, ''), '0'), COALESCE(p_after_key, ''), lim;
  RETURN jsonb_build_object('rows', rows, 'xmin', pg_snapshot_xmin(pg_current_snapshot())::TEXT);
END;
$$;

REVOKE ALL ON FUNCTION public.sync_columns(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sync_can(UUID, TEXT, TEXT, JSONB, TEXT[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sync_apply_op(UUID, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sync_push(TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sync_pull(TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sync_push(TEXT, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_pull(TEXT, TEXT, TEXT, INTEGER) TO authenticated;

NOTIFY pgrst, 'reload schema';
