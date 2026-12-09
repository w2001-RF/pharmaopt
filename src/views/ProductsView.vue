<template>
  <div class="products-view">
    <div class="toolbar">
      <div class="search-container">
        <input v-model="search" @input="resetPage" :placeholder="`🔍 ${$t('common.search')}...`" class="search" />
        <button class="btn-icon camera-btn" @click="openSearchScanner" :title="$t('productsView.scanBarcode')" :aria-label="$t('productsView.scanBarcode')">📷</button>
      </div>
      <button class="btn-secondary refresh-button" type="button" :disabled="store.loading" :title="$t('actions.refresh')" @click="refreshProducts">↻ {{ $t('actions.refresh') }}</button>
      <button class="btn-secondary filters-toggle" type="button" :aria-expanded="showFilters" aria-controls="product-filters" @click="showFilters = !showFilters">
        ⚙️ {{ $t('productFilters.toggle') }}<span v-if="activeFilterCount" class="filters-count">{{ activeFilterCount }}</span>
      </button>
      <div class="view-switch" role="radiogroup" :aria-label="$t('productsView.view.label')" data-testid="view-switch">
        <button
          v-for="v in VIEW_MODES" :key="v" type="button" role="radio" :aria-checked="viewMode === v"
          :class="{ on: viewMode === v }" :title="$t(`productsView.view.${v}`)" :data-testid="`view-${v}`" @click="setView(v)"
        ><AppIcon :name="v" :size="18" /><span class="vs-label">{{ $t(`productsView.view.${v}`) }}</span></button>
      </div>
      <label class="select-all"><input type="checkbox" :checked="allSelected" @change="toggleAll" /> {{ $t('productFilters.selectAll') }}</label>
      <button v-if="selectedIds.size" class="bulk-delete" type="button" @click="requestBulkDelete">🗑️ Supprimer ({{ selectedIds.size }})</button>
      <button class="btn-secondary" @click="showBulk = true">📥 {{ $t('common.import') }}</button>
      <button class="btn-primary" @click="openForm()">+ {{ $t('productsView.new') }}</button>
    </div>
    <section v-if="showFilters" id="product-filters" class="filters-panel" :aria-label="$t('productFilters.toggle')">
      <div class="form-group">
        <label for="pf-category">{{ $t('common.category') }}</label>
        <select id="pf-category" v-model="filters.categoryId">
          <option value="">{{ $t('productFilters.all') }}</option>
          <option value="none">— {{ $t('productsView.noCategory') }} —</option>
          <option v-for="c in categoriesStore.items" :key="c.id" :value="c.id">{{ c.name }}</option>
        </select>
      </div>
      <div class="form-group">
        <label for="pf-min">{{ $t('productFilters.price') }}</label>
        <div class="price-range">
          <input id="pf-min" v-model="filters.priceMin" type="number" min="0" step="0.01" :placeholder="$t('productFilters.min')" :aria-label="$t('productFilters.priceMin')" />
          <span aria-hidden="true">–</span>
          <input v-model="filters.priceMax" type="number" min="0" step="0.01" :placeholder="$t('productFilters.max')" :aria-label="$t('productFilters.priceMax')" />
        </div>
      </div>
      <div class="form-group">
        <label for="pf-dci">{{ $t('productDetails.dci') }}</label>
        <input id="pf-dci" v-model="filters.dci" dir="auto" placeholder="PARACETAMOL" />
      </div>
      <div class="form-group">
        <label for="pf-dosage">{{ $t('productDetails.dosage') }}</label>
        <input id="pf-dosage" v-model="filters.dosage" dir="auto" placeholder="500 MG" />
      </div>
      <div class="form-group">
        <label for="pf-reimb">{{ $t('productDetails.reimbursable') }}</label>
        <select id="pf-reimb" v-model="filters.reimbursable">
          <option v-for="o in flagFilterOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </div>
      <div class="form-group">
        <label for="pf-generic">{{ $t('productDetails.isGeneric') }}</label>
        <select id="pf-generic" v-model="filters.generic">
          <option v-for="o in flagFilterOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </div>
      <label class="low-stock-filter"><input v-model="filters.lowStock" type="checkbox" /> {{ $t('productFilters.lowStock') }}</label>
      <div class="filters-footer">
        <span aria-live="polite">{{ $t('productFilters.results', { count: filtered.length, total: store.items.length }) }}</span>
        <button type="button" class="btn-secondary" :disabled="!activeFilterCount" @click="resetFilters">{{ $t('productFilters.reset') }}</button>
      </div>
    </section>
    <p v-if="referenceCount" class="reference-note" role="note">
      ℹ️ {{ $t('productsView.referenceNote', { count: referenceCount }) }}
      <template v-if="ammpsCount"> {{ $t('productsView.ammpsNote', { count: ammpsCount }) }}</template>
    </p>
    <div v-if="store.loading || (searching && searchResults === null)" class="empty">{{ $t('common.loading') }}</div>
    <div v-else-if="searchError" class="empty" role="alert">{{ searchError }}</div>
    <div v-else-if="filtered.length === 0" class="empty">{{ $t('productsView.noProducts') }}</div>
    <div v-else-if="viewMode === 'table'" class="table-scroll card">
      <table class="table-pro products-table" data-testid="products-table">
        <thead>
          <tr>
            <th class="cb"><input type="checkbox" :checked="allSelected" :aria-label="$t('productFilters.selectAll')" @change="toggleAll" /></th>
            <th v-for="c in TABLE_COLUMNS" :key="c.key" :class="[c.cls, { sortable: c.sort }]" :aria-sort="c.sort && sortKey === c.sort ? (sortDir === 1 ? 'ascending' : 'descending') : undefined">
              <button v-if="c.sort" type="button" class="th-sort" :title="$t('productsView.sortBy', { column: $t(`productsView.col.${c.key}`) })" @click="toggleSort(c.sort)">
                {{ $t(`productsView.col.${c.key}`) }}<span class="arrow" aria-hidden="true">{{ sortKey === c.sort ? (sortDir === 1 ? '▲' : '▼') : '↕' }}</span>
              </button>
              <template v-else>{{ $t(`productsView.col.${c.key}`) }}</template>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="p in paginated" :key="p.id" :class="{ selected: selectedIds.has(p.id) }">
            <td class="cb"><input type="checkbox" :checked="selectedIds.has(p.id)" :aria-label="`Sélectionner ${p.name}`" @change="toggleSelection(p.id)" /></td>
            <td class="t-product">
              <div class="t-cell">
                <ProductImage :product="p" size="row" />
                <div class="t-text">
                  <strong dir="auto">{{ p.name }}</strong>
                  <small v-if="p.dci || p.dosage" dir="auto">{{ [p.dci, p.dosage].filter(Boolean).join(' · ') }}</small>
                </div>
              </div>
            </td>
            <td class="hide-md" dir="auto">{{ p.laboratory || '—' }}</td>
            <td class="mono hide-sm">{{ p.barcode || '—' }}</td>
            <td class="hide-md">{{ getCategoryName(p.category_id) || '—' }}</td>
            <td><span class="badge" :class="{ low: isLowStock(p) }">{{ stockLabel(p) }}</span></td>
            <td class="num"><strong>{{ formatMoney(p.price) }}</strong><small v-if="p.source === 'cnops-2014'" class="price-source">{{ $t('productsView.referencePrice') }}</small></td>
            <td class="row-actions">
              <button v-if="auth.isManager" class="btn-icon" :title="$t('productsView.adjustStock')" :aria-label="$t('productsView.adjustStock')" @click="openAdjust(p)">🔧</button>
              <button class="btn-icon" :title="$t('productsView.edit')" :aria-label="$t('productsView.edit')" @click="openForm(p)">✏️</button>
              <button class="btn-icon" :title="$t('productsView.duplicate')" :aria-label="$t('productsView.duplicate')" data-testid="duplicate-product" @click="openClone(p)"><AppIcon name="copy" :size="16" /></button>
              <button class="btn-icon danger" :title="$t('common.delete')" :aria-label="$t('common.delete')" @click="requestDelete(p)">🗑️</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <ul v-else-if="viewMode === 'list'" class="products-list card" data-testid="products-list">
      <li v-for="p in paginated" :key="p.id" class="product-row" :class="{ selected: selectedIds.has(p.id) }">
        <input type="checkbox" :checked="selectedIds.has(p.id)" :aria-label="`Sélectionner ${p.name}`" @change="toggleSelection(p.id)" />
        <div class="r-main">
          <ProductImage :product="p" size="row" />
          <div class="r-text">
            <strong dir="auto">{{ p.name }}</strong>
            <small dir="auto">{{ [p.dci, p.laboratory, getCategoryName(p.category_id)].filter(Boolean).join(' · ') || (p.barcode || $t('productsView.noBarcode')) }}</small>
          </div>
        </div>
        <span class="badge" :class="{ low: isLowStock(p) }">{{ stockLabel(p) }}</span>
        <strong class="r-price">{{ formatMoney(p.price) }}</strong>
        <div class="row-actions">
          <button v-if="auth.isManager" class="btn-icon" :title="$t('productsView.adjustStock')" :aria-label="$t('productsView.adjustStock')" @click="openAdjust(p)">🔧</button>
          <button class="btn-icon" :title="$t('productsView.edit')" :aria-label="$t('productsView.edit')" @click="openForm(p)">✏️</button>
          <button class="btn-icon" :title="$t('productsView.duplicate')" :aria-label="$t('productsView.duplicate')" data-testid="duplicate-product" @click="openClone(p)"><AppIcon name="copy" :size="16" /></button>
          <button class="btn-icon danger" :title="$t('common.delete')" :aria-label="$t('common.delete')" @click="requestDelete(p)">🗑️</button>
        </div>
      </li>
    </ul>
    <div v-else class="products-grid">
      <div v-for="p in paginated" :key="p.id" class="product-card">
        <input class="select-item" type="checkbox" :checked="selectedIds.has(p.id)" :aria-label="`Sélectionner ${p.name}`" @change="toggleSelection(p.id)" />
        <div class="product-head" :class="{ 'with-photo': hasImage(p) }">
          <ProductImage :product="p" size="card" vignette />
          <div class="ph-title">
            <h3 dir="auto">{{ p.name }}</h3>
            <span class="badge" :class="{ low: isLowStock(p) }">{{ p.stock === null || p.stock === undefined ? $t('productsView.stockUnknown') : `${p.stock} ${$t('productsView.inStock')}` }}</span>
          </div>
        </div>
        <p v-if="p.dci" class="dci" dir="auto">💊 {{ p.dci }}</p>
        <p v-if="p.laboratory" class="dci" dir="auto">🏭 {{ p.laboratory }}</p>
        <p v-if="sheetTags(p).length" class="sheet-tags">
          <span v-for="tag in sheetTags(p)" :key="tag.key" class="sheet-tag" :class="tag.tone">{{ tag.label }}</span>
          <a v-if="p.notice_url" :href="p.notice_url" target="_blank" rel="noopener noreferrer" class="sheet-tag link">📄 {{ $t('productDetails.notice') }}</a>
        </p>
        <p v-if="p.barcode" class="barcode"><span class="barcode-glyph" aria-hidden="true">𝄃𝄂𝄀𝄁𝄃𝄂𝄂𝄃</span> {{ p.barcode }}</p>
        <p class="category" v-if="getCategoryName(p.category_id)">🏷️ {{ getCategoryName(p.category_id) }}</p>
        <p class="price"><span class="amount">{{ formatMoney(p.price) }}</span><small v-if="p.source === 'cnops-2014'" class="price-source"> · {{ $t('productsView.referencePrice') }}</small><small v-else-if="p.source === 'ammps'" class="price-source current"> · {{ $t('productsView.ammpsPrice') }}</small></p>
        <div class="actions">
          <button v-if="auth.isManager" class="btn-icon" :title="$t('productsView.adjustStock')" :aria-label="$t('productsView.adjustStock')" @click="openAdjust(p)">🔧</button>
          <button class="btn-icon" :title="$t('productsView.edit')" :aria-label="$t('productsView.edit')" @click="openForm(p)">✏️</button>
          <button class="btn-icon" :title="$t('productsView.duplicate')" :aria-label="$t('productsView.duplicate')" data-testid="duplicate-product" @click="openClone(p)"><AppIcon name="copy" :size="16" /></button>
          <button class="btn-icon danger" @click="requestDelete(p)">🗑️</button>
        </div>
      </div>
    </div>
    <Pagination :page="page" :total-pages="totalPages" :total-items="filtered.length" :page-size="pageSize" @change="goToPage" @update:page-size="changePageSize" />

    <Modal v-if="showForm" @close="showForm = false" :title="form.id ? $t('productsView.edit') : cloneOf ? $t('productsView.duplicateTitle', { name: isolatedCloneName }) : $t('productsView.newTitle')">
      <form @submit.prevent="save">
        <p v-if="cloneOf && !form.id" class="field-hint clone-hint" data-testid="clone-hint">{{ $t('productsView.duplicateHint') }}</p>
        <div class="form-group">
          <label>{{ $t('common.name') }} *</label>
          <input v-model="form.name" dir="auto" required />
        </div>
        <div class="form-group" aria-live="polite">
          <label>{{ $t('common.barcode') }} *</label>
          <div class="barcode-field">
            <input v-model="form.barcode" required />
            <button type="button" class="btn-icon scan-form-barcode" :title="$t('productsView.scanBarcode')" :aria-label="$t('productsView.scanBarcode')" @click="openFormScanner">📷</button>
          </div>
          <small class="field-hint">{{ $t('productsView.barcodeHint') }}</small>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>{{ $t('common.price') }} *</label>
            <input v-model.number="form.price" type="number" step="0.01" min="0" required />
          </div>
          <div class="form-group">
            <label>{{ $t('common.stock') }}</label>
            <input v-model="form.stock" type="number" min="0" step="1" :placeholder="$t('productsView.stockUnknown')" />
          </div>
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.lowStockThreshold') }}</label>
          <input v-model.number="form.low_stock_threshold" type="number" min="0" :placeholder="String(defaultLowStockThreshold)" />
          <small class="field-hint">{{ $t('productsView.lowStockThresholdHint') }}</small>
        </div>
        <div class="form-group">
          <label>{{ $t('common.category') }}</label>
          <select v-model="form.category_id">
            <option :value="null">— {{ $t('productsView.noCategory') }} —</option>
            <option v-for="c in categoriesStore.items" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </div>
        <div class="form-group">
          <label>{{ $t('common.description') }}</label>
          <textarea v-model="form.description" rows="2"></textarea>
        </div>
        <div class="form-group photo-field" data-testid="photo-field">
          <label>{{ $t('productImage.photo') }}</label>
          <div class="photo-row">
            <ProductImage v-if="formImageSrc" :product="formPreviewProduct" :preview-src="formImageSrc" size="form" :interactive="false" vignette />
            <div class="photo-actions">
              <label class="btn-secondary photo-pick">
                <AppIcon name="camera" :size="16" /> {{ formImageSrc ? $t('productImage.replace') : $t('productImage.choose') }}
                <input type="file" accept="image/*" data-testid="photo-input" @change="loadImage" />
              </label>
              <button v-if="formImageSrc" type="button" class="btn-secondary" data-testid="photo-remove" @click="removeImage">{{ $t('productImage.remove') }}</button>
              <small v-if="imageBusy" class="field-hint" aria-live="polite">{{ $t('productImage.preparing') }}</small>
              <small v-else-if="imageWeight" class="field-hint" data-testid="photo-weight">{{ $t('productImage.weight', imageWeight) }}</small>
            </div>
          </div>
          <label for="pf-image-url" class="photo-url-label">{{ $t('productImage.urlLabel') }}</label>
          <input id="pf-image-url" v-model="remoteImageUrl" type="url" inputmode="url" dir="ltr" placeholder="https://..." />
        </div>
        <details class="product-sheet" :open="hasSheetData(form)">
          <summary>{{ $t('productDetails.title') }}</summary>
          <p class="field-hint">{{ $t('productDetails.hint') }}</p>
          <div class="form-group">
            <label for="pd-lab">{{ $t('productDetails.laboratory') }}</label>
            <input id="pd-lab" v-model="form.laboratory" dir="auto" />
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-dci">{{ $t('productDetails.dci') }}</label>
              <input id="pd-dci" v-model="form.dci" dir="auto" />
            </div>
            <div class="form-group">
              <label for="pd-dosage">{{ $t('productDetails.dosage') }}</label>
              <input id="pd-dosage" v-model="form.dosage" dir="auto" />
            </div>
          </div>
          <div class="form-group">
            <label for="pd-composition">{{ $t('productDetails.composition') }}</label>
            <textarea id="pd-composition" v-model="form.composition" rows="2" dir="auto"></textarea>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-form">{{ $t('productDetails.dosageForm') }}</label>
              <input id="pd-form" v-model="form.dosage_form" dir="auto" />
            </div>
            <div class="form-group">
              <label for="pd-presentation">{{ $t('productDetails.presentation') }}</label>
              <input id="pd-presentation" v-model="form.presentation" dir="auto" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-class">{{ $t('productDetails.therapeuticClass') }}</label>
              <input id="pd-class" v-model="form.therapeutic_class" dir="auto" />
            </div>
            <div class="form-group">
              <label for="pd-atc">{{ $t('productDetails.atcCode') }}</label>
              <input id="pd-atc" v-model="form.atc_code" dir="ltr" placeholder="N02BE01" maxlength="7" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-nature">{{ $t('productDetails.nature') }}</label>
              <input id="pd-nature" v-model="form.product_nature" list="pd-natures" dir="auto" />
              <datalist id="pd-natures"><option v-for="n in PRODUCT_NATURES" :key="n" :value="n" /></datalist>
            </div>
            <div class="form-group">
              <label for="pd-medicine">{{ $t('productDetails.isMedicine') }}</label>
              <select id="pd-medicine" v-model="form.is_medicine">
                <option v-for="o in flagOptions" :key="String(o.value)" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-status">{{ $t('productDetails.status') }}</label>
              <select id="pd-status" v-model="form.market_status">
                <option :value="null">— {{ $t('productDetails.unknown') }} —</option>
                <option v-for="s in MARKET_STATUSES" :key="s" :value="s">{{ $t(`productDetails.statuses.${s}`) }}</option>
              </select>
            </div>
            <div class="form-group">
              <label for="pd-tableau">{{ $t('productDetails.tableau') }}</label>
              <select id="pd-tableau" v-model="form.tableau">
                <option :value="null">— {{ $t('productDetails.none') }} —</option>
                <option v-for="tb in TABLEAUX" :key="tb" :value="tb">{{ $t('productDetails.tableauValue', { tableau: tb }) }}</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-ppv">{{ $t('productDetails.ppv') }}</label>
              <input id="pd-ppv" v-model="form.ppv" type="number" step="0.01" min="0" />
            </div>
            <div class="form-group">
              <label for="pd-ph">{{ $t('productDetails.hospitalPrice') }}</label>
              <input id="pd-ph" v-model="form.hospital_price" type="number" step="0.01" min="0" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-reimb">{{ $t('productDetails.reimbursable') }}</label>
              <select id="pd-reimb" v-model="form.is_reimbursable">
                <option v-for="o in flagOptions" :key="String(o.value)" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
            <div class="form-group">
              <label for="pd-rate">{{ $t('productDetails.rate') }}</label>
              <input id="pd-rate" v-model="form.reimbursement_rate" type="number" min="0" max="100" step="1" />
            </div>
          </div>
          <div class="form-row">
            <div class="form-group">
              <label for="pd-generic">{{ $t('productDetails.isGeneric') }}</label>
              <select id="pd-generic" v-model="form.is_generic">
                <option v-for="o in flagOptions" :key="String(o.value)" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
            <div class="form-group">
              <label for="pd-rx">{{ $t('productDetails.prescription') }}</label>
              <select id="pd-rx" v-model="form.requires_prescription">
                <option v-for="o in flagOptions" :key="String(o.value)" :value="o.value">{{ o.label }}</option>
              </select>
            </div>
          </div>
          <div class="form-group">
            <label for="pd-notice">{{ $t('productDetails.noticeUrl') }}</label>
            <input id="pd-notice" v-model="form.notice_url" type="url" dir="ltr" placeholder="https://..." />
          </div>
        </details>
        <div v-if="formError" class="error" aria-live="polite" role="alert">{{ formError }}</div>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="showForm = false">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary">{{ $t('common.save') }}</button>
        </div>
      </form>
    </Modal>
    <BulkImportModal v-if="showBulk" :title="$t('productsView.importing')" :field-map="productFields" :create-rows="createRows" @close="showBulk = false" />
    <Modal v-if="deleteConfirmation" title="Supprimer les produits" @close="deleteConfirmation = false">
      <p>Cette action est définitive pour {{ selectedIds.size }} produit(s).</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary" @click="deleteConfirmation = false">Annuler</button>
        <button type="button" class="btn-danger" @click="confirmBulkDelete">Supprimer</button>
      </div>
    </Modal>
    <Modal v-if="deleteTarget" title="Supprimer le produit" @close="deleteTarget = null">
      <p>Supprimer « {{ deleteTarget.name }} » ? Cette action est définitive.</p>
      <div class="form-actions">
        <button type="button" class="btn-secondary" @click="deleteTarget = null">Annuler</button>
        <button type="button" class="btn-danger" @click="confirmDelete">Supprimer</button>
      </div>
    </Modal>
    <Modal v-if="showScanner" :title="scannerTarget === 'form' ? $t('productsView.scanBarcode') : $t('productsView.scanProduct')" @close="showScanner = false">
      <BarcodeScanner @scan="handleScan" />
    </Modal>
    <Modal v-if="adjustTarget" :title="$t('productsView.adjustStockTitle', { name: adjustTarget.name })" @close="adjustTarget = null">
      <form @submit.prevent="submitAdjust">
        <div class="form-group">
          <label>{{ $t('productsView.adjustCurrentStock') }}</label>
          <input :value="adjustTarget.stock" type="number" disabled />
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.adjustQuantity') }} *</label>
          <input v-model.number="adjustForm.delta" type="number" required />
          <small class="field-hint">{{ $t('productsView.adjustQuantityHint') }}</small>
        </div>
        <div class="form-group">
          <label>{{ $t('productsView.adjustReason') }}</label>
          <select v-model="adjustForm.reason">
            <option value="correction">{{ $t('productsView.reasonCorrection') }}</option>
            <option value="restock">{{ $t('productsView.reasonRestock') }}</option>
            <option value="damage">{{ $t('productsView.reasonDamage') }}</option>
            <option value="loss">{{ $t('productsView.reasonLoss') }}</option>
            <option value="other">{{ $t('productsView.reasonOther') }}</option>
          </select>
        </div>
        <div v-if="adjustError" class="error" aria-live="polite" role="alert">{{ adjustError }}</div>
        <div class="form-actions">
          <button type="button" class="btn-secondary" @click="adjustTarget = null">{{ $t('common.cancel') }}</button>
          <button type="submit" class="btn-primary">{{ $t('productsView.adjustSubmit') }}</button>
        </div>
      </form>
    </Modal>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { useProductsStore, isLowStock, isDuplicateKeyError } from '../stores/products.js'
import { useCategoriesStore } from '../stores/categories.js'
import { useAuthStore } from '../stores/auth.js'
import { db } from '../services/database/index.js'
import { formatMoney } from '../utils/format.js'
import { MARKET_STATUSES, TABLEAUX, PRODUCT_NATURES, normalizeProductDetails, toProductForm, cloneProductForm } from '../services/catalog/productDetails.js'
import { countActiveFilters, emptyProductFilters, filterProducts } from '../services/catalog/productFilters.js'
import { APP_CONFIG, STORAGE_KEYS } from '../config/index.js'
import { useToast } from '../composables/useToast.js'
import Modal from '../components/common/Modal.vue'
import BulkImportModal from '../components/common/BulkImportModal.vue'
import Pagination from '../components/common/Pagination.vue'
import BarcodeScanner from '../components/scanner/BarcodeScanner.vue'
import { usePagination } from '../composables/usePagination.js'
import { useDebouncedRef } from '../composables/useDebounce.js'
import { useI18n } from 'vue-i18n'
import AppIcon from '../components/common/AppIcon.vue'
import ProductImage from '../components/catalog/ProductImage.vue'
import { hasImage, imageFieldsForSave, loadFullImage, makeProductImages, productListSelect } from '../services/catalog/productImage.js'

const store = useProductsStore()
const categoriesStore = useCategoriesStore()
const auth = useAuthStore()
const toast = useToast()
const { t } = useI18n()
const defaultLowStockThreshold = APP_CONFIG.lowStockThreshold
const search = ref('')
const debouncedSearch = useDebouncedRef(search, 300)
const showForm = ref(false)
const showBulk = ref(false)
const showScanner = ref(false)
const scannerTarget = ref('search')
const form = ref({})
const selectedIds = ref(new Set())
const deleteConfirmation = ref(false)
const deleteTarget = ref(null)
const formError = ref('')
const adjustTarget = ref(null)
const adjustForm = ref({ delta: 0, reason: 'correction' })
const adjustError = ref('')
const productFields = {
  name: ['name', 'nom'],
  barcode: ['barcode', 'code_barres', 'codebarres'],
  price: ['price', 'prix'],
  stock: ['stock'],
  category_id: ['category_id', 'categorie_id', 'categorie', 'category'],
  image_url: ['image_url', 'image'],
  laboratory: ['laboratory', 'laboratoire', 'distributeur', 'fabricant', 'distributeur_ou_fabriquant', 'distributeur_ou_fabricant'],
  dci: ['dci'],
  composition: ['composition'],
  dosage: ['dosage'],
  dosage_form: ['dosage_form', 'forme'],
  presentation: ['presentation'],
  therapeutic_class: ['therapeutic_class', 'classe_therapeutique'],
  atc_code: ['atc_code', 'code_atc', 'atc'],
  market_status: ['market_status', 'statut'],
  tableau: ['tableau'],
  product_nature: ['product_nature', 'nature_du_produit', 'nature'],
  is_medicine: ['is_medicine', 'medicament'],
  ppv: ['ppv'],
  hospital_price: ['hospital_price', 'prix_hospitalier', 'ph'],
  is_reimbursable: ['is_reimbursable', 'remboursement', 'remboursable'],
  reimbursement_rate: ['reimbursement_rate', 'taux_remboursement', 'taux'],
  notice_url: ['notice_url', 'notice', 'notice_en_francais']
}
const flagOptions = computed(() => [
  { value: null, label: `— ${t('productDetails.unknown')} —` },
  { value: true, label: t('productDetails.yes') },
  { value: false, label: t('productDetails.no') }
])
const SHEET_FIELDS = ['laboratory', 'composition', 'therapeutic_class', 'atc_code', 'market_status', 'tableau', 'product_nature', 'notice_url', 'is_reimbursable', 'ppv', 'hospital_price']

function hasSheetData(product) {
  return SHEET_FIELDS.some(key => product[key] !== null && product[key] !== undefined && product[key] !== '')
}

/** Pastilles de la carte produit : seulement ce qui est connu. */
function sheetTags(p) {
  const tags = []
  if (p.atc_code) tags.push({ key: 'atc', label: `ATC ${p.atc_code}` })
  if (p.tableau) tags.push({ key: 'tableau', label: t('productDetails.tableauValue', { tableau: p.tableau }), tone: 'warn' })
  if (p.requires_prescription) tags.push({ key: 'rx', label: t('productDetails.prescriptionShort'), tone: 'warn' })
  if (p.is_reimbursable === 1 || p.is_reimbursable === true) {
    tags.push({ key: 'reimb', label: p.reimbursement_rate ? t('productDetails.reimbursedRate', { rate: p.reimbursement_rate }) : t('productDetails.reimbursed'), tone: 'ok' })
  } else if (p.is_reimbursable === 0 || p.is_reimbursable === false) {
    tags.push({ key: 'reimb', label: t('productDetails.notReimbursed') })
  }
  if (p.market_status && p.market_status !== 'marketed') tags.push({ key: 'status', label: t(`productDetails.statuses.${p.market_status}`), tone: 'danger' })
  return tags
}

onMounted(async () => {
  await Promise.all([store.fetchAll(), categoriesStore.fetchAll()])
})

async function refreshProducts() {
  await Promise.all([store.fetchAll(), categoriesStore.fetchAll()])
}

const showFilters = ref(false)
const filters = ref(emptyProductFilters())
const activeFilterCount = computed(() => countActiveFilters(filters.value))
const flagFilterOptions = computed(() => [
  { value: 'any', label: t('productFilters.all') },
  { value: 'yes', label: t('productDetails.yes') },
  { value: 'no', label: t('productDetails.no') },
  { value: 'unknown', label: t('productDetails.unknown') }
])
function resetFilters() {
  filters.value = emptyProductFilters()
}
watch(filters, () => resetPage(), { deep: true })

// La recherche (saisie ou scan) interroge la base, pas la liste chargée à l'écran.
const searchResults = ref(null)
const searching = ref(false)
const searchError = ref('')
let searchSeq = 0
async function runSearch() {
  const term = debouncedSearch.value.trim()
  const seq = ++searchSeq
  searchError.value = ''
  if (!term) {
    searchResults.value = null
    searching.value = false
    return
  }
  searching.value = true
  try {
    const rows = await store.search(term)
    if (seq === searchSeq) searchResults.value = rows
  } catch (e) {
    if (seq === searchSeq) { searchResults.value = []; searchError.value = e.message }
  } finally {
    if (seq === searchSeq) searching.value = false
  }
}
watch(debouncedSearch, runSearch)
// Après création / modification / suppression, la recherche en cours est relancée.
// deep: 1 : une fiche remplacée dans la liste (modification) compte aussi, pas seulement un ajout.
watch(() => store.items, () => { if (debouncedSearch.value.trim()) runSearch() }, { deep: 1 })
const searched = computed(() => searchResults.value ?? store.items)
const filtered = computed(() => filterProducts(searched.value, filters.value, { isLowStock }))
const referenceCount = computed(() => store.items.filter(p => p.source === 'cnops-2014' || p.source === 'ammps').length)
const ammpsCount = computed(() => store.items.filter(p => p.source === 'ammps').length)
// Affichage : grille (cartes), liste compacte ou tableau triable ; mémorisé sur le poste.
const VIEW_MODES = ['grid', 'list', 'table']
const TABLE_COLUMNS = [
  { key: 'product', sort: 'name' },
  { key: 'laboratory', sort: 'laboratory', cls: 'hide-md' },
  { key: 'barcode', cls: 'hide-sm' },
  { key: 'category', cls: 'hide-md' },
  { key: 'stock', sort: 'stock' },
  { key: 'price', sort: 'price', cls: 'num' },
  { key: 'actions', cls: 'row-actions' }
]
const savedView = localStorage.getItem(STORAGE_KEYS.productsView)
const viewMode = ref(VIEW_MODES.includes(savedView) ? savedView : 'grid')
function setView(mode) {
  viewMode.value = mode
  localStorage.setItem(STORAGE_KEYS.productsView, mode)
}
const sortKey = ref('')
const sortDir = ref(1)
function toggleSort(key) {
  if (sortKey.value !== key) { sortKey.value = key; sortDir.value = 1 }
  else if (sortDir.value === 1) sortDir.value = -1
  else sortKey.value = ''
  resetPage()
}
// Un stock ou un prix inconnu reste en fin de liste, quel que soit le sens du tri.
const sorted = computed(() => {
  const key = sortKey.value
  if (!key) return filtered.value
  const value = p => (key === 'name' || key === 'laboratory' ? (p[key] || null) : (p[key] === null || p[key] === undefined || p[key] === '' ? null : Number(p[key])))
  return [...filtered.value].sort((a, b) => {
    const x = value(a)
    const y = value(b)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    return (typeof x === 'string' ? x.localeCompare(y, 'fr', { sensitivity: 'base', numeric: true }) : x - y) * sortDir.value
  })
})
const stockLabel = p => (p.stock === null || p.stock === undefined ? t('productsView.stockUnknown') : `${p.stock} ${t('productsView.inStock')}`)
const { page, pageSize, totalPages, paginated, goToPage, resetPage } = usePagination(sorted)
const allSelected = computed(() => paginated.value.length > 0 && paginated.value.every(product => selectedIds.value.has(product.id)))

function changePageSize(size) {
  pageSize.value = size
  resetPage()
}

function toggleSelection(id) {
  const next = new Set(selectedIds.value)
  next.has(id) ? next.delete(id) : next.add(id)
  selectedIds.value = next
}

function toggleAll() {
  const next = new Set(selectedIds.value)
  if (allSelected.value) paginated.value.forEach(product => next.delete(product.id))
  else paginated.value.forEach(product => next.add(product.id))
  selectedIds.value = next
}

async function handleScan(code) {
  if (scannerTarget.value === 'form') {
    form.value.barcode = code
    showScanner.value = false
    formError.value = ''
    try {
      const existingProduct = await store.findBarcodeConflict(code, form.value.id)
      if (existingProduct) formError.value = t('productsView.duplicateBarcode', { name: existingProduct.name })
    } catch { /* vérifié de nouveau à l'enregistrement */ }
    return
  }
  search.value = code
  showScanner.value = false
  resetPage()
}

function openFormScanner() {
  scannerTarget.value = 'form'
  showScanner.value = true
}

function openSearchScanner() {
  scannerTarget.value = 'search'
  showScanner.value = true
}

function requestBulkDelete() {
  deleteConfirmation.value = true
}

async function confirmBulkDelete() {
  try {
    const currentPageIds = new Set(paginated.value.map(product => product.id))
    const idsToRemove = [...selectedIds.value].filter(id => currentPageIds.has(id))
    await store.removeMany(idsToRemove)
    selectedIds.value = new Set([...selectedIds.value].filter(id => !currentPageIds.has(id)))
    deleteConfirmation.value = false
  } catch (error) { toast.error(error.message) }
}

function getCategoryName(id) {
  return categoriesStore.items.find(c => c.id === id)?.name
}

// Nom de la fiche copiée par « Dupliquer » (titre du formulaire) ; vide pour créer ou modifier.
const cloneOf = ref('')
// Isole le nom (souvent en latin) dans un titre arabe, pour que « » restent à leur place.
const isolatedCloneName = computed(() => String.fromCharCode(0x2068) + cloneOf.value + String.fromCharCode(0x2069))

function openClone(p) {
  form.value = cloneProductForm(p, t('productsView.copySuffix'))
  formOriginal.value = {}
  cloneOf.value = p.name
  formError.value = ''
  resetImageState()
  // La copie reprend la photo : en mode Supabase, la liste n'a que la miniature.
  if (hasImage(p) && p.image_url === undefined) {
    const formRef = form.value
    loadFullImage(p).then(url => { if (form.value === formRef && url && form.value.image_url === undefined) form.value.image_url = url }).catch(() => {})
  }
  showForm.value = true
}

function openForm(p = null) {
  cloneOf.value = ''
  form.value = p
    ? toProductForm(p)
    : { name: '', barcode: '', price: 0, stock: null, low_stock_threshold: null, category_id: null, description: '', image_url: '', ppv: null, hospital_price: null, is_medicine: null, is_generic: null, is_reimbursable: null, requires_prescription: null, market_status: null, tableau: null }
  formOriginal.value = p ? { image_url: p.image_url, image_thumb: p.image_thumb } : {}
  formError.value = ''
  resetImageState()
  // Photo complète lue pour l'aperçu seulement : elle n'est renvoyée que si elle change.
  if (p && hasImage(p) && p.image_url === undefined) {
    const formRef = form.value
    loadFullImage(p).then(url => { if (form.value === formRef) storedImage.value = url }).catch(() => {})
  }
  showForm.value = true
}

// ----- Photo du produit (formulaire) -----
// Fiche ouverte telle qu'enregistrée (photo et miniature) : sert à savoir ce qui a changé.
const formOriginal = ref({})
// Photo complète déjà enregistrée, lue pour l'aperçu quand la liste ne l'a pas chargée.
const storedImage = ref(null)
const imageBusy = ref(false)
const imageWeight = ref(null)

function resetImageState() {
  storedImage.value = null
  imageBusy.value = false
  imageWeight.value = null
}

/** Photo montrée dans le formulaire : nouvelle photo, adresse saisie ou photo enregistrée. */
const formImageSrc = computed(() => {
  if (form.value.image_url === null || form.value.image_url === '') return null
  return form.value.image_url || storedImage.value || null
})
// PPV saisi en DH dans le formulaire : la vignette de l'aperçu l'affiche déjà.
const formPreviewProduct = computed(() => {
  const ppv = Number(String(form.value.ppv ?? '').replace(',', '.'))
  return { ...form.value, ppv_cents: Number.isFinite(ppv) && ppv > 0 ? Math.round(ppv * 100) : null }
})
// Adresse d'une photo en ligne ; une photo importée (data URL) n'est pas affichée dans ce champ.
const remoteImageUrl = computed({
  get: () => (typeof form.value.image_url === 'string' && !form.value.image_url.startsWith('data:') ? form.value.image_url : ''),
  set: value => {
    const url = String(value || '').trim()
    form.value.image_url = url || null
    form.value.image_thumb = null
    imageWeight.value = null
  }
})

const kb = dataUrl => Math.max(1, Math.round((dataUrl.length * 3) / 4 / 1024))

async function loadImage(event) {
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  formError.value = ''
  if (file.size > 20 * 1024 * 1024) {
    formError.value = t('productImage.tooLarge')
    return
  }
  imageBusy.value = true
  try {
    const { full, thumb } = await makeProductImages(file)
    form.value.image_url = full
    form.value.image_thumb = thumb
    imageWeight.value = { thumb: thumb ? kb(thumb) : 0, full: kb(full) }
  } catch {
    formError.value = t('productImage.unreadable')
  } finally {
    imageBusy.value = false
  }
}

function removeImage() {
  form.value.image_url = null
  form.value.image_thumb = null
  storedImage.value = null
  imageWeight.value = null
}

async function createRows(rows, onProgress = () => {}) {
  const barcodes = rows.map(row => String(row.barcode || '').trim())
  const missingBarcodeRow = rows.findIndex(row => !String(row.barcode || '').trim())
  if (missingBarcodeRow !== -1) throw new Error(`Code-barres manquant a la ligne ${missingBarcodeRow + 1}`)

  const repeatedBarcode = barcodes.find((barcode, index) => barcode && barcodes.indexOf(barcode) !== index)
  if (repeatedBarcode) throw new Error(`Code-barres duplique dans le fichier : ${repeatedBarcode}`)

  // Vérifié dans la base, par lots : une liste « in » de milliers de codes dépasserait
  // la longueur maximale d'URL de PostgREST.
  const existingProducts = []
  for (let i = 0; i < barcodes.length && !existingProducts.length; i += 200) {
    existingProducts.push(...await db.find('products', { select: productListSelect(db), where: { barcode: ['in', barcodes.slice(i, i + 200)] } }))
  }
  if (existingProducts.length) {
    const existingBarcode = existingProducts[0].barcode
    throw new Error(`Ce code-barres existe deja : ${existingBarcode}. Supprimez-le du fichier ou utilisez un autre code.`)
  }

  for (const [index, row] of rows.entries()) {
    if (!row.name) throw new Error('Chaque produit doit avoir un nom')
    const category = categoriesStore.items.find(item => item.id === row.category_id || item.name.toLowerCase() === row.category_id?.toLowerCase())
    // Stock vide = inconnu (null), jamais 0.
    const { value, error } = normalizeProductDetails({ ...row, price: Number(row.price || 0), category_id: category?.id || null, image_url: row.image_url || '' })
    if (error) throw new Error(`${t('productDetails.errorAtRow', { row: index + 1 })} ${t(`productDetails.errors.${error}`)}`)
    await store.create(value)
    onProgress(index + 1)
  }
  showBulk.value = false
}

async function save() {
  formError.value = ''
  const { value, error } = normalizeProductDetails(imageFieldsForSave(form.value, formOriginal.value))
  if (error) {
    formError.value = t(`productDetails.errors.${error}`)
    return
  }
  try {
    const conflict = await store.findBarcodeConflict(value.barcode, value.id)
    if (conflict) {
      formError.value = t('productsView.duplicateBarcode', { name: conflict.name })
      return
    }
    if (value.id) {
      await store.update(value.id, value)
    } else {
      await store.create(value)
    }
    showForm.value = false
  } catch (e) {
    formError.value = isDuplicateKeyError(e)
      ? t('productsView.duplicateBarcode', { name: (await store.findBarcodeConflict(value.barcode, value.id).catch(() => null))?.name || value.barcode })
      : e.message
  }
}

function requestDelete(p) {
  deleteTarget.value = p
}

async function confirmDelete() {
  await store.remove(deleteTarget.value.id)
  deleteTarget.value = null
}

function openAdjust(p) {
  adjustTarget.value = p
  adjustForm.value = { delta: 0, reason: 'correction' }
  adjustError.value = ''
}

async function submitAdjust() {
  adjustError.value = ''
  const delta = Number(adjustForm.value.delta)
  if (!delta) {
    adjustError.value = t('productsView.adjustQuantityHint')
    return
  }
  try {
    await store.adjustStock(adjustTarget.value.id, delta, adjustForm.value.reason)
    adjustTarget.value = null
  } catch (e) { adjustError.value = e.message }
}
</script>

<style scoped>
.reference-note { margin: 0 0 14px; padding: 10px 14px; border-radius: 10px; background: var(--info-soft); border: 1px solid var(--info-line); color: var(--info-ink); font-size: .9rem; }
.dci { margin: 2px 0; color: var(--muted); font-size: .82rem; }
.sheet-tags { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
.sheet-tag { font-size: .72rem; padding: 2px 8px; border-radius: 999px; background: var(--surface-2); color: var(--ink); border: 1px solid var(--line); text-decoration: none; }
.sheet-tag.ok { background: var(--success-soft); color: var(--success-ink); border-color: var(--success-line); }
.sheet-tag.warn { background: var(--warning-soft); color: var(--warning-ink); border-color: var(--warning-line); }
.sheet-tag.danger { background: var(--danger-soft); color: var(--danger-ink); border-color: var(--danger-line); }
.sheet-tag.link { color: var(--brand-strong); border-color: var(--brand-soft); }
.filters-panel { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px 14px; align-items: end; margin: 0 0 14px; padding: 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.filters-panel .form-group { margin: 0; }
.price-range { display: flex; align-items: center; gap: 6px; }
.price-range input { min-width: 0; }
.low-stock-filter { display: flex; align-items: center; gap: 6px; font-size: .9rem; }
.filters-footer { grid-column: 1 / -1; display: flex; justify-content: space-between; align-items: center; color: var(--muted); font-size: .88rem; }
.filters-count { margin-inline-start: 6px; padding: 0 7px; border-radius: 999px; background: var(--brand); color: #fff; font-size: .75rem; }
.photo-field .photo-row { display: flex; align-items: center; gap: 22px; margin: 4px 0 8px; }
.photo-field .photo-row > .pimg { margin-block-end: 8px; }
.photo-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.photo-actions .field-hint { flex-basis: 100%; margin: 0; }
.photo-pick { position: relative; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
.photo-pick input { position: absolute; inset: 0; opacity: 0; cursor: pointer; width: 100%; }
.photo-pick:focus-within { outline: 2px solid var(--brand); outline-offset: 2px; }
.photo-url-label { font-weight: 400 !important; font-size: .8rem; color: var(--muted); }
.product-sheet { margin: 8px 0 12px; border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; }
.product-sheet summary { cursor: pointer; font-weight: 600; padding: 4px 0; }
.price-source { color: var(--muted); font-weight: 400; font-size: .75rem; }
.toolbar { display: flex; gap: 12px; margin-bottom: 20px; flex-wrap: wrap; align-items: center; }
.search-container { display: flex; align-items: center; flex: 1 1 240px; min-width: 200px; position: relative; }
.search { width: 100%; padding: 10px 44px 10px 14px; border: 1px solid var(--line-strong); border-radius: 10px; font-size: 0.95rem; box-sizing: border-box; transition: border-color .15s, box-shadow .15s; }
.search:focus { outline: none; border-color: var(--info); box-shadow: 0 0 0 3px rgba(59, 130, 246, .15); }
.camera-btn { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; background: var(--info-soft); border: none; border-radius: 8px; font-size: 1.1rem; line-height: 1; cursor: pointer; padding: 0; }
.camera-btn:hover { background: var(--info-soft); }
.camera-btn:active { transform: translateY(-50%) scale(0.94); }
.btn-primary { background: var(--brand-strong); color: white; border: none; padding: 10px 18px; border-radius: 8px; cursor: pointer; font-weight: 500; }
.btn-secondary { background: var(--line); color: var(--ink); border: none; padding: 10px 18px; border-radius: 8px; cursor: pointer; }
.select-all { display: inline-flex; align-items: center; gap: 6px; color: var(--ink); font-size: .9rem; }
.bulk-delete { padding: 10px 12px; border: 1px solid var(--danger-line); border-radius: 8px; background: var(--danger-soft); color: var(--danger); cursor: pointer; }
.products-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; }
.product-card {
  background: white; border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; box-shadow: var(--shadow);
  display: flex; flex-direction: column; gap: 8px;
}
.product-card:hover { transform: translateY(-3px); box-shadow: 0 16px 30px rgba(16, 48, 34,.12); }
.select-item { align-self: flex-start; width: 16px; height: 16px; }
.product-head { display: flex; align-items: flex-start; gap: 18px; }
.product-head h3 { margin: 0; font-size: 1rem; }
.ph-title { flex: 1; min-width: 0; display: flex; justify-content: space-between; align-items: start; gap: 8px; }
/* Avec photo : nom et stock l'un sous l'autre, à côté de la boîte (la vignette déborde en bas). */
.product-head.with-photo { padding-block-end: 8px; }
.product-head.with-photo .ph-title { flex-direction: column; justify-content: flex-start; gap: 6px; padding-block-start: 2px; }
.badge { background: var(--success-soft); color: var(--success-ink); padding: 2px 8px; border-radius: 12px; font-size: 0.75rem; font-weight: 600; }
.badge.low { background: var(--danger-soft); color: var(--danger-ink); }
.barcode, .category { margin: 0; font-size: 0.85rem; color: var(--muted); }
.price { margin: 8px 0; font-size: 1.3rem; font-weight: 700; color: var(--brand); }
.actions { display: flex; gap: 8px; margin-top: auto; }
.btn-icon { background: var(--surface-2); border: none; padding: 6px 10px; border-radius: 6px; cursor: pointer; }
.btn-icon:hover { background: var(--brand-soft); transform: translateY(-1px); }
.btn-icon.danger:hover { background: var(--danger-soft); }
.empty { text-align: center; padding: 40px; color: var(--muted); }
.hint { color: var(--muted); font-size: .9rem; }
.form-group { margin-bottom: 12px; }
.form-group label { display: block; margin-bottom: 4px; font-size: 0.9rem; font-weight: 500; }
.form-group input, .form-group select, .form-group textarea {
  width: 100%; padding: 8px 10px; border: 1px solid var(--line-strong); border-radius: 6px; font-size: 0.95rem; box-sizing: border-box;
}
.barcode-field { display: flex; gap: 8px; }
.clone-hint { margin: 0 0 12px; }
.barcode-field input { min-width: 0; }
.scan-form-barcode { flex: 0 0 42px; padding: 0; }
.field-hint { display: block; color: var(--muted); font-size: .8rem; margin-top: 4px; }
.form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
.btn-danger { background: var(--danger-solid); color: white; border: none; padding: 10px 14px; border-radius: 6px; cursor: pointer; }
.error { margin: 0 0 12px; color: var(--danger); background: var(--danger-soft); padding: 8px; border-radius: 6px; }

@media (max-width: 640px) {
  /* Téléphone : recherche pleine largeur, puis les boutons se partagent les lignes
     (avant : colonne où flex-basis 240px devenait une hauteur → grand vide au-dessus de la recherche). */
  .toolbar { gap: 8px; margin-bottom: 14px; }
  .search-container { order: -1; flex: 1 1 100%; min-width: 0; }
  .search { font-size: 16px; min-height: 46px; } /* 16px avoids iOS auto-zoom on focus */
  .camera-btn { width: 38px; height: 38px; }
  .toolbar > .btn-primary, .toolbar > .btn-secondary, .toolbar > .bulk-delete { flex: 1 1 auto; min-height: 44px; padding: 10px 12px; text-align: center; white-space: nowrap; }
  .view-switch button { min-width: 44px; min-height: 42px; }
  .select-all { min-height: 44px; }
}
/* Sélecteur d'affichage */
.view-switch { display: inline-flex; border: 1px solid var(--line-strong); border-radius: var(--radius-sm); overflow: hidden; background: var(--surface); }
.view-switch button { display: inline-flex; align-items: center; gap: 6px; height: 38px; padding: 0 12px; border: 0; background: transparent; color: var(--muted); font-weight: 600; cursor: pointer; }
.view-switch button + button { border-inline-start: 1px solid var(--line); }
.view-switch button:hover { color: var(--ink); background: var(--surface-2); }
.view-switch button.on { background: var(--ink); color: var(--surface); }
.view-switch button:focus-visible { outline: 3px solid var(--focus-ring); outline-offset: -3px; }

/* Tableau */
.table-scroll { overflow-x: auto; margin-bottom: 16px; }
.products-table th.cb, .products-table td.cb { width: 36px; padding-inline-end: 0; }
.products-table .th-sort { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-transform: inherit; letter-spacing: inherit; cursor: pointer; }
.products-table .th-sort:hover { color: var(--ink); }
.products-table .arrow { font-size: .7rem; opacity: .7; }
.products-table th.num, .products-table td.num { text-align: end; }
.products-table td.num small { display: block; color: var(--muted); font-size: .7rem; }
.products-table .t-product { min-width: 220px; }
.products-table .t-cell { display: flex; align-items: center; gap: 10px; }
.products-table .t-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.products-table .t-product small { color: var(--muted); font-size: .78rem; }
.products-table .mono { font-variant-numeric: tabular-nums; font-size: .84rem; color: var(--muted); unicode-bidi: isolate; direction: ltr; }
.products-table .num strong, .product-row .r-price, .price .amount { unicode-bidi: isolate; direction: ltr; white-space: nowrap; }
.products-table tbody tr:hover, .product-row:hover { background: var(--surface-2); }
tr.selected, .product-row.selected { background: var(--brand-soft) !important; }
.row-actions { white-space: nowrap; text-align: end; }
.products-table .badge, .product-row .badge { white-space: nowrap; }
.row-actions .btn-icon { padding: 4px 6px; }

/* Liste */
.products-list { list-style: none; margin: 0 0 16px; padding: 0; overflow: hidden; }
.product-row { display: grid; grid-template-columns: auto 1fr auto auto auto; align-items: center; gap: 14px; padding: 10px 14px; border-bottom: 1px solid var(--line); }
.product-row:last-child { border-bottom: 0; }
.product-row .r-main { display: flex; align-items: center; gap: 10px; min-width: 0; }
.product-row .r-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.product-row .r-main strong, .product-row .r-main small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.product-row .r-main small { color: var(--muted); font-size: .8rem; }
.product-row .r-price { min-width: 92px; text-align: end; }

@media (max-width: 1100px) { .products-table .hide-md { display: none; } }
@media (max-width: 720px) {
  .products-table .hide-sm { display: none; }
  .view-switch .vs-label { display: none; }
  .product-row { grid-template-columns: auto 1fr auto; }
  .product-row .badge { display: none; }
  .product-row .row-actions { grid-column: 2 / -1; text-align: start; }
}
.barcode-glyph { font-family: 'Segoe UI Symbol', 'Noto Music', 'Apple Symbols', sans-serif; letter-spacing: -.05em; }
</style>
