// lib/expenseImporter.js
// Core expense-import logic, callable from BOTH the CLI (import_expenses.js)
// and an HTTP upload endpoint. It does NOT read process.argv, does NOT create a
// DB pool, and does NOT print — the caller supplies a pg client + options and
// receives a structured result object.
//
// The parsing/validation is identical to the original script (date
// reconciliation against the filename month, facility patterns, category tree,
// Excel-serial handling, undated-row policy). See the notes on each function.
//
// Two ways to feed it a workbook:
//   { path: '/abs/path/Expense - June 2026.xlsx' }         (CLI, from disk)
//   { buffer: <Buffer>, fileName: 'Expense - June 2026.xlsx' }  (endpoint, from upload)
// The fileName matters: the month/year is read from it and used to fix dates,
// so an uploaded file MUST keep a name like "Expense - June 2026.xlsx".

const path = require('path');
const XLSX = require('xlsx');

// ---------------------------------------------------------------------
// MAPPINGS
// ---------------------------------------------------------------------

const FACILITY_PATTERNS = [
  { code: 'KMC', test: (s) => s.includes('kmc') },
  { code: 'EMAAR', test: (s) => s.includes('emaar') },
  { code: 'MALIR', test: (s) => s.includes('malir') },
];

const PAYMENT_MAP = { cheque: 'Cheque', cash: 'Cash', ibft: 'IBFT', card: 'Card' };

const MONTH_NUMBERS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9,
  sept: 9, oct: 10, nov: 11, dec: 12,
};

const UNCATEGORIZED = 'Uncategorized';

// ---------------------------------------------------------------------
// Small helpers (pure)
// ---------------------------------------------------------------------

function normHeader(s) {
  return String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function cleanText(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length ? s : null;
}
function cleanNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isNaN(n) ? null : n;
}
const pad2 = (n) => String(n).padStart(2, '0');
const fmtDate = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
function titleCase(s) {
  return s.toLowerCase().split(' ').map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
}
function cleanCategoryName(s) {
  return s.replace(/^\s*\d+\s*[.)-]\s*/, '').trim();
}

function periodFromFilename(fileName) {
  const base = path.basename(fileName, path.extname(fileName)).toLowerCase();
  let month = null;
  for (const [name, num] of Object.entries(MONTH_NUMBERS)) {
    if (new RegExp(`\\b${name}\\b`).test(base)) {
      if (month === null || name.length > month.name.length) month = { name, num };
    }
  }
  const y = base.match(/\b(20\d{2})\b/);
  return { month: month ? month.num : null, year: y ? parseInt(y[1], 10) : null };
}

// ---------------------------------------------------------------------
// Date resolution (filename month is authoritative — see original notes)
// ---------------------------------------------------------------------

function dateFromExcelSerial(n) {
  const ms = Math.round((n + (n <= 60 ? 1 : 0)) * 86400000) + Date.UTC(1899, 11, 30);
  const u = new Date(ms);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate());
}

function resolveDate(raw, expected, fileName, rowNum, warnings) {
  const { month: expMonth, year: expYear } = expected;

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    raw = dateFromExcelSerial(raw);
  }

  if (raw instanceof Date) {
    const y = raw.getFullYear();
    const m = raw.getMonth() + 1;
    const d = raw.getDate();
    if (expMonth === null) return fmtDate(y, m, d);
    if (m === expMonth) return fmtDate(y, m, d);
    if (d === expMonth) {
      warnings.push(`[${fileName}] Row ${rowNum}: date read as ${fmtDate(y, m, d)} but this is a month-${expMonth} file — day/month were transposed, corrected to ${fmtDate(y, d, m)}.`);
      return fmtDate(y, d, m);
    }
    warnings.push(`[${fileName}] Row ${rowNum}: date ${fmtDate(y, m, d)} falls outside the file's month (${expMonth}/${expYear}) and isn't a day/month transposition — imported as-is, please verify.`);
    return fmtDate(y, m, d);
  }

  if (typeof raw === 'string') {
    const s = raw.trim();
    const m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) {
      let day = parseInt(m[1], 10);
      let mon = parseInt(m[2], 10);
      let yr = parseInt(m[3], 10);
      if (yr < 100) yr += 2000;
      if (expMonth !== null && mon !== expMonth && day === expMonth) {
        const t = day; day = mon; mon = t;
        warnings.push(`[${fileName}] Row ${rowNum}: text date "${s}" read as day/month transposed, corrected to ${fmtDate(yr, mon, day)}.`);
      }
      if (mon < 1 || mon > 12 || day < 1 || day > 31) {
        warnings.push(`[${fileName}] Row ${rowNum}: text date "${s}" is not a valid date — row skipped.`);
        return null;
      }
      return fmtDate(yr, mon, day);
    }
    warnings.push(`[${fileName}] Row ${rowNum}: unrecognised date format "${s}" — row skipped.`);
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------
// Header + column mapping
// ---------------------------------------------------------------------

function findHeaderRowIdx(rows) {
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const norms = (rows[i] || []).map(normHeader);
    if (norms.includes('date') && norms.includes('amount')) return i;
  }
  return -1;
}

function buildColMap(headerRow) {
  const map = {};
  headerRow.forEach((raw, idx) => {
    const h = normHeader(raw);
    if (!h) return;
    if (map.date === undefined && h === 'date') { map.date = idx; return; }
    if (map.facility === undefined && h === 'facility') { map.facility = idx; return; }
    if (map.item === undefined && h === 'item') { map.item = idx; return; }
    if (map.subCategory === undefined && h.includes('sub') && h.includes('category')) { map.subCategory = idx; return; }
    if (map.category === undefined && h === 'category') { map.category = idx; return; }
    if (map.paymentMethod === undefined && h.includes('payment')) { map.paymentMethod = idx; return; }
    if (map.chequeNumber === undefined && h.includes('cheque')) { map.chequeNumber = idx; return; }
    if (map.amount === undefined && h === 'amount') { map.amount = idx; return; }
    if (map.description === undefined && (h.includes('description') || h.includes('comment'))) { map.description = idx; return; }
    if (map.sourceAccount === undefined && h.includes('source') && h.includes('account')) { map.sourceAccount = idx; return; }
    if (map.sourceBank === undefined && h.includes('source') && h.includes('bank')) { map.sourceBank = idx; return; }
  });
  return map;
}

// ---------------------------------------------------------------------
// DB lookups — caches are created PER RUN (inside importExpenses) rather than
// as module globals, so a long-lived server process doesn't leak stale ids
// across imports or between users.
// ---------------------------------------------------------------------

function makeLookups(client) {
  const facilityIdCache = new Map();
  const paymentMethodIdCache = new Map();
  const categoryIdCache = new Map();

  return {
    async getFacilityId(code) {
      if (facilityIdCache.has(code)) return facilityIdCache.get(code);
      const res = await client.query('SELECT id FROM facilities WHERE code = $1', [code]);
      if (res.rows.length === 0) {
        throw new Error(`No row in "facilities" with code = '${code}'. Create it before running this import.`);
      }
      facilityIdCache.set(code, res.rows[0].id);
      return res.rows[0].id;
    },
    async getOrCreatePaymentMethodId(name) {
      if (paymentMethodIdCache.has(name)) return paymentMethodIdCache.get(name);
      const res = await client.query(
        `INSERT INTO payment_methods (name) VALUES ($1)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [name]
      );
      paymentMethodIdCache.set(name, res.rows[0].id);
      return res.rows[0].id;
    },
    async getOrCreateCategoryId(name, parentId) {
      const key = `${name}::${parentId ?? 'root'}`;
      if (categoryIdCache.has(key)) return categoryIdCache.get(key);
      const res = await client.query(
        `INSERT INTO expense_categories (name, parent_category_id) VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id, parent_category_id`,
        [name, parentId]
      );
      categoryIdCache.set(key, res.rows[0].id);
      return res.rows[0].id;
    },
  };
}

// ---------------------------------------------------------------------
// Read a workbook from either a path or an in-memory buffer
// ---------------------------------------------------------------------

function readWorkbookRows(source) {
  const wb = source.buffer
    ? XLSX.read(source.buffer, { type: 'buffer', cellDates: true })
    : XLSX.readFile(source.path, { cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null });
}

// ---------------------------------------------------------------------
// Process ONE file/buffer within an already-open transaction.
// Returns { fileName, skipped, inserted }.
// ---------------------------------------------------------------------

async function processOne(client, source, options, lookups, warnings, log) {
  const { dryRun, force, undatedPolicy } = options;
  const fileName = source.fileName || path.basename(source.path);
  const expected = periodFromFilename(fileName);

  if (expected.month === null) {
    warnings.push(`[${fileName}] Could not read a month from the filename — dates cannot be validated or corrected. Name the file like "Expense - June 2026.xlsx".`);
  }

  if (!dryRun) {
    const existing = await client.query(
      'SELECT id FROM raw_import_batches WHERE source_type = $1 AND source_name = $2',
      ['expense', fileName]
    );
    if (existing.rows.length > 0) {
      if (!force) {
        log.push(`SKIP (already imported): ${fileName}`);
        return { fileName, skipped: true, inserted: 0 };
      }
      const batchId = existing.rows[0].id;
      await client.query('DELETE FROM expenses WHERE import_batch_id = $1', [batchId]);
      await client.query('DELETE FROM raw_import_batches WHERE id = $1', [batchId]);
    }
  }

  const rows = readWorkbookRows(source);
  const headerIdx = findHeaderRowIdx(rows);
  if (headerIdx === -1) {
    warnings.push(`[${fileName}] Could not find a header row containing both "Date" and "Amount" — file skipped.`);
    return { fileName, skipped: false, inserted: 0 };
  }
  const colMap = buildColMap(rows[headerIdx]);
  if (colMap.amount === undefined || colMap.facility === undefined) {
    warnings.push(`[${fileName}] Header found but "Amount" or "Facility" column is missing — file skipped.`);
    return { fileName, skipped: false, inserted: 0 };
  }

  let importBatchId = null;
  if (!dryRun) {
    const batchRes = await client.query(
      `INSERT INTO raw_import_batches (source_type, source_name, row_count, notes)
       VALUES ('expense', $1, 0, 'Imported via expenseImporter') RETURNING id`,
      [fileName]
    );
    importBatchId = batchRes.rows[0].id;
  }

  let inserted = 0;
  let lastSeenDate = null;
  let undatedCount = 0;
  let undatedTotal = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const rowNum = i + 1;
    const get = (k) => (colMap[k] !== undefined ? row[colMap[k]] : null);

    const rawDate = get('date');
    const amount = cleanNumber(get('amount'));
    const facilityRaw = cleanText(get('facility'));
    const item = cleanText(get('item'));

    if (rawDate === null && amount === null && !facilityRaw && !item) continue;

    if (amount === null) {
      warnings.push(`[${fileName}] Row ${rowNum}: no Amount — row skipped (item: ${item || 'n/a'}).`);
      continue;
    }

    let expenseDate;
    const dateIsBlank = rawDate === null || rawDate === undefined || String(rawDate).trim() === '';
    if (dateIsBlank) {
      if (undatedPolicy === 'skip' || expected.month === null) {
        warnings.push(`[${fileName}] Row ${rowNum}: no date — row skipped (item: ${item || 'n/a'}, amount: ${amount}).`);
        continue;
      }
      if (undatedPolicy === 'carry' && lastSeenDate) {
        expenseDate = lastSeenDate;
      } else {
        expenseDate = fmtDate(expected.year, expected.month, 1);
      }
      undatedCount++;
      undatedTotal += amount;
    } else {
      expenseDate = resolveDate(rawDate, expected, fileName, rowNum, warnings);
      if (!expenseDate) {
        warnings.push(`[${fileName}] Row ${rowNum}: no usable date — row skipped (item: ${item || 'n/a'}, amount: ${amount}).`);
        continue;
      }
      lastSeenDate = expenseDate;
    }

    let facilityCode = null;
    if (facilityRaw) {
      const f = facilityRaw.toLowerCase();
      const hit = FACILITY_PATTERNS.find((p) => p.test(f));
      if (hit) facilityCode = hit.code;
    }
    if (!facilityCode) {
      warnings.push(`[${fileName}] Row ${rowNum}: UNRECOGNISED facility "${facilityRaw}" — row skipped (item: ${item || 'n/a'}, amount: ${amount}).`);
      continue;
    }

    const parentRaw = cleanText(get('category'));
    const childRaw = cleanText(get('subCategory'));
    const parentName = parentRaw && parentRaw.length > 1 ? cleanCategoryName(parentRaw) : null;
    const childName = childRaw && childRaw.length > 1 ? childRaw : null;

    let paymentMethodName = null;
    const pmRaw = cleanText(get('paymentMethod'));
    if (pmRaw) {
      const key = pmRaw.toLowerCase();
      paymentMethodName = PAYMENT_MAP[key] || titleCase(pmRaw);
      if (!PAYMENT_MAP[key]) {
        warnings.push(`[${fileName}] Row ${rowNum}: UNRECOGNISED payment method "${pmRaw}" — imported as "${paymentMethodName}", please review.`);
      }
    }

    if (dryRun) { inserted++; continue; }

    const facilityId = await lookups.getFacilityId(facilityCode);
    let categoryId;
    if (parentName) {
      const parentId = await lookups.getOrCreateCategoryId(parentName, null);
      categoryId = childName ? await lookups.getOrCreateCategoryId(childName, parentId) : parentId;
    } else {
      categoryId = await lookups.getOrCreateCategoryId(UNCATEGORIZED, null);
    }
    const paymentMethodId = paymentMethodName ? await lookups.getOrCreatePaymentMethodId(paymentMethodName) : null;

    const chequeRaw = get('chequeNumber');
    const chequeNumber = chequeRaw === null || chequeRaw === undefined ? null : String(chequeRaw).trim() || null;

    await client.query(
      `INSERT INTO expenses
         (facility_id, expense_category_id, expense_date, item, description, amount,
          payment_method_id, cheque_number, source_account, source_bank, import_batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        facilityId, categoryId, expenseDate, item, cleanText(get('description')), amount,
        paymentMethodId, chequeNumber, cleanText(get('sourceAccount')), cleanText(get('sourceBank')), importBatchId,
      ]
    );
    inserted++;
  }

  if (undatedCount > 0) {
    const where = undatedPolicy === 'carry'
      ? "dated by carrying down the previous row's date"
      : `dated to the 1st of ${pad2(expected.month)}/${expected.year}`;
    warnings.push(`[${fileName}] UNDATED ROWS: ${undatedCount} row(s) totalling ${undatedTotal.toLocaleString()} had no date and were ${where}. The month is right; the day is a placeholder.`);
  }

  if (!dryRun) {
    await client.query('UPDATE raw_import_batches SET row_count = $1 WHERE id = $2', [inserted, importBatchId]);
  }

  log.push(`${dryRun ? '[dry-run] would insert' : 'inserted'} ${inserted} expense rows from ${fileName}`);
  return { fileName, skipped: false, inserted };
}

// ---------------------------------------------------------------------
// PUBLIC API
//
// importExpenses({ client, sources, options }) -> result
//   client   : a connected pg client (caller owns its lifecycle)
//   sources  : array of { path } and/or { buffer, fileName }
//   options  : { dryRun=false, force=false, undatedPolicy='month-start' }
//
// Each source is processed in its OWN transaction, exactly like the original
// script: a bad file rolls back alone and the rest still load. The result
// object is JSON-serialisable so an endpoint can return it straight to the UI.
// ---------------------------------------------------------------------

async function importExpenses({ client, sources, options = {} }) {
  const opts = {
    dryRun: !!options.dryRun,
    force: !!options.force,
    undatedPolicy: options.undatedPolicy || 'month-start',
  };
  if (!['month-start', 'carry', 'skip'].includes(opts.undatedPolicy)) {
    throw new Error(`Invalid undatedPolicy "${opts.undatedPolicy}". Use month-start, carry, or skip.`);
  }

  const warnings = [];
  const log = [];
  const files = [];
  const lookups = makeLookups(client);

  for (const source of sources) {
    if (!opts.dryRun) await client.query('BEGIN');
    try {
      const r = await processOne(client, source, opts, lookups, warnings, log);
      files.push(r);
      if (!opts.dryRun) await client.query('COMMIT');
    } catch (err) {
      if (!opts.dryRun) await client.query('ROLLBACK');
      const name = source.fileName || path.basename(source.path || 'unknown');
      warnings.push(`[${name}] FILE FAILED, rolled back: ${err.message}`);
    }
  }

  const totalInserted = files.reduce((s, r) => s + (r.inserted || 0), 0);
  const skippedFiles = files.filter((r) => r.skipped).length;

  return {
    ok: true,
    dryRun: opts.dryRun,
    filesProcessed: files.length,
    filesSkipped: skippedFiles,
    totalInserted,
    warningCount: warnings.length,
    files,     // per-file [{ fileName, skipped, inserted }]
    warnings,  // full warning strings
    log,       // human-readable per-file lines
  };
}

module.exports = {
  importExpenses,
  // exported for unit tests / reuse
  _internals: { resolveDate, periodFromFilename, buildColMap, findHeaderRowIdx, dateFromExcelSerial, cleanNumber, cleanText },
};
