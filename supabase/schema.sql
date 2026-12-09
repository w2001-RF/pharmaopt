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
  image_url TEXT,              -- photo complète (lue à la demande : jamais dans la liste)
  image_thumb TEXT CHECK (image_thumb IS NULL OR length(image_thumb) <= 40000), -- miniature de la liste
  has_image BOOLEAN NOT NULL DEFAULT false, -- tenu par products_image_thumb_guard (la valeur envoyée est ignorée)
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

-- Une miniature ne survit pas à sa photo : photo retirée ou remplacée sans nouvelle
-- miniature (ex. fiche Open Food Facts validée) → miniature effacée. Une photo en ligne
-- (https) sert elle-même de miniature : l'application en demande la petite taille.
CREATE OR REPLACE FUNCTION public.products_image_thumb_guard()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.has_image := NEW.image_url IS NOT NULL;
  IF NEW.image_url IS NULL THEN
    NEW.image_thumb := NULL;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.image_url IS DISTINCT FROM OLD.image_url
     AND NEW.image_thumb IS NOT DISTINCT FROM OLD.image_thumb THEN
    NEW.image_thumb := NULL;
  END IF;
  IF NEW.image_thumb IS NULL AND NEW.image_url ~ '^https?://' AND length(NEW.image_url) <= 2000 THEN
    NEW.image_thumb := NEW.image_url;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS products_image_thumb_guard ON public.products;
CREATE TRIGGER products_image_thumb_guard BEFORE INSERT OR UPDATE OF image_url, image_thumb, has_image ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.products_image_thumb_guard();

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

-- =====================================================================
-- Migration 20261209000000_catalog_validation.sql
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
