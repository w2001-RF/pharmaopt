-- ============================================
-- PharmaOpt — Phase 2 : journal des ventes simplifié
-- Run this migration in Supabase SQL Editor for an existing project.
-- Supabase reste optionnel (docs/architecture.md) ; ce schéma reproduit celui de SQLite
-- (src/services/database/SQLiteAdapter.js → _ensurePharmaOptSchema) pour garder les
-- mêmes noms de colonnes dans tous les adapters.
--
-- Montants : price_cents INTEGER (centimes de MAD), identique à SQLite, afin qu'une future
-- synchronisation n'ait aucune conversion à faire.
-- Isolation : par organisation (current_user_organization_id(), migration multi-tenancy).
-- Aucune politique DELETE : les entrées s'annulent, elles ne se suppriment pas.
-- ============================================

CREATE TABLE IF NOT EXISTS public.import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id() REFERENCES public.organizations(id),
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
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id() REFERENCES public.organizations(id),
  sale_date DATE,
  sale_date_precision TEXT NOT NULL CHECK (sale_date_precision IN ('jour','approximative','inconnue')),
  entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  entered_by UUID NOT NULL REFERENCES public.profiles(id),
  label TEXT NOT NULL CHECK (length(btrim(label)) > 0),
  product_id UUID REFERENCES public.products(id) ON DELETE SET NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents > 0),
  quantity INTEGER CHECK (quantity IS NULL OR quantity > 0),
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
  organization_id UUID NOT NULL DEFAULT public.current_user_organization_id() REFERENCES public.organizations(id),
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  old_values TEXT, -- JSON sérialisé, comme côté SQLite
  new_values TEXT,
  reason TEXT,
  performed_by UUID REFERENCES public.profiles(id),
  performed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON public.audit_log(entity, entity_id);

-- ---------- Règles d'intégrité (mêmes garanties que les triggers SQLite) ----------
CREATE OR REPLACE FUNCTION public.sales_entries_guard()
RETURNS TRIGGER AS $$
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
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sales_entries_guard ON public.sales_entries;
CREATE TRIGGER trg_sales_entries_guard
  BEFORE UPDATE OR DELETE ON public.sales_entries
  FOR EACH ROW EXECUTE FUNCTION public.sales_entries_guard();

CREATE OR REPLACE FUNCTION public.audit_log_append_only()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Journal d''audit en ajout seul';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_log_append_only ON public.audit_log;
CREATE TRIGGER trg_audit_log_append_only
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.audit_log_append_only();

-- ---------- RLS ----------
ALTER TABLE public.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

-- Lecture : membres actifs de l'organisation
DROP POLICY IF EXISTS "Members read sales entries" ON public.sales_entries;
CREATE POLICY "Members read sales entries" ON public.sales_entries
  FOR SELECT USING (organization_id = public.current_user_organization_id());

-- Saisie : tout membre actif, en son propre nom
DROP POLICY IF EXISTS "Members create own sales entries" ON public.sales_entries;
CREATE POLICY "Members create own sales entries" ON public.sales_entries
  FOR INSERT WITH CHECK (
    organization_id = public.current_user_organization_id()
    AND entered_by = auth.uid()
  );

-- Correction / annulation : responsables de l'organisation (owner, manager)
DROP POLICY IF EXISTS "Managers correct sales entries" ON public.sales_entries;
CREATE POLICY "Managers correct sales entries" ON public.sales_entries
  FOR UPDATE USING (
    organization_id = public.current_user_organization_id()
    AND EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.user_id = auth.uid() AND m.organization_id = sales_entries.organization_id
        AND m.status = 'active' AND m.role IN ('owner', 'manager')
    )
  );

DROP POLICY IF EXISTS "Members read import batches" ON public.import_batches;
CREATE POLICY "Members read import batches" ON public.import_batches
  FOR SELECT USING (organization_id = public.current_user_organization_id());

DROP POLICY IF EXISTS "Managers create import batches" ON public.import_batches;
CREATE POLICY "Managers create import batches" ON public.import_batches
  FOR INSERT WITH CHECK (
    organization_id = public.current_user_organization_id()
    AND imported_by = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.organization_members m
      WHERE m.user_id = auth.uid() AND m.organization_id = import_batches.organization_id
        AND m.status = 'active' AND m.role IN ('owner', 'manager')
    )
  );

DROP POLICY IF EXISTS "Members read audit log" ON public.audit_log;
CREATE POLICY "Members read audit log" ON public.audit_log
  FOR SELECT USING (organization_id = public.current_user_organization_id());

DROP POLICY IF EXISTS "Members append audit log" ON public.audit_log;
CREATE POLICY "Members append audit log" ON public.audit_log
  FOR INSERT WITH CHECK (
    organization_id = public.current_user_organization_id()
    AND performed_by = auth.uid()
  );

NOTIFY pgrst, 'reload schema';
