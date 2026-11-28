(() => {
  'use strict';

  const DB_NAME = 'ellectra-invoice-studio';
  const DB_VERSION = 1;
  const STORE_BILLS = 'bills';
  const STORE_PDFS = 'pdfs';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = { db: null, bills: [], pdfs: [], editingId: null, toastTimer: null, search: '' };
  const form = $('#invoice-form');

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('This browser does not support local document storage.'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_BILLS)) db.createObjectStore(STORE_BILLS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_PDFS)) db.createObjectStore(STORE_PDFS, { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open local storage.'));
      request.onblocked = () => reject(new Error('Local storage is blocked by another open tab.'));
    });
  }

  function storeRequest(storeName, mode, action) {
    return new Promise((resolve, reject) => {
      const transaction = state.db.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not access locally saved documents.'));
      transaction.onabort = () => reject(transaction.error || new Error('Local storage transaction failed.'));
    });
  }

  function allFrom(storeName) {
    return storeRequest(storeName, 'readonly', store => store.getAll());
  }

  function putIn(storeName, value) {
    return storeRequest(storeName, 'readwrite', store => store.put(value));
  }

  function deleteFrom(storeName, id) {
    return storeRequest(storeName, 'readwrite', store => store.delete(id));
  }

  function money(amount, currency) {
    try {
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'INR' }).format(Number(amount) || 0);
    } catch (error) {
      return `${currency || 'INR'} ${(Number(amount) || 0).toFixed(2)}`;
    }
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function dateValue(date) {
    if (!date) return '—';
    const parsed = new Date(`${date}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? date : new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(parsed);
  }

  function toast(message, error = false) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.toggle('error', error);
    element.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => element.classList.remove('show'), 3000);
  }

  function displayError(error, prefix) {
    console.error(prefix, error);
    toast(`${prefix} ${error.message || 'Please try again.'}`, true);
  }

  function setView(name) {
    $$('.view').forEach(view => view.classList.toggle('active', view.id === `${name}-view`));
    $$('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === name));
    $('#breadcrumb-current').textContent = name === 'pdfs' ? 'PDF library' : name === 'editor' ? (state.editingId ? 'Edit invoice' : 'New invoice') : 'Invoices';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function newLineItem(item = {}) {
    const row = document.createElement('div');
    row.className = 'item-row';
    row.innerHTML = `<input class="item-description" aria-label="Item description" placeholder="Product or service" maxlength="180" value="${escapeHtml(item.description || '')}"><input class="item-quantity" aria-label="Quantity" type="number" min="0" step="any" value="${Number.isFinite(Number(item.quantity)) && item.quantity !== undefined ? escapeHtml(item.quantity) : '1'}"><input class="item-rate" aria-label="Unit price" type="number" min="0" step="any" placeholder="0.00" value="${item.rate === undefined ? '' : escapeHtml(item.rate)}"><span class="item-amount">₹0.00</span><button class="remove-item" type="button" aria-label="Remove item">×</button>`;
    $('#line-items').append(row);
    updateTotals();
  }

  function getItems() {
    return $$('.item-row').map(row => ({
      description: $('.item-description', row).value.trim(),
      quantity: Math.max(0, Number($('.item-quantity', row).value) || 0),
      rate: Math.max(0, Number($('.item-rate', row).value) || 0)
    }));
  }

  function calculate() {
    const items = getItems();
    const subtotal = items.reduce((sum, item) => sum + item.quantity * item.rate, 0);
    const taxRate = Math.min(100, Math.max(0, Number($('#tax-rate').value) || 0));
    const tax = subtotal * taxRate / 100;
    return { items, subtotal, taxRate, tax, total: subtotal + tax };
  }

  function updateTotals() {
    const { items, subtotal, taxRate, tax, total } = calculate();
    const currency = $('#currency').value;
    $$('.item-row').forEach((row, index) => {
      $('.item-amount', row).textContent = money(items[index].quantity * items[index].rate, currency);
    });
    $('#subtotal-display').textContent = money(subtotal, currency);
    $('#tax-rate-display').textContent = taxRate;
    $('#tax-display').textContent = money(tax, currency);
    $('#total-display').textContent = money(total, currency);
    renderPreview();
  }

  function collectBill() {
    const totals = calculate();
    const existingBill = state.bills.find(item => item.id === state.editingId);
    return {
      id: state.editingId || crypto.randomUUID(),
      number: $('#invoice-number').value.trim(),
      currency: $('#currency').value,
      date: $('#invoice-date').value,
      dueDate: $('#due-date').value,
      customer: $('#customer-name').value.trim(),
      email: $('#customer-email').value.trim(),
      phone: $('#customer-phone').value.trim(),
      address: $('#customer-address').value.trim(),
      items: totals.items,
      taxRate: totals.taxRate,
      subtotal: totals.subtotal,
      tax: totals.tax,
      total: totals.total,
      paymentDetails: $('#payment-details').value.trim(),
      notes: $('#invoice-notes').value.trim(),
      status: existingBill?.status || 'unpaid',
      updatedAt: new Date().toISOString()
    };
  }

  function renderPreview(bill = null) {
    const data = bill || {
      number: $('#invoice-number').value || 'INV-0001',
      currency: $('#currency').value,
      date: $('#invoice-date').value,
      dueDate: $('#due-date').value,
      customer: $('#customer-name').value || 'Customer name',
      email: $('#customer-email').value,
      phone: $('#customer-phone').value,
      address: $('#customer-address').value,
      paymentDetails: $('#payment-details').value,
      notes: $('#invoice-notes').value,
      ...calculate()
    };
    const items = data.items?.length ? data.items : [{ description: 'Your product or service', quantity: 1, rate: 0 }];
    const subtotal = data.subtotal ?? items.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.rate || 0), 0);
    const taxRate = Number(data.taxRate) || 0;
    const tax = data.tax ?? subtotal * taxRate / 100;
    const total = data.total ?? subtotal + tax;
    const customerContact = [data.email, data.phone].filter(Boolean).join(' · ');
    const notes = [
      data.paymentDetails ? `<strong>Payment instructions</strong>${escapeHtml(data.paymentDetails)}` : '',
      data.notes ? `<strong>Note</strong>${escapeHtml(data.notes)}` : ''
    ].filter(Boolean).join('<br><br>');
    $('#invoice-preview').innerHTML = `
      <div class="paper-header"><div class="paper-brand"><img src="ellectra-logo.png" alt=""><div><div class="paper-company">ELLECTRA AUTOMATION</div><div class="paper-tagline">POWERING WHAT'S NEXT</div></div></div><div><div class="paper-invoice-label">INVOICE</div><div class="paper-invoice-no">${escapeHtml(data.number || 'INV-0001')}</div></div></div>
      <div class="paper-meta"><div><div class="paper-small-label">BILL TO</div><div class="paper-customer">${escapeHtml(data.customer || 'Customer name')}</div><div class="paper-address">${escapeHtml([data.address, customerContact].filter(Boolean).join('\n') || 'Customer address and details')}</div></div><div><div class="paper-date">ISSUED<strong>${escapeHtml(dateValue(data.date))}</strong></div><div class="paper-date">DUE DATE<strong>${escapeHtml(dateValue(data.dueDate))}</strong></div></div></div>
      <table class="paper-items"><thead><tr><th>DESCRIPTION</th><th>QTY</th><th>RATE</th><th>AMOUNT</th></tr></thead><tbody>${items.map(item => `<tr><td>${escapeHtml(item.description || 'Item')}</td><td>${escapeHtml(item.quantity)}</td><td>${escapeHtml(money(item.rate, data.currency))}</td><td>${escapeHtml(money(Number(item.quantity || 0) * Number(item.rate || 0), data.currency))}</td></tr>`).join('')}</tbody></table>
      <div class="paper-totals"><div class="paper-total-line"><span>Subtotal</span><span>${escapeHtml(money(subtotal, data.currency))}</span></div><div class="paper-total-line"><span>Tax (${escapeHtml(taxRate)}%)</span><span>${escapeHtml(money(tax, data.currency))}</span></div><div class="paper-total-line paper-grand-total"><span>Total due</span><strong>${escapeHtml(money(total, data.currency))}</strong></div></div>
      ${notes ? `<div class="paper-notes">${notes}</div>` : ''}
      <div class="paper-footer">Thank you for choosing Ellectra Automation.</div>`;
  }

  function renderInvoices() {
    const needle = state.search.toLowerCase();
    const matches = [...state.bills].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).filter(bill => `${bill.number} ${bill.customer}`.toLowerCase().includes(needle));
    $('#invoice-count').textContent = state.bills.length;
    $('#stat-total').textContent = state.bills.length;
    $('#stat-paid').textContent = state.bills.filter(bill => bill.status === 'paid').length;
    const outstandingBills = state.bills.filter(bill => bill.status !== 'paid');
    const outstandingCurrencies = new Set(outstandingBills.map(bill => bill.currency || 'INR'));
    const outstandingTotal = outstandingBills.reduce((sum, bill) => sum + (Number(bill.total) || 0), 0);
    $('#stat-outstanding').textContent = outstandingCurrencies.size > 1
      ? 'Mixed'
      : money(outstandingTotal, outstandingCurrencies.values().next().value || 'INR');
    const body = $('#invoice-list');
    body.innerHTML = matches.map(bill => `<tr><td><span class="invoice-number">${escapeHtml(bill.number)}</span></td><td><span class="invoice-customer">${escapeHtml(bill.customer || '—')}</span></td><td>${escapeHtml(dateValue(bill.date))}</td><td>${escapeHtml(money(bill.total, bill.currency))}</td><td><span class="status-pill ${bill.status === 'paid' ? 'paid' : ''}">${bill.status === 'paid' ? 'Paid' : 'Unpaid'}</span></td><td><div class="row-actions"><button class="icon-button" type="button" data-action="edit" data-id="${escapeHtml(bill.id)}" aria-label="Edit invoice ${escapeHtml(bill.number)}" title="Edit">✎</button><button class="icon-button" type="button" data-action="toggle-paid" data-id="${escapeHtml(bill.id)}" aria-label="Mark invoice ${escapeHtml(bill.number)} ${bill.status === 'paid' ? 'unpaid' : 'paid'}" title="${bill.status === 'paid' ? 'Mark unpaid' : 'Mark paid'}">${bill.status === 'paid' ? '↶' : '✓'}</button><button class="icon-button" type="button" data-action="delete" data-id="${escapeHtml(bill.id)}" aria-label="Delete invoice ${escapeHtml(bill.number)}" title="Delete">×</button></div></td></tr>`).join('');
    $('#invoice-empty').classList.toggle('visible', matches.length === 0);
    if (matches.length) $('#invoice-empty').classList.remove('visible');
  }

  function resetForm() {
    form.reset();
    $('#currency').value = 'INR';
    $('#tax-rate').value = '0';
    $('#line-items').replaceChildren();
    newLineItem();
  }

  function nextInvoiceNumber() {
    const year = new Date().getFullYear();
    const current = state.bills.reduce((max, bill) => {
      const match = String(bill.number).match(new RegExp(`^INV-${year}-(\\\\d+)$`));
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0);
    return `INV-${year}-${String(current + 1).padStart(3, '0')}`;
  }

  function startNewInvoice() {
    state.editingId = null;
    resetForm();
    $('#invoice-number').value = nextInvoiceNumber();
    const today = new Date().toISOString().slice(0, 10);
    $('#invoice-date').value = today;
    const due = new Date();
    due.setDate(due.getDate() + 30);
    $('#due-date').value = due.toISOString().slice(0, 10);
    $('#editor-title').innerHTML = 'New invoice<span class="heading-dot">.</span>';
    $('#save-invoice').textContent = 'Save invoice';
    $('#save-pdf').innerHTML = '<span>↓</span> Save & export PDF';
    renderPreview();
    setView('editor');
  }

  function editInvoice(id) {
    const bill = state.bills.find(item => item.id === id);
    if (!bill) return;
    state.editingId = id;
    resetForm();
    $('#invoice-number').value = bill.number || '';
    $('#currency').value = bill.currency || 'INR';
    $('#invoice-date').value = bill.date || '';
    $('#due-date').value = bill.dueDate || '';
    $('#customer-name').value = bill.customer || '';
    $('#customer-email').value = bill.email || '';
    $('#customer-phone').value = bill.phone || '';
    $('#customer-address').value = bill.address || '';
    $('#tax-rate').value = bill.taxRate || 0;
    $('#payment-details').value = bill.paymentDetails || '';
    $('#invoice-notes').value = bill.notes || '';
    $('#line-items').replaceChildren();
    (bill.items?.length ? bill.items : [{}]).forEach(newLineItem);
    $('#editor-title').innerHTML = 'Edit invoice<span class="heading-dot">.</span>';
    $('#save-invoice').textContent = 'Update invoice';
    $('#save-pdf').innerHTML = '<span>↓</span> Update & export PDF';
    updateTotals();
    setView('editor');
  }

  async function saveBill(exportPdf = false) {
    if (!form.reportValidity()) return;
    const bill = collectBill();
    try {
      await putIn(STORE_BILLS, bill);
      await refreshData();
      toast('Invoice saved on this device.');
      if (exportPdf) {
        renderPreview(bill);
        window.print();
      } else {
        setView('invoices');
      }
    } catch (error) {
      displayError(error, 'Could not save invoice.');
    }
  }

  async function refreshData() {
    [state.bills, state.pdfs] = await Promise.all([allFrom(STORE_BILLS), allFrom(STORE_PDFS)]);
    renderInvoices();
    renderPdfs();
  }

  function renderPdfs() {
    $('#pdf-count').textContent = state.pdfs.length;
    const list = $('#pdf-list');
    list.innerHTML = state.pdfs.sort((a, b) => b.addedAt.localeCompare(a.addedAt)).map(pdf => `<article class="pdf-card"><div class="pdf-file-icon">PDF</div><div class="pdf-card-content"><strong title="${escapeHtml(pdf.name)}">${escapeHtml(pdf.name)}</strong><small>${escapeHtml(formatBytes(pdf.size))} · ${escapeHtml(dateValue(pdf.addedAt.slice(0, 10)))}</small></div><div class="pdf-card-actions"><button class="icon-button" type="button" data-pdf-action="open" data-id="${escapeHtml(pdf.id)}" aria-label="Open ${escapeHtml(pdf.name)}" title="Open">↗</button><button class="icon-button" type="button" data-pdf-action="download" data-id="${escapeHtml(pdf.id)}" aria-label="Download ${escapeHtml(pdf.name)}" title="Download">↓</button><button class="icon-button" type="button" data-pdf-action="delete" data-id="${escapeHtml(pdf.id)}" aria-label="Delete ${escapeHtml(pdf.name)}" title="Delete">×</button></div></article>`).join('');
    $('#pdf-empty').classList.toggle('visible', state.pdfs.length === 0);
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 KB';
    const unit = bytes < 1024 * 1024 ? 'KB' : 'MB';
    const value = bytes < 1024 * 1024 ? bytes / 1024 : bytes / (1024 * 1024);
    return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
  }

  async function importPdfs(files) {
    const pdfFiles = [...files];
    if (!pdfFiles.length) return;
    const invalid = pdfFiles.filter(file => file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf'));
    if (invalid.length) {
      toast('Only PDF files can be imported.', true);
      return;
    }
    try {
      for (const file of pdfFiles) {
        const signature = new Uint8Array(await file.slice(0, 5).arrayBuffer());
        if (String.fromCharCode(...signature) !== '%PDF-') throw new Error(`${file.name} does not appear to be a valid PDF.`);
        await putIn(STORE_PDFS, { id: crypto.randomUUID(), name: file.name, size: file.size, blob: file, addedAt: new Date().toISOString() });
      }
      await refreshData();
      toast(`${pdfFiles.length} PDF${pdfFiles.length === 1 ? '' : 's'} saved locally.`);
    } catch (error) {
      displayError(error, 'Could not import PDF.');
    }
  }

  async function usePdfAction(action, id) {
    const pdf = state.pdfs.find(item => item.id === id);
    if (!pdf) return;
    if (action === 'delete') {
      if (!window.confirm(`Delete "${pdf.name}" from this device?`)) return;
      try {
        await deleteFrom(STORE_PDFS, id);
        await refreshData();
        toast('PDF removed from this device.');
      } catch (error) {
        displayError(error, 'Could not delete PDF.');
      }
      return;
    }
    const url = URL.createObjectURL(pdf.blob);
    if (action === 'open') {
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } else {
      const link = document.createElement('a');
      link.href = url;
      link.download = pdf.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  async function useInvoiceAction(action, id) {
    const bill = state.bills.find(item => item.id === id);
    if (!bill) return;
    if (action === 'edit') {
      editInvoice(id);
      return;
    }
    if (action === 'delete') {
      if (!window.confirm(`Delete invoice ${bill.number}? This cannot be undone.`)) return;
      try {
        await deleteFrom(STORE_BILLS, id);
        await refreshData();
        toast('Invoice deleted.');
      } catch (error) {
        displayError(error, 'Could not delete invoice.');
      }
      return;
    }
    try {
      await putIn(STORE_BILLS, { ...bill, status: bill.status === 'paid' ? 'unpaid' : 'paid', updatedAt: new Date().toISOString() });
      await refreshData();
      toast(bill.status === 'paid' ? 'Invoice marked unpaid.' : 'Invoice marked paid.');
    } catch (error) {
      displayError(error, 'Could not update invoice.');
    }
  }

  function changeTheme() {
    const root = document.documentElement;
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    const overlay = $('.transition-overlay');
    overlay.classList.remove('animate');
    void overlay.offsetWidth;
    overlay.classList.add('animate');
    root.dataset.theme = next;
    localStorage.setItem('ellectra-theme', next);
    $('#theme-label').textContent = next === 'dark' ? 'Light appearance' : 'Dark appearance';
    $('#theme-icon').textContent = next === 'dark' ? '☼' : '☾';
    $('#theme-toggle').setAttribute('aria-label', `Switch to ${next === 'dark' ? 'light' : 'dark'} mode`);
    setTimeout(() => overlay.classList.remove('animate'), 760);
  }

  function wireEvents() {
    $('#new-invoice').addEventListener('click', startNewInvoice);
    $('#new-invoice-top').addEventListener('click', startNewInvoice);
    $('#empty-create').addEventListener('click', startNewInvoice);
    $('#back-to-invoices').addEventListener('click', () => setView('invoices'));
    $('#cancel-edit').addEventListener('click', () => setView('invoices'));
    $('#save-invoice').addEventListener('click', () => saveBill(false));
    $('#save-pdf').addEventListener('click', () => saveBill(true));
    $('#add-item').addEventListener('click', () => newLineItem());
    $('#theme-toggle').addEventListener('click', changeTheme);
    $$('.nav-item').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
    form.addEventListener('input', updateTotals);
    form.addEventListener('change', updateTotals);
    $('#tax-rate').addEventListener('input', updateTotals);
    $('#line-items').addEventListener('input', updateTotals);
    $('#line-items').addEventListener('click', event => {
      const button = event.target.closest('.remove-item');
      if (!button) return;
      if ($$('.item-row').length === 1) {
        $('.item-description', button.parentElement).value = '';
        $('.item-quantity', button.parentElement).value = '1';
        $('.item-rate', button.parentElement).value = '';
      } else {
        button.parentElement.remove();
      }
      updateTotals();
    });
    $('#invoice-search').addEventListener('input', event => {
      state.search = event.target.value.trim();
      renderInvoices();
    });
    $('#invoice-list').addEventListener('click', event => {
      const button = event.target.closest('[data-action]');
      if (button) useInvoiceAction(button.dataset.action, button.dataset.id);
    });
    $('#pdf-list').addEventListener('click', event => {
      const button = event.target.closest('[data-pdf-action]');
      if (button) usePdfAction(button.dataset.pdfAction, button.dataset.id);
    });
    const uploadInputs = [$('#pdf-upload'), ...$$('.pdf-empty input[type="file"]')];
    uploadInputs.forEach(input => input.addEventListener('change', async () => {
      await importPdfs(input.files);
      input.value = '';
    }));
  }

  async function init() {
    const preferredTheme = localStorage.getItem('ellectra-theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.dataset.theme = preferredTheme;
    $('#theme-label').textContent = preferredTheme === 'dark' ? 'Light appearance' : 'Dark appearance';
    $('#theme-icon').textContent = preferredTheme === 'dark' ? '☼' : '☾';
    $('#theme-toggle').setAttribute('aria-label', `Switch to ${preferredTheme === 'dark' ? 'light' : 'dark'} mode`);
    $('#invoice-date').value = new Date().toISOString().slice(0, 10);
    newLineItem();
    wireEvents();
    try {
      state.db = await openDatabase();
      await refreshData();
    } catch (error) {
      displayError(error, 'Local storage unavailable.');
      $('#new-invoice').disabled = true;
      $('#new-invoice-top').disabled = true;
    }
  }

  init();
})();
