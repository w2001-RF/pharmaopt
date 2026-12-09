import { matchesProductSearch } from '../catalog/productFilters.js'

/**
 * Interface abstraite pour tous les adapters de base de données.
 * Chaque adapter concret (Supabase, Firebase, Local...) doit implémenter
 * ces méthodes avec la même signature.
 *
 * FORMAT DE REQUÊTE UNIFIÉ (utilisé par find, count, etc.) :
 * {
 *   where:    { field: value | [op, value] },
 *   orderBy:  { field: 'name', ascending: true },
 *   limit:    10,
 *   offset:   0,
 *   select:   'id, name, price'      // optionnel
 * }
 *
 * Opérateurs supportés dans where :
 *   ['eq', value]      égal (défaut)
 *   ['neq', value]     différent
 *   ['gt', value]      supérieur
 *   ['gte', value]     supérieur ou égal
 *   ['lt', value]      inférieur
 *   ['lte', value]     inférieur ou égal
 *   ['like', value]    LIKE %value%
 *   ['ilike', value]   LIKE insensible à la casse
 *   ['in', [v1,v2]]    dans la liste
 */
export class DatabaseAdapter {
  // ============== AUTH ==============
  async signIn(credentials) { throw this._e('signIn') }
  async signUp(credentials) { throw this._e('signUp') }
  async signOut() { throw this._e('signOut') }
  async getCurrentUser() { throw this._e('getCurrentUser') }
  onAuthStateChange(_callback) { throw this._e('onAuthStateChange') }

  // ============== CRUD GÉNÉRIQUE ==============
  async find(_resource, _options = {}) { throw this._e('find') }
  async findById(_resource, _id) { throw this._e('findById') }
  async findOne(_resource, _filters = {}) { throw this._e('findOne') }
  async create(_resource, _data) { throw this._e('create') }
  async update(_resource, _id, _data) { throw this._e('update') }
  async delete(_resource, _id) { throw this._e('delete') }
  async count(_resource, _filters = {}) { throw this._e('count') }

  /**
   * Moteur de l'adapter ('supabase', null pour les bases locales). À utiliser au lieu de
   * constructor.name, que la minification du build de production renomme.
   */
  get engine() { return null }

  /**
   * Recherche texte / code-barres dans TOUS les produits de la base (pas seulement ceux
   * chargés à l'écran). Par défaut : lecture de la table puis filtrage, ce qui convient
   * aux bases locales ; Supabase surcharge pour filtrer côté serveur.
   */
  async searchProducts(term, options = {}) {
    const all = await this.find('products', options)
    return all.filter(product => matchesProductSearch(product, term))
  }

  // ============== REAL-TIME ==============
  subscribe(_resource, _callback) { throw this._e('subscribe') }
  unsubscribe(_channel) { throw this._e('unsubscribe') }

  // Ajouter dans la classe abstraite :
  async rpc(_fnName, _params = {}) { throw this._e('rpc') }

  // ============== TRANSACTIONS ==============
  /**
   * Applique plusieurs écritures. Les adapters locaux (SQLite, local) les rendent
   * atomiques ; l'implémentation par défaut est séquentielle (non atomique) et doit
   * être surchargée dès que le moteur le permet.
   * @param {Array<{ type: 'create'|'update', resource: string, id?: string, data: object }>} operations
   * @returns {Promise<object[]>} les enregistrements créés ou mis à jour, dans l'ordre
   */
  async transaction(operations) {
    const results = []
    for (const op of operations) {
      if (op.type === 'create') results.push(await this.create(op.resource, op.data))
      else if (op.type === 'update') results.push(await this.update(op.resource, op.id, op.data))
      else throw new Error(`Opération de transaction inconnue : ${op.type}`)
    }
    return results
  }

  // ============== SAUVEGARDE ==============
  /** null si l'adapter ne gère pas la sauvegarde locale, sinon { format, extension, mime }. */
  get backupFormat() { return null }
  async exportBackup() { throw this._e('exportBackup') }
  async validateBackup(_bytes) { throw this._e('validateBackup') }
  async restoreBackup(_bytes) { throw this._e('restoreBackup') }
  async listSnapshots() { return [] }
  async readSnapshot(_name) { throw this._e('readSnapshot') }

  _e(method) {
    return new Error(`DatabaseAdapter: méthode "${method}" non implémentée`)
  }
}
