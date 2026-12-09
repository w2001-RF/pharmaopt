-- =====================================================================
-- PharmaOpt — données externes à valider avant d'entrer dans le catalogue
-- ---------------------------------------------------------------------
-- Les sources externes (base publique AMMPS, Open Food Facts, photos de bons de
-- livraison) ne modifient JAMAIS directement le catalogue. Elles déposent :
--   * des propositions (price_change_proposals) : nouveau prix, nouvelle fiche ;
--   * des bons de livraison lus (delivery_imports), lignes rapprochées des fiches.
-- Un titulaire ou un responsable décide :
--   * appliquer maintenant ;
--   * appliquer quand l'ancien stock est écoulé (boîtes déjà en rayon vendues à
--     l'ancien prix) : le prix change automatiquement à la dernière boîte vendue ;
--   * refuser (la même valeur n'est plus reproposée).
-- =====================================================================

-- ---------- Entrées lues sur les sources publiques (communes à toutes les pharmacies) ----------
CREATE TABLE IF NOT EXISTS public.catalog_source_entries (
  source TEXT NOT NULL,                 -- ammps, openfoodfacts…
  source_key TEXT NOT NULL,             -- identifiant dans la source
  data JSONB NOT NULL,
  data_hash TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source, source_key)
);
CREATE INDEX IF NOT EXISTS catalog_source_entries_seen_idx ON public.catalog_source_entries (source, last_seen_at);

-- Avancement de la lecture d'une source (quelques pages par passage, reprise automatique).
CREATE TABLE IF NOT EXISTS public.catalog_sync_state (
  source TEXT PRIMARY KEY,
  phase TEXT NOT NULL DEFAULT 'fetch' CHECK (phase IN ('fetch', 'compare', 'idle')),
  next_page INTEGER NOT NULL DEFAULT 1 CHECK (next_page >= 1),
  total_pages INTEGER,
  pass_started_at TIMESTAMPTZ,
  pass_finished_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  last_error TEXT,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- Enregistre les entrées lues (rôle service) : changed_at ne bouge que si l'entrée a changé.
CREATE OR REPLACE FUNCTION public.catalog_store_entries(p_rows JSONB)
RETURNS INTEGER LANGUAGE sql SECURITY DEFINER SET search_path = public AS $fn$
  WITH upserted AS (
    INSERT INTO public.catalog_source_entries (source, source_key, data, data_hash)
    SELECT r.source, r.source_key, r.data, r.data_hash
      FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(source TEXT, source_key TEXT, data JSONB, data_hash TEXT)
    ON CONFLICT (source, source_key) DO UPDATE
      SET data = EXCLUDED.data,
          last_seen_at = now(),
          changed_at = CASE WHEN catalog_source_entries.data_hash IS DISTINCT FROM EXCLUDED.data_hash
                            THEN now() ELSE catalog_source_entries.changed_at END,
          data_hash = EXCLUDED.data_hash
    RETURNING 1
  )
  SELECT count(*)::INTEGER FROM upserted;
$fn$;

-- ---------- Propositions à valider ----------
CREATE TABLE IF NOT EXISTS public.price_change_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('price', 'new_product')),
  product_id UUID REFERENCES public.products(id) ON DELETE CASCADE,
  source TEXT NOT NULL,                 -- ammps, delivery_note, openfoodfacts
  source_ref TEXT,                      -- ammps:123, numéro de BL, code-barres…
  observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  current_ppv_cents INTEGER,
  proposed_ppv_cents INTEGER CHECK (proposed_ppv_cents IS NULL OR proposed_ppv_cents > 0),
  current_hospital_price_cents INTEGER,
  proposed_hospital_price_cents INTEGER CHECK (proposed_hospital_price_cents IS NULL OR proposed_hospital_price_cents > 0),
  product_data JSONB NOT NULL DEFAULT '{}'::jsonb,   -- fiche proposée, ou informations complémentaires
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'scheduled', 'applied', 'rejected', 'superseded')),
  -- Stock connu au moment de la proposition (avant une réception éventuelle) : sert à
  -- compter les boîtes encore à l'ancien prix.
  stock_snapshot INTEGER,
  old_stock_remaining INTEGER,          -- mode « après écoulement » : boîtes à l'ancien prix restantes
  decided_by UUID REFERENCES public.profiles(id),
  decided_at TIMESTAMPTZ,
  applied_at TIMESTAMPTZ,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (kind <> 'price' OR (product_id IS NOT NULL AND proposed_ppv_cents IS NOT NULL)),
  CHECK (status <> 'scheduled' OR old_stock_remaining IS NOT NULL)
);
-- Une seule proposition en attente par fiche ; une nouvelle valeur remplace l'ancienne.
CREATE UNIQUE INDEX IF NOT EXISTS price_change_proposals_open_price_idx
  ON public.price_change_proposals (organization_id, product_id) WHERE kind = 'price' AND status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS price_change_proposals_open_new_idx
  ON public.price_change_proposals (organization_id, source, source_ref) WHERE kind = 'new_product' AND status = 'pending';
CREATE INDEX IF NOT EXISTS price_change_proposals_status_idx ON public.price_change_proposals (organization_id, status, created_at);

-- ---------- Bons de livraison lus sur photo, à valider ----------
CREATE TABLE IF NOT EXISTS public.delivery_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  supplier_name TEXT NOT NULL CHECK (length(btrim(supplier_name)) > 0),
  delivery_note_ref TEXT NOT NULL CHECK (length(btrim(delivery_note_ref)) > 0),
  delivery_date DATE,                   -- NULL si illisible : jamais inventée
  lines JSONB NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  checks JSONB NOT NULL DEFAULT '{}'::jsonb,   -- contrôles (quantité × prix, totaux)
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected')),
  reception_id UUID REFERENCES public.receptions(id),
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by UUID REFERENCES public.profiles(id),
  decided_at TIMESTAMPTZ,
  note TEXT
);
-- Un même BL ne s'importe pas deux fois.
CREATE UNIQUE INDEX IF NOT EXISTS delivery_imports_ref_idx
  ON public.delivery_imports (organization_id, lower(supplier_name), delivery_note_ref) WHERE status <> 'rejected';

-- ---------- Droits ----------
ALTER TABLE public.catalog_source_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.price_change_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_imports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Signed-in users read catalog sync state" ON public.catalog_sync_state;
CREATE POLICY "Signed-in users read catalog sync state" ON public.catalog_sync_state
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "Reviewers read proposals" ON public.price_change_proposals;
CREATE POLICY "Reviewers read proposals" ON public.price_change_proposals
  FOR SELECT USING (public.has_org_role(organization_id, ARRAY['owner','manager','stock_manager']));
DROP POLICY IF EXISTS "Reviewers read delivery imports" ON public.delivery_imports;
CREATE POLICY "Reviewers read delivery imports" ON public.delivery_imports
  FOR SELECT USING (public.has_org_role(organization_id, ARRAY['owner','manager','stock_manager']));
-- Aucune écriture directe : tout passe par les fonctions ci-dessous (ou le rôle service).

-- ---------- Déposer une proposition (fonctions Edge, import de BL) ----------
-- item : { kind, product_id, source, source_ref, observed_at, ppv_cents, hospital_price_cents, product_data }
-- Résultat : created | same (déjà le prix actuel) | open (même valeur déjà en attente) | rejected_before
CREATE OR REPLACE FUNCTION public.catalog_propose(p_org UUID, p_item JSONB)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  k TEXT := COALESCE(p_item->>'kind', 'price');
  pid UUID := NULLIF(p_item->>'product_id', '')::UUID;
  ppv INTEGER := NULLIF(p_item->>'ppv_cents', '')::INTEGER;
  hosp INTEGER := NULLIF(p_item->>'hospital_price_cents', '')::INTEGER;
  src TEXT := COALESCE(p_item->>'source', 'unknown');
  ref TEXT := p_item->>'source_ref';
  prod public.products%ROWTYPE;
  cur_ppv INTEGER;
BEGIN
  IF k = 'new_product' THEN
    IF EXISTS (SELECT 1 FROM public.price_change_proposals WHERE organization_id = p_org AND kind = 'new_product'
               AND source = src AND source_ref = ref AND status IN ('pending', 'rejected', 'applied')) THEN
      RETURN 'open';
    END IF;
    INSERT INTO public.price_change_proposals (organization_id, kind, source, source_ref, observed_at,
                                               proposed_ppv_cents, proposed_hospital_price_cents, product_data)
    VALUES (p_org, 'new_product', src, ref, COALESCE((p_item->>'observed_at')::timestamptz, now()),
            ppv, hosp, COALESCE(p_item->'product_data', '{}'::jsonb));
    RETURN 'created';
  END IF;

  SELECT * INTO prod FROM public.products WHERE id = pid AND organization_id = p_org;
  IF NOT FOUND OR ppv IS NULL THEN RETURN 'invalid'; END IF;
  cur_ppv := COALESCE(prod.ppv_cents, round(prod.price * 100)::INTEGER);
  IF ppv = cur_ppv AND (hosp IS NULL OR hosp IS NOT DISTINCT FROM prod.hospital_price_cents) THEN
    RETURN 'same';
  END IF;
  IF EXISTS (SELECT 1 FROM public.price_change_proposals WHERE organization_id = p_org AND kind = 'price'
             AND product_id = pid AND status IN ('pending', 'scheduled') AND proposed_ppv_cents = ppv) THEN
    RETURN 'open';
  END IF;
  IF EXISTS (SELECT 1 FROM public.price_change_proposals WHERE organization_id = p_org AND kind = 'price'
             AND product_id = pid AND status = 'rejected' AND source = src AND proposed_ppv_cents = ppv) THEN
    RETURN 'rejected_before';
  END IF;
  UPDATE public.price_change_proposals SET status = 'superseded', updated_at = now()
   WHERE organization_id = p_org AND kind = 'price' AND product_id = pid AND status = 'pending';
  INSERT INTO public.price_change_proposals (organization_id, kind, product_id, source, source_ref, observed_at,
                                             current_ppv_cents, proposed_ppv_cents,
                                             current_hospital_price_cents, proposed_hospital_price_cents,
                                             product_data, stock_snapshot)
  VALUES (p_org, 'price', pid, src, ref, COALESCE((p_item->>'observed_at')::timestamptz, now()),
          cur_ppv, ppv, prod.hospital_price_cents, hosp, COALESCE(p_item->'product_data', '{}'::jsonb),
          COALESCE(NULLIF(p_item->>'stock_snapshot', '')::INTEGER, prod.stock));
  RETURN 'created';
END;
$$;

-- Dépôt groupé (une passe AMMPS peut produire des milliers de propositions).
CREATE OR REPLACE FUNCTION public.catalog_propose_many(p_org UUID, p_items JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  item JSONB;
  r TEXT;
  counts JSONB := '{}'::jsonb;
BEGIN
  FOR item IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    r := public.catalog_propose(p_org, item);
    counts := counts || jsonb_build_object(r, COALESCE((counts->>r)::INTEGER, 0) + 1);
  END LOOP;
  RETURN counts;
END;
$$;

-- ---------- Appliquer une proposition (interne) ----------
CREATE OR REPLACE FUNCTION public.catalog_apply_proposal(p_id UUID, p_actor UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pr public.price_change_proposals%ROWTYPE;
  prod public.products%ROWTYPE;
  new_id UUID;
  stamp JSONB := to_jsonb(now());
  data JSONB;
  collist TEXT;
BEGIN
  SELECT * INTO pr FROM public.price_change_proposals WHERE id = p_id FOR UPDATE;
  IF pr.kind = 'price' THEN
    SELECT * INTO prod FROM public.products WHERE id = pr.product_id FOR UPDATE;
    UPDATE public.products
       SET price = pr.proposed_ppv_cents / 100.0,
           ppv_cents = pr.proposed_ppv_cents,
           hospital_price_cents = COALESCE(pr.proposed_hospital_price_cents, hospital_price_cents),
           source = pr.source,
           -- Horloge par champ : une ancienne modification hors ligne ne repasse pas devant.
           field_clock = field_clock || jsonb_build_object('price', stamp, 'ppv_cents', stamp,
                                                           'hospital_price_cents', stamp, 'source', stamp)
     WHERE id = pr.product_id;
    INSERT INTO public.audit_log (organization_id, entity, entity_id, action, old_values, new_values, reason, performed_by)
    VALUES (pr.organization_id, 'products', pr.product_id::TEXT, 'price_change',
            jsonb_build_object('ppv_cents', COALESCE(prod.ppv_cents, round(prod.price * 100)::INTEGER),
                               'hospital_price_cents', prod.hospital_price_cents)::TEXT,
            jsonb_build_object('ppv_cents', pr.proposed_ppv_cents,
                               'hospital_price_cents', COALESCE(pr.proposed_hospital_price_cents, prod.hospital_price_cents))::TEXT,
            format('Proposition %s (%s) validée', pr.source, COALESCE(pr.source_ref, '—')), p_actor);
    new_id := pr.product_id;
  ELSE
    -- Nouvelle fiche : seules les colonnes connues sont prises ; stock inconnu, jamais inventé.
    SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO data
      FROM jsonb_each(pr.product_data)
     WHERE key IN ('name','barcode','price','dci','dosage','dosage_form','presentation','laboratory',
                   'ppv_cents','hospital_price_cents','market_status','notice_url','is_medicine','image_url',
                   'description','source','source_ref');
    data := data || jsonb_build_object('organization_id', pr.organization_id, 'stock', NULL,
                                       'source', COALESCE(data->>'source', pr.source),
                                       'source_ref', COALESCE(data->>'source_ref', pr.source_ref));
    IF data->>'is_medicine' IN ('0', '1') THEN data := data || jsonb_build_object('is_medicine', data->>'is_medicine' = '1'); END IF;
    SELECT string_agg(quote_ident(k), ', ') INTO collist FROM jsonb_object_keys(data) AS k;
    EXECUTE format('INSERT INTO public.products (%s) SELECT %s FROM jsonb_populate_record(NULL::public.products, $1) RETURNING id',
                   collist, collist) INTO new_id USING data;
    INSERT INTO public.audit_log (organization_id, entity, entity_id, action, new_values, reason, performed_by)
    VALUES (pr.organization_id, 'products', new_id::TEXT, 'create', data::TEXT,
            format('Fiche proposée par %s (%s) validée', pr.source, COALESCE(pr.source_ref, '—')), p_actor);
  END IF;
  UPDATE public.price_change_proposals
     SET status = 'applied', applied_at = now(), product_id = new_id, old_stock_remaining = NULL, updated_at = now()
   WHERE id = p_id;
  RETURN new_id;
END;
$$;

-- ---------- Décision d'un titulaire ou d'un responsable ----------
-- p_decision : apply_now | after_stock | reject. Résultat : une ligne par proposition.
CREATE OR REPLACE FUNCTION public.review_price_proposals(p_ids UUID[], p_decision TEXT, p_note TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pid UUID;
  pr public.price_change_proposals%ROWTYPE;
  stock_now INTEGER;
  remaining INTEGER;
  results JSONB := '[]'::jsonb;
  outcome TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  IF p_decision NOT IN ('apply_now', 'after_stock', 'reject') THEN
    RAISE EXCEPTION 'Décision inconnue : %', p_decision USING ERRCODE = '22023';
  END IF;
  FOREACH pid IN ARRAY COALESCE(p_ids, ARRAY[]::UUID[]) LOOP
    SELECT * INTO pr FROM public.price_change_proposals WHERE id = pid FOR UPDATE;
    IF NOT FOUND OR NOT public.has_org_role(pr.organization_id, ARRAY['owner','manager']) THEN
      results := results || jsonb_build_object('id', pid, 'result', 'forbidden');
      CONTINUE;
    END IF;
    IF pr.status NOT IN ('pending', 'scheduled') OR (pr.status = 'scheduled' AND p_decision = 'after_stock') THEN
      results := results || jsonb_build_object('id', pid, 'result', 'already_' || pr.status);
      CONTINUE;
    END IF;
    outcome := p_decision;
    IF p_decision = 'reject' THEN
      UPDATE public.price_change_proposals
         SET status = 'rejected', old_stock_remaining = NULL, decided_by = auth.uid(), decided_at = now(), note = p_note, updated_at = now()
       WHERE id = pid;
    ELSIF p_decision = 'apply_now' THEN
      UPDATE public.price_change_proposals SET decided_by = auth.uid(), decided_at = now(), note = COALESCE(p_note, note) WHERE id = pid;
      PERFORM public.catalog_apply_proposal(pid, auth.uid());
    ELSE
      IF pr.kind <> 'price' THEN
        results := results || jsonb_build_object('id', pid, 'result', 'not_a_price');
        CONTINUE;
      END IF;
      SELECT stock INTO stock_now FROM public.products WHERE id = pr.product_id;
      IF stock_now IS NULL OR pr.stock_snapshot IS NULL THEN
        -- Stock non compté : impossible de savoir quand l'ancien stock sera écoulé.
        results := results || jsonb_build_object('id', pid, 'result', 'stock_unknown');
        CONTINUE;
      END IF;
      -- Boîtes à l'ancien prix = stock connu à la proposition, moins ce qui est sorti depuis
      -- (ventes, casse, inventaire…) ; les réceptions arrivent au nouveau prix.
      SELECT pr.stock_snapshot + COALESCE(sum(quantity), 0) INTO remaining
        FROM public.stock_movements
       WHERE organization_id = pr.organization_id AND product_id = pr.product_id
         AND type <> 'reception' AND created_at >= pr.created_at;
      remaining := LEAST(GREATEST(remaining, 0), GREATEST(stock_now, 0));
      UPDATE public.price_change_proposals
         SET status = 'scheduled', old_stock_remaining = remaining, decided_by = auth.uid(), decided_at = now(),
             note = COALESCE(p_note, note), updated_at = now()
       WHERE id = pid;
      IF remaining = 0 THEN
        PERFORM public.catalog_apply_proposal(pid, auth.uid());
        outcome := 'apply_now';
      END IF;
    END IF;
    results := results || jsonb_build_object('id', pid, 'result', outcome);
  END LOOP;
  RETURN results;
END;
$$;

-- ---------- « Après écoulement » : chaque sortie d'une boîte à l'ancien prix est décomptée ----------
CREATE OR REPLACE FUNCTION public.catalog_track_old_stock()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pr RECORD;
BEGIN
  IF NEW.type = 'reception' THEN RETURN NEW; END IF;
  FOR pr IN
    UPDATE public.price_change_proposals
       SET old_stock_remaining = GREATEST(old_stock_remaining + NEW.quantity, 0), updated_at = now()
     WHERE organization_id = NEW.organization_id AND product_id = NEW.product_id AND status = 'scheduled'
    RETURNING id, old_stock_remaining, decided_by
  LOOP
    IF pr.old_stock_remaining = 0 THEN
      PERFORM public.catalog_apply_proposal(pr.id, pr.decided_by);
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS stock_movements_catalog_old_stock ON public.stock_movements;
CREATE TRIGGER stock_movements_catalog_old_stock AFTER INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.catalog_track_old_stock();

-- ---------- Valider un bon de livraison lu sur photo ----------
-- p_lines : lignes confirmées [{ qty, label, ppv_cents, pph_cents, supplier_code, product_id | create: true }]
-- Crée la réception, ses lignes et les mouvements de stock (le stock n'est augmenté que
-- s'il est connu), le lien fournisseur (code, prix d'achat) ; un PPV différent devient
-- une proposition de prix, jamais un changement direct.
CREATE OR REPLACE FUNCTION public.review_delivery_import(p_id UUID, p_decision TEXT, p_lines JSONB DEFAULT NULL, p_note TEXT DEFAULT NULL)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  imp public.delivery_imports%ROWTYPE;
  sup_id UUID;
  rec_id UUID;
  line JSONB;
  pid UUID;
  qty INTEGER;
  ppv INTEGER;
  pph INTEGER;
  code TEXT;
  ps_id UUID;
  stock_before INTEGER;
  proposals INTEGER := 0;
  created INTEGER := 0;
  received INTEGER := 0;
  r TEXT;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  SELECT * INTO imp FROM public.delivery_imports WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT public.has_org_role(imp.organization_id, ARRAY['owner','manager']) THEN
    RAISE EXCEPTION 'Droits insuffisants' USING ERRCODE = '42501';
  END IF;
  IF imp.status <> 'pending' THEN RAISE EXCEPTION 'Bon déjà traité (%)', imp.status USING ERRCODE = '22023'; END IF;
  IF p_decision = 'reject' THEN
    UPDATE public.delivery_imports SET status = 'rejected', decided_by = auth.uid(), decided_at = now(), note = p_note WHERE id = p_id;
    RETURN jsonb_build_object('status', 'rejected');
  END IF;
  IF p_decision <> 'apply' THEN RAISE EXCEPTION 'Décision inconnue : %', p_decision USING ERRCODE = '22023'; END IF;
  p_lines := COALESCE(p_lines, imp.lines);
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Aucune ligne à recevoir' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.suppliers (organization_id, name) VALUES (imp.organization_id, imp.supplier_name)
  ON CONFLICT (organization_id, name) DO NOTHING;
  SELECT id INTO sup_id FROM public.suppliers WHERE organization_id = imp.organization_id AND name = imp.supplier_name;

  INSERT INTO public.receptions (organization_id, supplier_id, delivery_note_ref, received_at, received_by, notes)
  VALUES (imp.organization_id, sup_id, imp.delivery_note_ref, COALESCE(imp.delivery_date::timestamptz, now()), auth.uid(),
          CASE WHEN imp.delivery_date IS NULL THEN 'Date du BL illisible : date de saisie. ' ELSE '' END || 'Lu sur photo, validé.')
  RETURNING id INTO rec_id;

  FOR line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    CONTINUE WHEN COALESCE((line->>'skip')::BOOLEAN, false);
    qty := NULLIF(line->>'qty', '')::INTEGER;
    ppv := NULLIF(line->>'ppv_cents', '')::INTEGER;
    pph := NULLIF(line->>'pph_cents', '')::INTEGER;
    code := NULLIF(btrim(line->>'supplier_code'), '');
    IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'Quantité manquante : %', line->>'label' USING ERRCODE = '22023'; END IF;
    pid := NULLIF(line->>'product_id', '')::UUID;
    IF pid IS NULL AND COALESCE((line->>'create')::BOOLEAN, false) THEN
      INSERT INTO public.products (organization_id, name, price, ppv_cents, stock, source, source_ref)
      VALUES (imp.organization_id, btrim(regexp_replace(line->>'label', '[\^*[:space:]]+', ' ', 'g')),
              COALESCE(ppv, 0) / 100.0, ppv, NULL, 'delivery_note',
              CASE WHEN code IS NOT NULL THEN lower(imp.supplier_name) || ':' || code END)
      RETURNING id INTO pid;
      created := created + 1;
    END IF;
    IF pid IS NULL OR NOT EXISTS (SELECT 1 FROM public.products WHERE id = pid AND organization_id = imp.organization_id) THEN
      RAISE EXCEPTION 'Fiche à choisir : %', line->>'label' USING ERRCODE = '22023';
    END IF;

    SELECT stock INTO stock_before FROM public.products WHERE id = pid FOR UPDATE;
    INSERT INTO public.reception_items (organization_id, reception_id, product_id, quantity_received, unit_price_cents)
    VALUES (imp.organization_id, rec_id, pid, qty, pph);
    INSERT INTO public.stock_movements (organization_id, product_id, type, quantity, reason, source_type, source_id, created_by)
    VALUES (imp.organization_id, pid, 'reception', qty, 'BL ' || imp.supplier_name || ' ' || imp.delivery_note_ref, 'reception', rec_id, auth.uid());
    -- Stock compté : on ajoute ce qui est livré. Stock inconnu : il reste inconnu.
    UPDATE public.products SET stock = stock + qty WHERE id = pid AND stock IS NOT NULL;
    received := received + qty;

    IF pph IS NOT NULL OR code IS NOT NULL THEN
      INSERT INTO public.product_suppliers (organization_id, product_id, supplier_id, supplier_ref, purchase_price_cents)
      VALUES (imp.organization_id, pid, sup_id, code, pph)
      ON CONFLICT (product_id, supplier_id) DO UPDATE
        SET supplier_ref = COALESCE(EXCLUDED.supplier_ref, product_suppliers.supplier_ref),
            purchase_price_cents = COALESCE(EXCLUDED.purchase_price_cents, product_suppliers.purchase_price_cents),
            updated_at = now()
      RETURNING id INTO ps_id;
      IF pph IS NOT NULL THEN
        INSERT INTO public.supplier_price_history (organization_id, product_supplier_id, purchase_price_cents, observed_at, recorded_by)
        VALUES (imp.organization_id, ps_id, pph, COALESCE(imp.delivery_date::timestamptz, now()), auth.uid());
      END IF;
    END IF;

    IF ppv IS NOT NULL THEN
      r := public.catalog_propose(imp.organization_id, jsonb_build_object(
        'kind', 'price', 'product_id', pid, 'source', 'delivery_note',
        'source_ref', imp.supplier_name || ' ' || imp.delivery_note_ref,
        'observed_at', COALESCE(imp.delivery_date::timestamptz, now()), 'ppv_cents', ppv,
        'stock_snapshot', stock_before));
      IF r = 'created' THEN proposals := proposals + 1; END IF;
    END IF;
  END LOOP;

  UPDATE public.delivery_imports
     SET status = 'applied', reception_id = rec_id, lines = p_lines, decided_by = auth.uid(), decided_at = now(), note = p_note
   WHERE id = p_id;
  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, new_values, reason, performed_by)
  VALUES (imp.organization_id, 'receptions', rec_id::TEXT, 'import',
          jsonb_build_object('delivery_note', imp.delivery_note_ref, 'units', received, 'new_products', created,
                             'price_proposals', proposals)::TEXT,
          'Bon de livraison lu sur photo, validé', auth.uid());
  RETURN jsonb_build_object('status', 'applied', 'reception_id', rec_id, 'units', received,
                            'new_products', created, 'price_proposals', proposals);
END;
$$;

REVOKE ALL ON FUNCTION public.catalog_store_entries(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_propose(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_propose_many(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_apply_proposal(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.catalog_track_old_stock() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.review_price_proposals(UUID[], TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.review_delivery_import(UUID, TEXT, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_price_proposals(UUID[], TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_delivery_import(UUID, TEXT, JSONB, TEXT) TO authenticated;
REVOKE ALL ON public.catalog_source_entries FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.catalog_sync_state, public.price_change_proposals, public.delivery_imports FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
