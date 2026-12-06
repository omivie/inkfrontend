/**
 * DataTable — Reusable data table with sort, pagination, loading states
 */

const esc = (s) => typeof Security !== 'undefined' ? Security.escapeHtml(String(s)) : String(s);

class DataTable {
  /**
   * @param {HTMLElement} container
   * @param {Object} config
   * @param {Array<{key, label, sortable?, render?, className?, align?, gst?}>} config.columns
   *   `gst` is a GST-basis sub-line for money columns — one of the frozen
   *   constants in utils/gst-basis.js, rendered as a muted second line under
   *   the header. ABSENT/EMPTY MEANS "basis not documented", never "no GST":
   *   ~25 admin money fields are backend passthrough nobody has proven, and
   *   they stay blank on purpose. See gst-basis-backend-brief-jul2026.md.
   *   Do not repurpose this slot for non-GST sub-labels — the moment anything
   *   else can live here, a blank stops meaning "undocumented".
   * @param {Function} config.onRowClick
   * @param {Function} config.onSort
   * @param {Function} config.onPageChange
   * @param {string} config.emptyMessage
   * @param {string} config.emptyIcon
   * @param {string} config.rowKey - property name for unique row ID
   * @param {boolean} config.selectable - show checkboxes for row selection
   * @param {Function} config.onSelectionChange - callback(selectedKeys: Set)
   * @param {string} config.tableClass - extra class on the <table> (e.g.
   *   'admin-table--colsized' to opt into table-layout:fixed so per-column
   *   widths are honoured exactly instead of being stretched by width:100%)
   */
  constructor(container, config) {
    this.container = container;
    this.config = config;
    this.data = [];
    this.pagination = null;
    this.sortKey = null;
    this.sortDir = 'desc';
    this.selected = new Set();
    this._focusedRow = -1;
    this._keyHandler = null;
    this._render();
  }

  setData(rows, pagination = null) {
    this.data = rows || [];
    this.pagination = pagination;
    this._render();
  }

  /** Opt-in failed-load state. setData() clears it. onRetry is optional. */
  setError(message, onRetry) {
    this.data = [];
    this.pagination = null;
    this.container.innerHTML = `
      <div class="admin-card">
        <div class="admin-empty admin-empty--error" role="alert">
          <div class="admin-empty__title">${esc(message || 'Failed to load data')}</div>
          ${onRetry ? '<button type="button" class="admin-btn admin-btn--sm dt-retry">Retry</button>' : ''}
        </div>
      </div>
    `;
    const btn = this.container.querySelector('.dt-retry');
    if (btn && onRetry) btn.addEventListener('click', onRetry);
  }

  /**
   * Swap the visible column set and repaint. Used by the per-admin column
   * picker so toggling a column never re-fetches data — it just re-renders
   * the current rows through a different column list. Sort/selection state
   * is preserved (both live outside config.columns).
   */
  setColumns(columns) {
    this.config.columns = columns || [];
    this._render();
  }

  setLoading(loading) {
    if (loading) {
      this.container.innerHTML = '<div class="admin-loader"><div class="admin-loading__spinner"></div></div>';
    }
  }

  setSort(key, dir) {
    this.sortKey = key;
    this.sortDir = dir;
    this._render();
  }

  getSelected() {
    return new Set(this.selected);
  }

  clearSelection() {
    this.selected.clear();
    this.container.querySelectorAll('.dt-select-row').forEach(cb => { cb.checked = false; });
    const selectAll = this.container.querySelector('.dt-select-all');
    if (selectAll) { selectAll.checked = false; selectAll.indeterminate = false; }
    if (this.config.onSelectionChange) this.config.onSelectionChange(this.selected);
  }

  _updateSelectAllState() {
    const selectAll = this.container.querySelector('.dt-select-all');
    if (!selectAll) return;
    const visibleKeys = this.data.map(r => String(r[this.config.rowKey]));
    const selectedVisible = visibleKeys.filter(k => this.selected.has(k));
    if (selectedVisible.length === 0) {
      selectAll.checked = false;
      selectAll.indeterminate = false;
    } else if (selectedVisible.length === visibleKeys.length) {
      selectAll.checked = true;
      selectAll.indeterminate = false;
    } else {
      selectAll.checked = false;
      selectAll.indeterminate = true;
    }
  }

  _render() {
    const { columns, onRowClick, emptyMessage, emptyIcon, selectable } = this.config;

    if (!this.data.length) {
      this.container.innerHTML = `
        <div class="admin-card">
          <div class="admin-empty">
            ${emptyIcon ? `<div class="admin-empty__icon">${emptyIcon}</div>` : ''}
            <div class="admin-empty__title">${esc(emptyMessage || 'No data found')}</div>
            <div class="admin-empty__text">Try adjusting your filters or search terms.</div>
          </div>
        </div>
      `;
      return;
    }

    let html = `<div class="admin-card admin-mb-0"><div class="admin-table-wrap"><table class="admin-table${this.config.tableClass ? ' ' + this.config.tableClass : ''}"><thead><tr>`;
    if (selectable) {
      html += '<th class="cell-select"><input type="checkbox" class="dt-select-all"></th>';
    }
    for (const col of columns) {
      const sortCls = col.sortable ? ' sortable' : '';
      const activeCls = this.sortKey === col.key ? ` sort-${this.sortDir}` : '';
      const arrow = col.sortable ? `<span class="sort-arrow">${this.sortKey === col.key ? (this.sortDir === 'asc' ? '\u25B2' : '\u25BC') : '\u25BD'}</span>` : '';
      const alignCls = col.align === 'right' ? ' cell-right' : '';
      const thExtra = col.className ? ` ${col.className}` : '';
      // GST basis, if this column's is documented. Sits AFTER the sort arrow so
      // the arrow stays inline with the label; .admin-th-sub is display:block
      // and drops to a second line. Escaped even though the inputs are frozen
      // constants — cheap, and it keeps the whole <th> render uniformly safe.
      const gstSub = col.gst ? `<span class="admin-th-sub">${esc(col.gst)}</span>` : '';
      const thTitle = col.title ? ` title="${esc(col.title)}"` : '';
      html += `<th class="${sortCls}${activeCls}${alignCls}${thExtra}" data-sort-key="${col.key || ''}"${thTitle}>${esc(col.label)}${arrow}${gstSub}</th>`;
    }
    html += '</tr></thead><tbody>';

    for (const row of this.data) {
      const rowKey = this.config.rowKey ? row[this.config.rowKey] : '';
      const rowKeyStr = String(rowKey);
      const clickable = onRowClick ? ' clickable' : '';
      const selectedCls = selectable && this.selected.has(rowKeyStr) ? ' selected' : '';
      html += `<tr class="${clickable}${selectedCls}" data-row-key="${esc(rowKeyStr)}">`;
      if (selectable) {
        const checked = this.selected.has(rowKeyStr) ? ' checked' : '';
        html += `<td class="cell-select"><input type="checkbox" class="dt-select-row" data-key="${esc(rowKeyStr)}"${checked}></td>`;
      }
      for (const col of columns) {
        const alignCls = col.align === 'right' ? ' cell-right' : '';
        const extraCls = col.className ? ` ${col.className}` : '';
        // A column with no render() shows plain text, escaped; render() owns its own markup.
        const value = col.render ? col.render(row) : esc(row[col.key] ?? '\u2014');
        html += `<td class="${alignCls}${extraCls}">${value}</td>`;
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';

    // Pagination
    if (this.pagination) {
      html += this._renderPagination();
    }

    html += '</div>';
    this.container.innerHTML = html;
    this._bindEvents();

    if (selectable) this._updateSelectAllState();
  }

  _renderPagination() {
    const p = this.pagination;
    const total = p.total || 0;
    const page = p.page || 1;
    const limit = p.limit || p.per_page || 20;
    // An UNKNOWN total is not a total of zero, and it is not the page size
    // either. `/api/admin/products` returns no pagination block at all; the
    // Products page used to substitute rows.length, so the footer read
    // "1-100 of 100" over a 3,398-row catalogue and Next went grey — 3,298
    // products unreachable (ERR-220). A caller that cannot count says so by
    // passing totalUnknown, and then only `hasMore` decides whether Next lives.
    const unknown = !!p.totalUnknown;
    const totalPages = unknown ? (p.hasMore ? page + 1 : page) : (Math.ceil(total / limit) || 1);
    const shown = this.data ? this.data.length : 0;
    const from = ((page - 1) * limit) + 1;
    const to = unknown ? from + Math.max(0, shown - 1) : Math.min(page * limit, total);

    let html = '<div class="admin-pagination">';
    if (unknown) {
      // An unknown total plus an empty page means we walked off the end — say
      // that, rather than "301-301 of many" over a table with nothing in it.
      html += shown
        ? `<span class="admin-pagination__info" title="This view's data source does not report a total.">${from}\u2013${to} of many</span>`
        : '<span class="admin-pagination__info">No further products</span>';
    } else {
      html += `<span class="admin-pagination__info">${from}\u2013${to} of ${total}</span>`;
    }
    html += '<div class="admin-pagination__btns">';
    html += `<button class="admin-pagination__btn" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>\u2190 Prev</button>`;

    // Page numbers (max 5 shown). With an unknown total there is no last page to
    // count back from, so we only ever offer the pages we can prove exist.
    const start = Math.max(1, page - 2);
    const end = Math.min(totalPages, start + 4);
    for (let i = start; i <= end; i++) {
      html += `<button class="admin-pagination__btn${i === page ? ' active' : ''}" data-page="${i}">${i}</button>`;
    }

    html += `<button class="admin-pagination__btn" data-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>Next \u2192</button>`;
    html += '</div>';

    // Per-page selector
    if (this.config.onLimitChange) {
      const perPageOpts = [20, 50, 100, 200, 300];
      html += '<div class="admin-pagination__per-page">';
      html += '<select class="admin-pagination__select" data-limit-select>';
      for (const opt of perPageOpts) {
        html += `<option value="${opt}"${opt === limit ? ' selected' : ''}>${opt} per page</option>`;
      }
      html += '</select>';
      html += '</div>';
    }

    html += '</div>';
    return html;
  }

  _bindEvents() {
    // Sort
    if (this.config.onSort) {
      this.container.querySelectorAll('th.sortable').forEach(th => {
        th.addEventListener('click', () => {
          const key = th.dataset.sortKey;
          if (this.sortKey === key) {
            if (this.sortDir === 'desc') {
              this.sortDir = 'asc';
            } else {
              this.sortKey = null;
              this.sortDir = null;
            }
          } else {
            this.sortKey = key;
            this.sortDir = 'desc';
          }
          this.config.onSort(this.sortKey, this.sortDir);
        });
      });
    }

    // Row click
    if (this.config.onRowClick) {
      this.container.querySelectorAll('tr.clickable').forEach(tr => {
        tr.addEventListener('click', (e) => {
          if (e.target.closest('button, a, input')) return;
          const sel = window.getSelection();
          if (sel && sel.toString().length > 0) return;
          const key = tr.dataset.rowKey;
          const row = this.data.find(r => String(r[this.config.rowKey]) === key);
          if (row) this.config.onRowClick(row);
        });
      });
    }

    // Selection checkboxes
    if (this.config.selectable) {
      // Select-all
      const selectAll = this.container.querySelector('.dt-select-all');
      if (selectAll) {
        selectAll.addEventListener('change', () => {
          const visibleKeys = this.data.map(r => String(r[this.config.rowKey]));
          if (selectAll.checked) {
            visibleKeys.forEach(k => this.selected.add(k));
          } else {
            visibleKeys.forEach(k => this.selected.delete(k));
          }
          this.container.querySelectorAll('.dt-select-row').forEach(cb => {
            cb.checked = selectAll.checked;
          });
          this.container.querySelectorAll('tbody tr').forEach(tr => {
            tr.classList.toggle('selected', selectAll.checked);
          });
          if (this.config.onSelectionChange) this.config.onSelectionChange(this.selected);
        });
      }

      // Individual row checkboxes
      this.container.querySelectorAll('.dt-select-row').forEach(cb => {
        cb.addEventListener('change', () => {
          const key = cb.dataset.key;
          if (cb.checked) {
            this.selected.add(key);
          } else {
            this.selected.delete(key);
          }
          cb.closest('tr')?.classList.toggle('selected', cb.checked);
          this._updateSelectAllState();
          if (this.config.onSelectionChange) this.config.onSelectionChange(this.selected);
        });
      });
    }

    // Pagination
    if (this.config.onPageChange) {
      this.container.querySelectorAll('[data-page]').forEach(btn => {
        btn.addEventListener('click', () => {
          const page = parseInt(btn.dataset.page, 10);
          if (page > 0) this.config.onPageChange(page);
        });
      });
    }

    // Per-page limit
    if (this.config.onLimitChange) {
      const sel = this.container.querySelector('[data-limit-select]');
      if (sel) {
        sel.addEventListener('change', () => {
          this.config.onLimitChange(parseInt(sel.value, 10));
        });
      }
    }

    // Keyboard navigation (j/k/Enter/x)
    if (this._keyHandler) document.removeEventListener('keydown', this._keyHandler);
    this._keyHandler = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!this.data.length) return;

      const rows = this.container.querySelectorAll('tbody tr');
      if (!rows.length) return;

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        this._focusedRow = Math.min(this._focusedRow + 1, this.data.length - 1);
        this._updateFocus(rows);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        this._focusedRow = Math.max(this._focusedRow - 1, 0);
        this._updateFocus(rows);
      } else if (e.key === 'Enter' && this._focusedRow >= 0 && this.config.onRowClick) {
        e.preventDefault();
        const row = this.data[this._focusedRow];
        if (row) this.config.onRowClick(row);
      } else if (e.key === 'x' && this._focusedRow >= 0 && this.config.selectable) {
        e.preventDefault();
        const row = this.data[this._focusedRow];
        const key = String(row[this.config.rowKey]);
        if (this.selected.has(key)) this.selected.delete(key); else this.selected.add(key);
        const cb = rows[this._focusedRow]?.querySelector('.dt-select-row');
        if (cb) cb.checked = this.selected.has(key);
        rows[this._focusedRow]?.classList.toggle('selected', this.selected.has(key));
        this._updateSelectAllState();
        if (this.config.onSelectionChange) this.config.onSelectionChange(this.selected);
      }
    };
    document.addEventListener('keydown', this._keyHandler);
  }

  _updateFocus(rows) {
    rows.forEach((tr, i) => tr.classList.toggle('dt-focused', i === this._focusedRow));
    if (rows[this._focusedRow]) {
      rows[this._focusedRow].scrollIntoView({ block: 'nearest' });
    }
  }

  destroy() {
    if (this._keyHandler) document.removeEventListener('keydown', this._keyHandler);
    this.container.innerHTML = '';
    this.data = [];
    this.selected.clear();
    this._focusedRow = -1;
  }
}

export { DataTable };
