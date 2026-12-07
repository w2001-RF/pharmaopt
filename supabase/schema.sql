-- =====================================================================
-- PharmaOpt — schéma Supabase complet (projet NEUF)
-- ---------------------------------------------------------------------
-- Photo du schéma obtenu en appliquant supabase/migrations/ dans l'ordre (un test le
-- vérifie). Pour un projet neuf : `supabase db push`. Ce fichier sert de référence
-- lisible ; il ne remplace pas les migrations.
-- Il ne reprend AUCUNE donnée ni table de School Store.
--
-- Principes (plan-pharmaopt-corrige.md, docs/architecture.md) :
--   * Isolation stricte par pharmacie (organization_id) via RLS sur toutes les tables.
--   * Montants en centimes de MAD (INTEGER, suffixe _cents), comme SQLite.
--     Exception temporaire : products.price (NUMERIC) reste lu par les écrans
--     catalogue actuels jusqu'à la phase 3.
--   * Rien n'est inventé : quantités, dates, DCI, PPV… restent NULL si inconnus.
--   * Pas de suppression physique dans le journal des ventes, l'audit et les
--     mouvements de stock (triggers) ; le journal des ventes n'écrit jamais le stock.
--   * Aucune donnée médicale nominative de patient.
--
-- Rôles (organization_members.role) — codes conservés pour l'application :
--   owner         pharmacien titulaire
--   manager       pharmacien adjoint / responsable
--   cashier       préparateur / vendeur (saisie du journal)
--   stock_manager gestion du catalogue, des achats et du stock
--   accountant    lecture + exports
--   viewer        lecture seule
-- profiles.role ('manager' | 'agent') est DÉRIVÉ des adhésions (trigger) :
-- il n'est jamais choisi par l'utilisateur à l'inscription.
-- =====================================================================

-- gen_random_uuid() est natif depuis PostgreSQL 13 (Supabase : 15+).

-- =====================================================================
-- 1. Pharmacies, utilisateurs, adhésions
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  slug TEXT UNIQUE,
  legal_name TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  city TEXT,
  country TEXT NOT NULL DEFAULT 'MA',
  ice TEXT,              -- Identifiant commun de l'entreprise
  tax_number TEXT,       -- Identifiant fiscal (IF)
  logo_url TEXT,
  currency TEXT NOT NULL DEFAULT 'MAD',
  timezone TEXT NOT NULL DEFAULT 'Africa/Casablanca',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','pending','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Pharmacie par défaut (identifiant connu de l'application : DEFAULT_ORGANIZATION_ID).
INSERT INTO public.organizations (id, name, slug)
VALUES ('00000000-0000-0000-0000-000000000001', 'Ma pharmacie', 'ma-pharmacie')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('manager','agent')),
  active BOOLEAN NOT NULL DEFAULT true,
  is_super_admin BOOLEAN NOT NULL DEFAULT false,
  organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.organization_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'cashier'
    CHECK (role IN ('owner','manager','cashier','stock_manager','accountant','viewer')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS organization_members_user_idx ON public.organization_members(user_id);

-- ---------- Fonctions d'accès (SECURITY DEFINER : pas de récursion RLS) ----------

CREATE OR REPLACE FUNCTION public.current_user_organization_id()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM public.organization_members
  WHERE user_id = auth.uid() AND status = 'active'
  ORDER BY created_at
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_is_super_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_super_admin AND active
  );
$$;

-- Membre actif de l'organisation, avec l'un des rôles donnés (NULL = n'importe quel rôle).
CREATE OR REPLACE FUNCTION public.has_org_role(target_organization_id UUID, roles TEXT[] DEFAULT NULL)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members m
    JOIN public.profiles p ON p.id = m.user_id AND p.active
    WHERE m.user_id = auth.uid()
      AND m.organization_id = target_organization_id
      AND m.status = 'active'
      AND (roles IS NULL OR m.role = ANY (roles))
  );
$$;

-- Conservées pour l'application et la fonction Edge manage-organization-user.
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.current_user_can_manage_organization(target_organization_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT public.has_org_role(target_organization_id, ARRAY['owner','manager']);
$$;

CREATE OR REPLACE FUNCTION public.current_user_is_owner(target_organization_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT public.has_org_role(target_organization_id, ARRAY['owner']);
$$;

-- ---------- updated_at générique ----------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS organizations_updated_at ON public.organizations;
CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
DROP TRIGGER IF EXISTS organization_members_updated_at ON public.organization_members;
CREATE TRIGGER organization_members_updated_at BEFORE UPDATE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------- Inscription : profil sans privilège ----------
-- Le rôle demandé dans les métadonnées d'inscription est IGNORÉ.
-- Seul le tout premier compte d'un projet vide devient titulaire (owner) de la
-- pharmacie par défaut ; les autres n'accèdent à rien tant qu'ils ne sont pas
-- invités (fonction Edge manage-organization-user) ou ajoutés par un titulaire.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  default_org_id CONSTANT UUID := '00000000-0000-0000-0000-000000000001';
  is_first_user BOOLEAN;
BEGIN
  SELECT NOT EXISTS (SELECT 1 FROM public.organization_members) INTO is_first_user;

  INSERT INTO public.profiles (id, email, full_name, role, organization_id)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(btrim(NEW.raw_user_meta_data->>'full_name'), ''), NEW.email),
    'agent',
    CASE WHEN is_first_user THEN default_org_id END
  );

  IF is_first_user THEN
    INSERT INTO public.organization_members (organization_id, user_id, role, status)
    VALUES (default_org_id, NEW.id, 'owner', 'active');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ---------- profiles.role dérivé des adhésions ----------
CREATE OR REPLACE FUNCTION public.sync_profile_role()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  target UUID := COALESCE(NEW.user_id, OLD.user_id);
BEGIN
  UPDATE public.profiles p
  SET role = CASE WHEN EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.user_id = target AND m.status = 'active' AND m.role IN ('owner','manager')
    ) THEN 'manager' ELSE 'agent' END
  WHERE p.id = target;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS organization_members_sync_role ON public.organization_members;
CREATE TRIGGER organization_members_sync_role
  AFTER INSERT OR UPDATE OR DELETE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION public.sync_profile_role();

-- ---------- RPC ----------
CREATE OR REPLACE FUNCTION public.create_organization(organization_name TEXT, organization_slug TEXT DEFAULT NULL)
RETURNS public.organizations LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  actor_id UUID := auth.uid();
  created public.organizations;
BEGIN
  IF actor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = actor_id AND active AND (role = 'manager' OR is_super_admin)
  ) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED';
  END IF;
  IF organization_name IS NULL OR btrim(organization_name) = '' THEN
    RAISE EXCEPTION 'INVALID_ORGANIZATION_NAME';
  END IF;

  INSERT INTO public.organizations (name, slug)
  VALUES (
    btrim(organization_name),
    NULLIF(lower(regexp_replace(COALESCE(organization_slug, organization_name), '[^a-zA-Z0-9]+', '-', 'g')), '')
  )
  RETURNING * INTO created;

  INSERT INTO public.organization_members (organization_id, user_id, role, status)
  VALUES (created.id, actor_id, 'owner', 'active');
  RETURN created;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'ORGANIZATION_SLUG_ALREADY_EXISTS';
END;
$$;

CREATE OR REPLACE FUNCTION public.update_my_profile(profile_full_name TEXT)
RETURNS public.profiles LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  updated public.profiles;
BEGIN
  IF auth.uid() IS NULL OR profile_full_name IS NULL OR btrim(profile_full_name) = '' THEN
    RAISE EXCEPTION 'INVALID_PROFILE_NAME';
  END IF;
  UPDATE public.profiles SET full_name = btrim(profile_full_name)
  WHERE id = auth.uid()
  RETURNING * INTO updated;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROFILE_NOT_FOUND'; END IF;
  RETURN updated;
END;
$$;

REVOKE ALL ON FUNCTION public.create_organization(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_my_profile(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_organization(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_my_profile(TEXT) TO authenticated;

-- =====================================================================
-- 2. Catalogue des médicaments et produits (phase 3)
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  description TEXT,
  barcode TEXT,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  -- Prix de vente lu par les écrans actuels (DH, 2 décimales) — passera en centimes en phase 3.
  price NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  -- Champs médicament : facultatifs, jamais inventés.
  dci TEXT,                    -- dénomination commune internationale
  dosage TEXT,
  dosage_form TEXT,            -- forme : comprimé, sirop…
  presentation TEXT,           -- conditionnement : boîte de 20…
  laboratory TEXT,
  therapeutic_class TEXT,
  ppv_cents INTEGER CHECK (ppv_cents IS NULL OR ppv_cents > 0),               -- prix public de vente réglementé
  hospital_price_cents INTEGER CHECK (hospital_price_cents IS NULL OR hospital_price_cents > 0),
  practiced_price_cents INTEGER CHECK (practiced_price_cents IS NULL OR practiced_price_cents > 0), -- parapharmacie
  reimbursement_rate INTEGER CHECK (reimbursement_rate IS NULL OR reimbursement_rate BETWEEN 0 AND 100), -- % AMO
  is_generic BOOLEAN,          -- NULL = non renseigné
  is_medicine BOOLEAN,         -- NULL = non renseigné
  requires_prescription BOOLEAN,
  -- Stock en cache, recalculable depuis stock_movements (phase 5). Peut devenir négatif :
  -- c'est une anomalie à signaler, jamais ramenée silencieusement à zéro.
  -- NULL = inconnu (référence importée, jamais inventoriée).
  stock INTEGER DEFAULT 0,
  low_stock_threshold INTEGER CHECK (low_stock_threshold IS NULL OR low_stock_threshold >= 0),
  image_url TEXT,
  source TEXT,                 -- origine de la fiche : saisie, import, liste officielle…
  source_ref TEXT,
  -- Fiche réglementaire (facultative ; vide tant qu'une source autorisée ou le pharmacien ne la remplit pas)
  composition TEXT,
  atc_code TEXT CHECK (atc_code IS NULL OR atc_code ~ '^[A-Z]([0-9]{2}([A-Z]([A-Z]([0-9]{2})?)?)?)?$'),
  market_status TEXT CHECK (market_status IS NULL OR market_status IN ('marketed', 'not_marketed', 'withdrawn')),
  tableau TEXT CHECK (tableau IS NULL OR tableau IN ('A', 'B', 'C')),  -- substances vénéneuses
  product_nature TEXT,
  is_reimbursable BOOLEAN,     -- NULL = non renseigné
  notice_url TEXT CHECK (notice_url IS NULL OR notice_url ~ '^https?://'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Un code-barres n'est unique qu'au sein d'une pharmacie.
CREATE UNIQUE INDEX IF NOT EXISTS products_org_barcode_key ON public.products(organization_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS products_org_name_idx ON public.products(organization_id, name);
CREATE INDEX IF NOT EXISTS products_org_dci_idx ON public.products(organization_id, dci);
CREATE INDEX IF NOT EXISTS products_org_atc_idx ON public.products (organization_id, atc_code);
CREATE INDEX IF NOT EXISTS products_category_idx ON public.products(category_id);

DROP TRIGGER IF EXISTS products_updated_at ON public.products;
CREATE TRIGGER products_updated_at BEFORE UPDATE ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- =====================================================================
-- 3. Journal des ventes simplifié et audit (phase 2)
--    Mêmes colonnes que SQLite (SQLiteAdapter → _ensurePharmaOptSchema).
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'sales_entries',
  file_name TEXT NOT NULL,
  file_hash TEXT,
  row_count INTEGER NOT NULL DEFAULT 0,
  rejected_count INTEGER NOT NULL DEFAULT 0,
  imported_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS import_batches_org_hash_idx ON public.import_batches(organization_id, file_hash);

CREATE TABLE IF NOT EXISTS public.sales_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  sale_date DATE,
  sale_date_precision TEXT NOT NULL CHECK (sale_date_precision IN ('jour','approximative','inconnue')),
  entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  entered_by UUID NOT NULL REFERENCES public.profiles(id),
  label TEXT NOT NULL CHECK (length(btrim(label)) > 0),
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  quantity INTEGER CHECK (quantity IS NULL OR quantity > 0),   -- jamais pré-remplie
  comment TEXT,
  source_ref TEXT,
  import_batch_id UUID REFERENCES public.import_batches(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','annulee')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ,
  CHECK ((sale_date IS NULL) = (sale_date_precision = 'inconnue'))
);
CREATE INDEX IF NOT EXISTS sales_entries_org_sale_date_idx ON public.sales_entries(organization_id, sale_date);
CREATE INDEX IF NOT EXISTS sales_entries_org_entered_at_idx ON public.sales_entries(organization_id, entered_at);
CREATE INDEX IF NOT EXISTS sales_entries_product_idx ON public.sales_entries(product_id);
CREATE INDEX IF NOT EXISTS sales_entries_source_ref_idx ON public.sales_entries(organization_id, source_ref);

CREATE TABLE IF NOT EXISTS public.audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  old_values TEXT,             -- JSON sérialisé, comme côté SQLite
  new_values TEXT,
  reason TEXT,
  performed_by UUID REFERENCES public.profiles(id),
  performed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON public.audit_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS audit_log_org_performed_at_idx ON public.audit_log(organization_id, performed_at);

CREATE OR REPLACE FUNCTION public.sales_entries_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Suppression interdite : annuler l''entrée';
  END IF;
  IF NEW.entered_at IS DISTINCT FROM OLD.entered_at
     OR NEW.entered_by IS DISTINCT FROM OLD.entered_by
     OR NEW.import_batch_id IS DISTINCT FROM OLD.import_batch_id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR (OLD.status = 'annulee' AND NEW.status IS DISTINCT FROM 'annulee') THEN
    RAISE EXCEPTION 'Champ non modifiable ou entrée annulée';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sales_entries_guard ON public.sales_entries;
CREATE TRIGGER trg_sales_entries_guard BEFORE UPDATE OR DELETE ON public.sales_entries
  FOR EACH ROW EXECUTE FUNCTION public.sales_entries_guard();

-- Ajout seul : utilisé par audit_log et stock_movements.
CREATE OR REPLACE FUNCTION public.append_only()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Table en ajout seul (%) : enregistrer une correction', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_log_append_only ON public.audit_log;
CREATE TRIGGER trg_audit_log_append_only BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.append_only();

-- Agrégat recalculable du journal : montants ENREGISTRÉS (pas des volumes vendus).
CREATE OR REPLACE VIEW public.daily_sales_stats WITH (security_invoker = true) AS
SELECT organization_id,
       sale_date,
       count(*)                          AS entry_count,
       sum(price_cents)                  AS recorded_cents,
       count(*) FILTER (WHERE product_id IS NOT NULL) AS linked_count,
       count(*) FILTER (WHERE quantity IS NOT NULL)   AS with_quantity_count
FROM public.sales_entries
WHERE status = 'active'
GROUP BY organization_id, sale_date;

-- =====================================================================
-- 4. Fournisseurs, achats et réceptions (phase 4)
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  city TEXT,
  ice TEXT,
  payment_terms TEXT,
  lead_time_days INTEGER CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  min_order_cents INTEGER CHECK (min_order_cents IS NULL OR min_order_cents >= 0),
  notes TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name)
);

CREATE TABLE IF NOT EXISTS public.product_suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE CASCADE,
  supplier_ref TEXT,
  purchase_price_cents INTEGER CHECK (purchase_price_cents IS NULL OR purchase_price_cents > 0),
  lead_time_days INTEGER CHECK (lead_time_days IS NULL OR lead_time_days >= 0),
  preferred BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, supplier_id)
);

-- Historique des prix fournisseur (ajout seul, renseigné à chaque changement de prix).
CREATE TABLE IF NOT EXISTS public.supplier_price_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_supplier_id UUID NOT NULL REFERENCES public.product_suppliers(id) ON DELETE CASCADE,
  purchase_price_cents INTEGER NOT NULL CHECK (purchase_price_cents > 0),
  observed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  recorded_by UUID REFERENCES public.profiles(id)
);

CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id),
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'brouillon'
    CHECK (status IN ('brouillon','envoyee','partiellement_recue','recue','annulee')),
  ordered_at TIMESTAMPTZ,
  expected_at DATE,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS purchase_orders_org_status_idx ON public.purchase_orders(organization_id, status);

CREATE TABLE IF NOT EXISTS public.purchase_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  quantity_ordered INTEGER NOT NULL CHECK (quantity_ordered > 0),
  unit_price_cents INTEGER CHECK (unit_price_cents IS NULL OR unit_price_cents > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS purchase_items_order_idx ON public.purchase_items(purchase_order_id);

-- Réception, avec ou sans commande préalable (purchase_order_id NULL).
CREATE TABLE IF NOT EXISTS public.receptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  supplier_id UUID REFERENCES public.suppliers(id),
  purchase_order_id UUID REFERENCES public.purchase_orders(id),
  delivery_note_ref TEXT,     -- numéro du bon de livraison
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_by UUID REFERENCES public.profiles(id),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =====================================================================
-- 5. Stocks, lots, péremption, inventaires (phase 5)
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.lots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  lot_number TEXT NOT NULL,
  expiry_date DATE,           -- NULL si non lisible : jamais inventée
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (product_id, lot_number)
);
CREATE INDEX IF NOT EXISTS lots_org_expiry_idx ON public.lots(organization_id, expiry_date);

CREATE TABLE IF NOT EXISTS public.reception_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  reception_id UUID NOT NULL REFERENCES public.receptions(id) ON DELETE CASCADE,
  purchase_item_id UUID REFERENCES public.purchase_items(id),
  product_id UUID NOT NULL REFERENCES public.products(id),
  lot_id UUID REFERENCES public.lots(id),
  quantity_received INTEGER NOT NULL CHECK (quantity_received > 0),
  unit_price_cents INTEGER CHECK (unit_price_cents IS NULL OR unit_price_cents > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reception_items_reception_idx ON public.reception_items(reception_id);

CREATE TABLE IF NOT EXISTS public.inventory_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  label TEXT,
  status TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','cloturee','annulee')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  started_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  session_id UUID NOT NULL REFERENCES public.inventory_sessions(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id),
  lot_id UUID REFERENCES public.lots(id),
  expected_quantity INTEGER,  -- stock calculé au moment du comptage
  counted_quantity INTEGER NOT NULL CHECK (counted_quantity >= 0),
  counted_by UUID REFERENCES public.profiles(id),
  counted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inventory_items_session_idx ON public.inventory_items(session_id);

-- Mouvements de stock : source de vérité du stock. Ajout seul.
-- Le journal des ventes n'y écrit JAMAIS ; une sortie n'est enregistrée que lorsqu'une
-- quantité réelle est connue et validée.
CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  lot_id UUID REFERENCES public.lots(id),
  type TEXT NOT NULL CHECK (type IN ('reception','sortie','retour','ajustement','inventaire','perime','casse','correction')),
  quantity INTEGER NOT NULL CHECK (quantity <> 0),  -- signé : + entrée, − sortie
  reason TEXT,
  source_type TEXT,           -- reception, inventory_session, …
  source_id UUID,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (type NOT IN ('ajustement','correction','perime','casse') OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS stock_movements_org_product_idx ON public.stock_movements(organization_id, product_id);
CREATE INDEX IF NOT EXISTS stock_movements_lot_idx ON public.stock_movements(lot_id);
CREATE INDEX IF NOT EXISTS stock_movements_created_at_idx ON public.stock_movements(created_at);

DROP TRIGGER IF EXISTS trg_stock_movements_append_only ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_append_only BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.append_only();

-- Stock calculé (par produit et par lot) : négatif = anomalie à afficher.
CREATE OR REPLACE VIEW public.stock_levels WITH (security_invoker = true) AS
SELECT organization_id, product_id, lot_id, sum(quantity)::INTEGER AS quantity
FROM public.stock_movements
GROUP BY organization_id, product_id, lot_id;

-- =====================================================================
-- 6. Optimisation (phase 7)
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.optimization_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,         -- point_de_commande, panier_budget, abc…
  parameters JSONB NOT NULL DEFAULT '{}'::jsonb,   -- hypothèses et contraintes
  data_window JSONB,          -- données utilisées (période, couverture)
  result JSONB,
  status TEXT NOT NULL DEFAULT 'termine' CHECK (status IN ('en_cours','termine','echec')),
  run_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- updated_at des tables métier ----------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['suppliers','product_suppliers','purchase_orders'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %1$s_updated_at ON public.%1$I', t);
    EXECUTE format('CREATE TRIGGER %1$s_updated_at BEFORE UPDATE ON public.%1$I
                    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()', t);
  END LOOP;
END $$;

-- =====================================================================
-- 7. Row Level Security
-- =====================================================================

-- ---------- Pharmacies et adhésions ----------
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read their organization" ON public.organizations;
CREATE POLICY "Members read their organization" ON public.organizations
  FOR SELECT USING (public.has_org_role(id) OR public.current_user_is_super_admin());
DROP POLICY IF EXISTS "Managers update their organization" ON public.organizations;
CREATE POLICY "Managers update their organization" ON public.organizations
  FOR UPDATE USING (public.has_org_role(id, ARRAY['owner','manager']))
  WITH CHECK (public.has_org_role(id, ARRAY['owner','manager']));
DROP POLICY IF EXISTS "Super admins manage organizations" ON public.organizations;
CREATE POLICY "Super admins manage organizations" ON public.organizations
  FOR ALL USING (public.current_user_is_super_admin())
  WITH CHECK (public.current_user_is_super_admin());

-- Profils : soi-même et les collègues d'une même pharmacie. Modification uniquement
-- via update_my_profile() (le rôle est dérivé, pas modifiable directement).
DROP POLICY IF EXISTS "Read own and colleagues profiles" ON public.profiles;
CREATE POLICY "Read own and colleagues profiles" ON public.profiles
  FOR SELECT USING (
    id = auth.uid()
    OR public.current_user_is_super_admin()
    OR EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.user_id = profiles.id AND public.has_org_role(m.organization_id)
    )
  );
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;

DROP POLICY IF EXISTS "Members read memberships" ON public.organization_members;
CREATE POLICY "Members read memberships" ON public.organization_members
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.has_org_role(organization_id)
    OR public.current_user_is_super_admin()
  );
-- Titulaire / responsable : ajout et modification des membres ; seul un titulaire
-- peut attribuer ou modifier le rôle owner.
DROP POLICY IF EXISTS "Managers add members" ON public.organization_members;
CREATE POLICY "Managers add members" ON public.organization_members
  FOR INSERT WITH CHECK (
    public.has_org_role(organization_id, ARRAY['owner','manager'])
    AND (role <> 'owner' OR public.has_org_role(organization_id, ARRAY['owner']))
  );
DROP POLICY IF EXISTS "Managers update members" ON public.organization_members;
CREATE POLICY "Managers update members" ON public.organization_members
  FOR UPDATE USING (
    public.has_org_role(organization_id, ARRAY['owner','manager'])
    AND (role <> 'owner' OR public.has_org_role(organization_id, ARRAY['owner']))
  )
  WITH CHECK (
    public.has_org_role(organization_id, ARRAY['owner','manager'])
    AND (role <> 'owner' OR public.has_org_role(organization_id, ARRAY['owner']))
  );
DROP POLICY IF EXISTS "Super admins manage members" ON public.organization_members;
CREATE POLICY "Super admins manage members" ON public.organization_members
  FOR ALL USING (public.current_user_is_super_admin())
  WITH CHECK (public.current_user_is_super_admin());

-- ---------- Tables métier : lecture par tout membre, écriture selon le rôle ----------
-- writers : rôles autorisés à créer / modifier ; deletable : suppression physique permise.
DO $$
DECLARE
  spec RECORD;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('categories',             ARRAY['owner','manager','stock_manager'], true),
      ('products',               ARRAY['owner','manager','stock_manager'], true),
      ('suppliers',              ARRAY['owner','manager','stock_manager'], true),
      ('product_suppliers',      ARRAY['owner','manager','stock_manager'], true),
      ('supplier_price_history', ARRAY['owner','manager','stock_manager'], false),
      ('purchase_orders',        ARRAY['owner','manager','stock_manager'], false),
      ('purchase_items',         ARRAY['owner','manager','stock_manager'], true),
      ('receptions',             ARRAY['owner','manager','stock_manager'], false),
      ('reception_items',        ARRAY['owner','manager','stock_manager'], false),
      ('lots',                   ARRAY['owner','manager','stock_manager'], false),
      ('inventory_sessions',     ARRAY['owner','manager','stock_manager'], false),
      ('inventory_items',        ARRAY['owner','manager','stock_manager'], true),
      ('optimization_runs',      ARRAY['owner','manager'],                 false)
    ) AS s(tbl, writers, deletable)
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', spec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS "members_read" ON public.%I', spec.tbl);
    EXECUTE format('CREATE POLICY "members_read" ON public.%I FOR SELECT
                    USING (public.has_org_role(organization_id))', spec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS "writers_insert" ON public.%I', spec.tbl);
    EXECUTE format('CREATE POLICY "writers_insert" ON public.%I FOR INSERT
                    WITH CHECK (public.has_org_role(organization_id, %L::text[]))', spec.tbl, spec.writers);
    EXECUTE format('DROP POLICY IF EXISTS "writers_update" ON public.%I', spec.tbl);
    EXECUTE format('CREATE POLICY "writers_update" ON public.%I FOR UPDATE
                    USING (public.has_org_role(organization_id, %L::text[]))
                    WITH CHECK (public.has_org_role(organization_id, %L::text[]))', spec.tbl, spec.writers, spec.writers);
    EXECUTE format('DROP POLICY IF EXISTS "writers_delete" ON public.%I', spec.tbl);
    IF spec.deletable THEN
      EXECUTE format('CREATE POLICY "writers_delete" ON public.%I FOR DELETE
                      USING (public.has_org_role(organization_id, %L::text[]))', spec.tbl, spec.writers);
    END IF;
  END LOOP;
END $$;

-- ---------- Journal des ventes ----------
ALTER TABLE public.sales_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read sales entries" ON public.sales_entries;
CREATE POLICY "Members read sales entries" ON public.sales_entries
  FOR SELECT USING (public.has_org_role(organization_id));
-- Saisie en son propre nom ; les rôles en lecture seule ne saisissent pas.
DROP POLICY IF EXISTS "Members create own sales entries" ON public.sales_entries;
CREATE POLICY "Members create own sales entries" ON public.sales_entries
  FOR INSERT WITH CHECK (
    entered_by = auth.uid()
    AND public.has_org_role(organization_id, ARRAY['owner','manager','cashier','stock_manager'])
  );
-- Correction / annulation : titulaire et responsables (pas de DELETE : trigger).
DROP POLICY IF EXISTS "Managers correct sales entries" ON public.sales_entries;
CREATE POLICY "Managers correct sales entries" ON public.sales_entries
  FOR UPDATE USING (public.has_org_role(organization_id, ARRAY['owner','manager']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner','manager']));

DROP POLICY IF EXISTS "Members read import batches" ON public.import_batches;
CREATE POLICY "Members read import batches" ON public.import_batches
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Managers create import batches" ON public.import_batches;
CREATE POLICY "Managers create import batches" ON public.import_batches
  FOR INSERT WITH CHECK (
    imported_by = auth.uid()
    AND public.has_org_role(organization_id, ARRAY['owner','manager','stock_manager'])
  );
DROP POLICY IF EXISTS "Managers update import batches" ON public.import_batches;
CREATE POLICY "Managers update import batches" ON public.import_batches
  FOR UPDATE USING (imported_by = auth.uid() AND public.has_org_role(organization_id, ARRAY['owner','manager','stock_manager']));

DROP POLICY IF EXISTS "Members read audit log" ON public.audit_log;
CREATE POLICY "Members read audit log" ON public.audit_log
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Members append audit log" ON public.audit_log;
CREATE POLICY "Members append audit log" ON public.audit_log
  FOR INSERT WITH CHECK (performed_by = auth.uid() AND public.has_org_role(organization_id));

DROP POLICY IF EXISTS "Members read stock movements" ON public.stock_movements;
CREATE POLICY "Members read stock movements" ON public.stock_movements
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Stock managers record movements" ON public.stock_movements;
CREATE POLICY "Stock managers record movements" ON public.stock_movements
  FOR INSERT WITH CHECK (
    created_by = auth.uid()
    AND public.has_org_role(organization_id, ARRAY['owner','manager','stock_manager'])
  );

NOTIFY pgrst, 'reload schema';

-- =====================================================================
-- PharmaOpt — caisse (POS) : clients, factures, paiements, droits par pharmacie
-- ---------------------------------------------------------------------
-- Décisions (docs/architecture.md, « Caisse ») :
--   * fichier clients nominatif (nom, téléphone, adresse, ICE) — aucune donnée médicale ;
--   * droits réglés par le titulaire dans pos_settings (vendre / remise / annuler) ;
--   * une vente ne décrémente le stock QUE s'il est connu ; stock connu insuffisant = refus ;
--   * factures, lignes et paiements ne s'écrivent que par les fonctions ci-dessous
--     (contrôles côté serveur, mouvement de stock et audit dans la même transaction).
-- =====================================================================

-- ---------- Réglages de caisse (un par pharmacie) ----------
CREATE TABLE IF NOT EXISTS public.pos_settings (
  organization_id UUID PRIMARY KEY DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  sell_roles TEXT[] NOT NULL DEFAULT ARRAY['owner','manager','cashier'],
  discount_roles TEXT[] NOT NULL DEFAULT ARRAY['owner','manager'],
  cancel_roles TEXT[] NOT NULL DEFAULT ARRAY['owner','manager'],
  max_discount_percent INTEGER NOT NULL DEFAULT 10 CHECK (max_discount_percent BETWEEN 0 AND 100),
  receipt_header TEXT,
  receipt_footer TEXT,
  updated_by UUID REFERENCES public.profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (sell_roles <@ ARRAY['owner','manager','cashier','stock_manager','accountant','viewer']),
  CHECK (discount_roles <@ ARRAY['owner','manager','cashier','stock_manager','accountant','viewer']),
  CHECK (cancel_roles <@ ARRAY['owner','manager','cashier','stock_manager','accountant','viewer'])
);

-- Le titulaire a toujours tous les droits ; sinon le rôle doit figurer dans les réglages
-- (réglages par défaut si la pharmacie n'en a pas enregistré).
CREATE OR REPLACE FUNCTION public.pos_can(target_organization_id UUID, action TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  member_role TEXT;
  allowed TEXT[];
BEGIN
  SELECT m.role INTO member_role
  FROM public.organization_members m
  JOIN public.profiles p ON p.id = m.user_id AND p.active
  WHERE m.user_id = auth.uid() AND m.organization_id = target_organization_id AND m.status = 'active';
  IF member_role IS NULL THEN RETURN false; END IF;
  IF member_role = 'owner' THEN RETURN true; END IF;
  SELECT CASE action
           WHEN 'sell' THEN s.sell_roles
           WHEN 'discount' THEN s.discount_roles
           WHEN 'cancel' THEN s.cancel_roles
         END
    INTO allowed
  FROM public.pos_settings s WHERE s.organization_id = target_organization_id;
  IF NOT FOUND THEN
    allowed := CASE action
                 WHEN 'sell' THEN ARRAY['owner','manager','cashier']
                 ELSE ARRAY['owner','manager']
               END;
  END IF;
  RETURN member_role = ANY (COALESCE(allowed, ARRAY[]::TEXT[]));
END;
$$;

-- ---------- Clients ----------
CREATE TABLE IF NOT EXISTS public.clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  phone TEXT,
  email TEXT,
  address TEXT,
  ice TEXT,                    -- identifiant commun de l'entreprise (client professionnel)
  notes TEXT,                  -- jamais de donnée médicale
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clients_org_name_idx ON public.clients(organization_id, name);
DROP TRIGGER IF EXISTS clients_updated_at ON public.clients;
CREATE TRIGGER clients_updated_at BEFORE UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------- Factures ----------
CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL,
  agent_id UUID REFERENCES public.profiles(id),
  client_id UUID REFERENCES public.clients(id) ON DELETE SET NULL,
  customer_name TEXT,
  subtotal_amount NUMERIC(12,2) NOT NULL CHECK (subtotal_amount >= 0),
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  total_amount NUMERIC(12,2) NOT NULL CHECK (total_amount >= 0),
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','card','cheque','transfer','credit')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','cancelled')),
  notes TEXT,
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES public.profiles(id),
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, invoice_number),
  CHECK (status <> 'cancelled' OR (cancel_reason IS NOT NULL AND length(btrim(cancel_reason)) > 0))
);
CREATE INDEX IF NOT EXISTS invoices_org_created_idx ON public.invoices(organization_id, created_at);
CREATE INDEX IF NOT EXISTS invoices_client_idx ON public.invoices(client_id);

CREATE TABLE IF NOT EXISTS public.invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  product_barcode TEXT,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL CHECK (unit_price >= 0),
  total_price NUMERIC(12,2) NOT NULL CHECK (total_price >= 0),
  returned_quantity INTEGER NOT NULL DEFAULT 0 CHECK (returned_quantity >= 0),
  stock_tracked BOOLEAN NOT NULL DEFAULT false   -- le stock était connu et a été décrémenté
);
CREATE INDEX IF NOT EXISTS invoice_items_invoice_idx ON public.invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id()
    REFERENCES public.organizations(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  recorded_by UUID REFERENCES public.profiles(id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','card','cheque','transfer','credit')),
  payment_reference TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_invoice_idx ON public.payments(invoice_id);

-- ---------- Enregistrer une vente (atomique) ----------
CREATE OR REPLACE FUNCTION public.create_invoice_transaction(
  p_invoice_number TEXT,
  p_client_id UUID,
  p_customer_name TEXT,
  p_lines JSONB,
  p_discount_amount NUMERIC DEFAULT 0,
  p_payment_amount NUMERIC DEFAULT 0,
  p_payment_method TEXT DEFAULT 'cash',
  p_payment_reference TEXT DEFAULT NULL
) RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  org UUID := public.current_user_organization_id();
  settings public.pos_settings;
  member_role TEXT;
  client public.clients;
  inv public.invoices;
  line JSONB;
  prod public.products;
  qty INTEGER;
  price NUMERIC(12,2);
  subtotal NUMERIC(12,2) := 0;
  discount NUMERIC(12,2) := COALESCE(p_discount_amount, 0);
  total NUMERIC(12,2);
  paid NUMERIC(12,2) := COALESCE(p_payment_amount, 0);
  number TEXT := NULLIF(btrim(COALESCE(p_invoice_number, '')), '');
BEGIN
  IF org IS NULL OR NOT public.pos_can(org, 'sell') THEN
    RAISE EXCEPTION 'pos_forbidden: vente non autorisée pour ce rôle' USING ERRCODE = '42501';
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'pos_empty: facture vide';
  END IF;
  IF p_client_id IS NOT NULL THEN
    SELECT * INTO client FROM public.clients WHERE id = p_client_id AND organization_id = org;
    IF NOT FOUND THEN RAISE EXCEPTION 'pos_client: client introuvable'; END IF;
  END IF;

  INSERT INTO public.invoices (organization_id, invoice_number, agent_id, client_id, customer_name,
                               subtotal_amount, discount_amount, total_amount, paid_amount, payment_method, status)
  VALUES (org, COALESCE(number, 'F-' || to_char(now() AT TIME ZONE 'Africa/Casablanca', 'YYYYMMDD-HH24MISS-MS')),
          auth.uid(), p_client_id, NULLIF(btrim(COALESCE(p_customer_name, '')), ''),
          0, 0, 0, 0, COALESCE(p_payment_method, 'cash'), 'pending')
  RETURNING * INTO inv;

  FOR line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    qty := (line->>'quantity')::INTEGER;
    IF qty IS NULL OR qty <= 0 THEN RAISE EXCEPTION 'pos_quantity: quantité invalide'; END IF;
    SELECT * INTO prod FROM public.products
     WHERE id = (line->>'product_id')::UUID AND organization_id = org AND active
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'pos_product: produit introuvable ou inactif'; END IF;
    -- Prix de la fiche, remise client éventuelle ; le prix n'est jamais fixé par le poste.
    price := round(prod.price * (1 - COALESCE(client.discount_percent, 0) / 100), 2);
    subtotal := subtotal + price * qty;
    IF prod.stock IS NOT NULL THEN
      IF prod.stock < qty THEN
        RAISE EXCEPTION 'pos_stock: stock insuffisant pour % (% disponible(s), % demandé(s))', prod.name, prod.stock, qty;
      END IF;
      UPDATE public.products SET stock = stock - qty WHERE id = prod.id;
      INSERT INTO public.stock_movements (organization_id, product_id, type, quantity, reason, source_type, source_id, created_by)
      VALUES (org, prod.id, 'sortie', -qty, 'vente', 'invoice', inv.id, auth.uid());
    END IF;
    INSERT INTO public.invoice_items (organization_id, invoice_id, product_id, product_name, product_barcode,
                                      quantity, unit_price, total_price, stock_tracked)
    VALUES (org, inv.id, prod.id, prod.name, prod.barcode, qty, price, price * qty, prod.stock IS NOT NULL);
  END LOOP;

  IF discount < 0 OR discount > subtotal THEN RAISE EXCEPTION 'pos_discount: remise invalide'; END IF;
  IF discount > 0 THEN
    IF NOT public.pos_can(org, 'discount') THEN
      RAISE EXCEPTION 'pos_discount_forbidden: remise non autorisée pour ce rôle' USING ERRCODE = '42501';
    END IF;
    SELECT m.role INTO member_role FROM public.organization_members m
     WHERE m.user_id = auth.uid() AND m.organization_id = org AND m.status = 'active';
    SELECT * INTO settings FROM public.pos_settings WHERE organization_id = org;
    IF member_role <> 'owner' AND subtotal > 0
       AND discount * 100 / subtotal > COALESCE(settings.max_discount_percent, 10) THEN
      RAISE EXCEPTION 'pos_discount_ceiling: remise au-delà du plafond de la pharmacie';
    END IF;
  END IF;

  total := subtotal - discount;
  IF paid < 0 THEN RAISE EXCEPTION 'pos_payment: montant payé invalide'; END IF;
  IF p_client_id IS NULL AND paid < total THEN
    RAISE EXCEPTION 'pos_payment: un client de passage règle la totalité';
  END IF;
  paid := LEAST(paid, total);  -- la monnaie rendue n'est pas un encaissement

  UPDATE public.invoices
     SET subtotal_amount = subtotal, discount_amount = discount, total_amount = total,
         paid_amount = paid, status = CASE WHEN paid >= total THEN 'paid' ELSE 'pending' END
   WHERE id = inv.id
  RETURNING * INTO inv;

  IF paid > 0 THEN
    INSERT INTO public.payments (organization_id, invoice_id, recorded_by, amount, method, payment_reference)
    VALUES (org, inv.id, auth.uid(), paid, COALESCE(p_payment_method, 'cash'), p_payment_reference);
  END IF;

  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, new_values, performed_by)
  VALUES (org, 'invoice', inv.id::TEXT, 'create',
          jsonb_build_object('invoice_number', inv.invoice_number, 'total_amount', inv.total_amount,
                             'discount_amount', inv.discount_amount, 'status', inv.status)::TEXT,
          auth.uid());
  RETURN inv;
END;
$$;

-- ---------- Encaisser un reste dû ----------
CREATE OR REPLACE FUNCTION public.add_invoice_payment(
  p_invoice_id UUID, p_amount NUMERIC, p_method TEXT DEFAULT 'cash', p_reference TEXT DEFAULT NULL
) RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv public.invoices;
  amount NUMERIC(12,2);
BEGIN
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND OR NOT public.pos_can(inv.organization_id, 'sell') THEN
    RAISE EXCEPTION 'pos_forbidden: encaissement non autorisé' USING ERRCODE = '42501';
  END IF;
  IF inv.status = 'cancelled' THEN RAISE EXCEPTION 'pos_cancelled: facture annulée'; END IF;
  amount := LEAST(COALESCE(p_amount, 0), inv.total_amount - inv.paid_amount);
  IF amount <= 0 THEN RAISE EXCEPTION 'pos_payment: rien à encaisser'; END IF;
  INSERT INTO public.payments (organization_id, invoice_id, recorded_by, amount, method, payment_reference)
  VALUES (inv.organization_id, inv.id, auth.uid(), amount, COALESCE(p_method, 'cash'), p_reference);
  UPDATE public.invoices
     SET paid_amount = paid_amount + amount,
         status = CASE WHEN paid_amount + amount >= total_amount THEN 'paid' ELSE 'pending' END
   WHERE id = inv.id
  RETURNING * INTO inv;
  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, new_values, performed_by)
  VALUES (inv.organization_id, 'invoice', inv.id::TEXT, 'payment',
          jsonb_build_object('amount', amount, 'method', p_method)::TEXT, auth.uid());
  RETURN inv;
END;
$$;

-- ---------- Annuler une facture (motif obligatoire, stock rendu s'il avait été décrémenté) ----------
CREATE OR REPLACE FUNCTION public.cancel_invoice(p_invoice_id UUID, p_reason TEXT)
RETURNS public.invoices
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv public.invoices;
  item public.invoice_items;
  back INTEGER;
BEGIN
  SELECT * INTO inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND OR NOT public.pos_can(inv.organization_id, 'cancel') THEN
    RAISE EXCEPTION 'pos_forbidden: annulation non autorisée pour ce rôle' USING ERRCODE = '42501';
  END IF;
  IF inv.status = 'cancelled' THEN RAISE EXCEPTION 'pos_cancelled: facture déjà annulée'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN RAISE EXCEPTION 'pos_reason: motif obligatoire'; END IF;

  FOR item IN SELECT * FROM public.invoice_items WHERE invoice_id = inv.id AND stock_tracked LOOP
    back := item.quantity - item.returned_quantity;
    IF back > 0 AND item.product_id IS NOT NULL THEN
      UPDATE public.products SET stock = stock + back WHERE id = item.product_id AND stock IS NOT NULL;
      IF FOUND THEN
        INSERT INTO public.stock_movements (organization_id, product_id, type, quantity, reason, source_type, source_id, created_by)
        VALUES (inv.organization_id, item.product_id, 'retour', back, 'annulation de facture', 'invoice', inv.id, auth.uid());
      END IF;
    END IF;
  END LOOP;

  UPDATE public.invoices
     SET status = 'cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason)
   WHERE id = inv.id
  RETURNING * INTO inv;
  INSERT INTO public.audit_log (organization_id, entity, entity_id, action, reason, performed_by)
  VALUES (inv.organization_id, 'invoice', inv.id::TEXT, 'cancel', btrim(p_reason), auth.uid());
  RETURN inv;
END;
$$;

REVOKE ALL ON FUNCTION public.pos_can(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_invoice_transaction(TEXT, UUID, TEXT, JSONB, NUMERIC, NUMERIC, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.add_invoice_payment(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_invoice(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.pos_can(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_invoice_transaction(TEXT, UUID, TEXT, JSONB, NUMERIC, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.add_invoice_payment(UUID, NUMERIC, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_invoice(UUID, TEXT) TO authenticated;

-- ---------- RLS ----------
ALTER TABLE public.pos_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read pos settings" ON public.pos_settings;
CREATE POLICY "Members read pos settings" ON public.pos_settings
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Owners create pos settings" ON public.pos_settings;
CREATE POLICY "Owners create pos settings" ON public.pos_settings
  FOR INSERT WITH CHECK (public.has_org_role(organization_id, ARRAY['owner']));
DROP POLICY IF EXISTS "Owners update pos settings" ON public.pos_settings;
CREATE POLICY "Owners update pos settings" ON public.pos_settings
  FOR UPDATE USING (public.has_org_role(organization_id, ARRAY['owner']))
  WITH CHECK (public.has_org_role(organization_id, ARRAY['owner']));

DROP POLICY IF EXISTS "Members read clients" ON public.clients;
CREATE POLICY "Members read clients" ON public.clients
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Sellers create clients" ON public.clients;
CREATE POLICY "Sellers create clients" ON public.clients
  FOR INSERT WITH CHECK (public.pos_can(organization_id, 'sell'));
DROP POLICY IF EXISTS "Sellers update clients" ON public.clients;
CREATE POLICY "Sellers update clients" ON public.clients
  FOR UPDATE USING (public.pos_can(organization_id, 'sell'))
  WITH CHECK (public.pos_can(organization_id, 'sell'));
DROP POLICY IF EXISTS "Managers delete clients" ON public.clients;
CREATE POLICY "Managers delete clients" ON public.clients
  FOR DELETE USING (public.has_org_role(organization_id, ARRAY['owner','manager']));

-- Factures, lignes, paiements : lecture par les membres, écriture par les fonctions seulement.
DROP POLICY IF EXISTS "Members read invoices" ON public.invoices;
CREATE POLICY "Members read invoices" ON public.invoices
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Members read invoice items" ON public.invoice_items;
CREATE POLICY "Members read invoice items" ON public.invoice_items
  FOR SELECT USING (public.has_org_role(organization_id));
DROP POLICY IF EXISTS "Members read payments" ON public.payments;
CREATE POLICY "Members read payments" ON public.payments
  FOR SELECT USING (public.has_org_role(organization_id));

-- ---------- Enregistrer les réglages (titulaire uniquement, par la RLS) ----------
CREATE OR REPLACE FUNCTION public.save_pos_settings(
  p_sell_roles TEXT[], p_discount_roles TEXT[], p_cancel_roles TEXT[],
  p_max_discount_percent INTEGER, p_receipt_header TEXT DEFAULT NULL, p_receipt_footer TEXT DEFAULT NULL
) RETURNS public.pos_settings
LANGUAGE sql SECURITY INVOKER SET search_path = public AS $$
  INSERT INTO public.pos_settings (organization_id, sell_roles, discount_roles, cancel_roles,
                                   max_discount_percent, receipt_header, receipt_footer, updated_by, updated_at)
  VALUES (public.current_user_organization_id(), p_sell_roles, p_discount_roles, p_cancel_roles,
          p_max_discount_percent, p_receipt_header, p_receipt_footer, auth.uid(), now())
  ON CONFLICT (organization_id) DO UPDATE
    SET sell_roles = EXCLUDED.sell_roles, discount_roles = EXCLUDED.discount_roles,
        cancel_roles = EXCLUDED.cancel_roles, max_discount_percent = EXCLUDED.max_discount_percent,
        receipt_header = EXCLUDED.receipt_header, receipt_footer = EXCLUDED.receipt_footer,
        updated_by = EXCLUDED.updated_by, updated_at = now()
  RETURNING *;
$$;
REVOKE ALL ON FUNCTION public.save_pos_settings(TEXT[], TEXT[], TEXT[], INTEGER, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_pos_settings(TEXT[], TEXT[], TEXT[], INTEGER, TEXT, TEXT) TO authenticated;
