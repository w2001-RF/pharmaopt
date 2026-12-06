/**
 * Vocabulaire PharmaOpt, fusionné par-dessus les messages hérités de School Store
 * (voir `mergeMessages` dans ./index.js). Seules les langues exposées (fr, ar) sont
 * complètes ; en/es reçoivent le nom de la marque pour ne plus afficher School Store.
 */
export const pharmaMessages = {
  fr: {
    brand: { name: 'PharmaOpt', tagline: 'gestion de pharmacie' },
    layout: { mainMenu: 'Menu principal' },
    nav: {
      products: 'Médicaments et produits',
      salesJournal: 'Journal des ventes',
      backup: 'Sauvegarde'
    },
    pages: {
      products: 'Catalogue des médicaments et produits',
      salesJournal: 'Journal des ventes',
      backup: 'Sauvegarde et restauration'
    },
    dashboard: {
      products: 'Références',
      welcomeCopy: "Suivez l'activité de votre pharmacie en un coup d'œil.",
      manageProducts: 'Gérer le catalogue'
    },
    login: {
      subtitle: 'Connectez-vous pour continuer',
      agent: 'Assistant / préparateur',
      manager: 'Pharmacien responsable'
    },
    roles: { manager: 'Pharmacien', agent: 'Assistant' },
    productsView: {
      title: 'Médicaments et produits',
      new: 'Nouvelle référence',
      newTitle: 'Nouvelle référence',
      edit: 'Modifier la référence',
      noProducts: 'Aucune référence',
      importing: 'Importer des références'
    },
    common: { price: 'Prix (DH)' }
  },
  ar: {
    brand: { name: 'PharmaOpt', tagline: 'تسيير الصيدلية' },
    layout: { mainMenu: 'القائمة الرئيسية' },
    nav: {
      products: 'الأدوية والمنتجات',
      salesJournal: 'سجل المبيعات',
      backup: 'النسخ الاحتياطي'
    },
    pages: {
      products: 'كتالوج الأدوية والمنتجات',
      salesJournal: 'سجل المبيعات',
      backup: 'النسخ الاحتياطي والاستعادة'
    },
    dashboard: {
      products: 'المراجع',
      welcomeCopy: 'تابع نشاط صيدليتك بنظرة سريعة.',
      manageProducts: 'إدارة الكتالوج'
    },
    login: {
      subtitle: 'سجل الدخول للمتابعة',
      agent: 'مساعد / محضّر',
      manager: 'الصيدلي المسؤول'
    },
    roles: { manager: 'صيدلي', agent: 'مساعد' },
    productsView: {
      title: 'الأدوية والمنتجات',
      new: 'مرجع جديد',
      newTitle: 'مرجع جديد',
      edit: 'تعديل المرجع',
      noProducts: 'لا توجد مراجع',
      importing: 'استيراد المراجع'
    },
    common: { price: 'الثمن (درهم)' }
  },
  en: { brand: { name: 'PharmaOpt', tagline: 'pharmacy management' }, layout: { mainMenu: 'Main menu' } },
  es: { brand: { name: 'PharmaOpt', tagline: 'gestión de farmacia' }, layout: { mainMenu: 'Menú principal' } }
}
