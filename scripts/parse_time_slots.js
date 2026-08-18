// parse_time_slots.js
// Backfills bookings.start_time / end_time / slot_start_hour / crosses_midnight
// / time_parse_status by parsing the free-text bookings.time_slot_raw field.
//
// Run add_time_slot_columns.sql FIRST.
//
// Usage:
//   node parse_time_slots.js --dry-run     analyse only, print a report, no writes
//   node parse_time_slots.js               parse and update the bookings table
//   node parse_time_slots.js --only-unparsed   skip rows already parsed
//
// -------------------------------------------------------------------------
// HOW THIS WORKS
// -------------------------------------------------------------------------
// time_slot_raw is typed by hand and wildly inconsistent — 251 distinct formats
// in four sample files alone:
//
//   "4:00pm to 6:00pm"   "8 pm to 9 pm"     "1 to 2"       "6:00_7:00Pm"
//   "5-6 pm"             "5.30 to 6.30"     "11-1 am"      "12 amto 1 am"
//
// Separators vary (to / - / _ / glued), minutes use ':' or '.', capitalisation
// varies, and am/pm is often on only one end or missing entirely. Parsing the
// text alone therefore cannot resolve whether "11 to 1" means 11am-1pm or
// 11pm-1am.
//
// The trick is that duration_hours is already populated and independent of the
// text. So instead of guessing, we enumerate every plausible am/pm combination,
// compute each one's span, and keep the one whose span equals duration_hours.
// That resolves the ambiguity from data rather than assumption.
//
// Order of attempts, recorded in time_parse_status:
//   exact    - a candidate respecting the am/pm as written matched duration_hours
//   relaxed  - only matched after overriding a stated am/pm, i.e. the sheet
//              contradicts itself (e.g. "11 pm to 12.30pm" with duration 1.5)
//   inferred - nothing matched duration_hours, so the most plausible candidate
//              was taken. Expected for split-payment rows, where one slot is
//              spread over several rows and each row carries only part of the
//              duration ("7 pm to 8 pm" appearing twice with 0.3 and 0.7).
//   failed   - could not parse at all
//
// Plausibility tie-breaks use the observed booking pattern (busiest 16:00-23:00,
// then 00:00-02:00 and 06:00-11:00, almost nothing 12:00-15:00 — Karachi
// afternoons). It only ever breaks ties; it never overrides a duration match.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { Pool } = require('pg');

const DRY_RUN = process.argv.includes('--dry-run');
const ONLY_UNPARSED = process.argv.includes('--only-unparsed');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// ---------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------

function splitParts(raw) {
    let s = String(raw).trim().toLowerCase().replace(/[–—]/g, '-');
    s = s.replace(/(a\.?m|p\.?m)\s*to\b/g, '$1|'); // "12 amto 1 am"
    s = s.replace(/\s*\bto\b\s*/g, '|');
    s = s.replace(/\s*_\s*/g, '|');
    s = s.replace(/(?<=[0-9m\s])-(?=[0-9\s])/g, '|');
    return s.split('|').map((x) => x.trim()).filter(Boolean);
}

function parsePart(p) {
    const m = /^(\d{1,2})\s*(?:[:.]\s*(\d{1,2}))?\s*(a\.?m|p\.?m)?/.exec(p.trim());
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const mi = m[2] ? parseInt(m[2], 10) : 0;
    let mer = m[3] || null;
    if (mer) mer = mer.startsWith('a') ? 'am' : 'pm';
    if (mi >= 60 || h > 24) return null;
    return { h, mi, mer };
}

function to24(h, mer) {
    // An hour already written on a 24-hour clock ("18:30", "20 to 22") carries
    // its own meaning, and some rows pair one with a stray meridiem. Applying
    // the pm offset to those pushed the hour past the end of the day and
    // produced times Postgres rejects outright — "20:30 pm" became 32:30, which
    // aborted the whole backfill transaction. Above 12 the meridiem adds
    // nothing, so it is ignored; 24:00 is midnight.
    if (h > 12) return h === 24 ? 0 : h;
    if (mer === 'pm') return h === 12 ? 12 : h + 12;
    return h === 12 ? 0 : h;
}

function buildCandidate(a, b, ao, bo) {
    const sh = to24(a.h, ao);
    const eh = to24(b.h, bo);
    const start = sh * 60 + a.mi;
    const end = eh * 60 + b.mi;
    let span = (end - start) / 60;
    let crosses = false;
    if (span <= 0) { span += 24; crosses = true; }
    return { sh, sm: a.mi, eh, em: b.mi, span, crosses };
}

function candidates(a, b, relax) {
    const aOpts = relax || !a.mer ? ['am', 'pm'] : [a.mer];
    const bOpts = relax || !b.mer ? ['am', 'pm'] : [b.mer];
    const out = [];
    for (const ao of aOpts) {
        for (const bo of bOpts) {
            const c = buildCandidate(a, b, ao, bo);
            // Both bounds must be real clock hours before anything downstream
            // tries to store them, whatever the text said.
            if (c.sh < 0 || c.sh > 23 || c.eh < 0 || c.eh > 23) continue;
            if (c.span > 0 && c.span <= 12) out.push(c);   // a single booking >12h isn't real
        }
    }
    return out;
}

// Observed operating pattern — used ONLY to break ties between candidates that
// are equally consistent with duration_hours.
function plausibility(hour) {
    if (hour >= 16 && hour <= 23) return 3;
    if (hour <= 2) return 2;
    if (hour >= 6 && hour <= 11) return 2;
    return 0;
}

function parseTimeSlot(raw, durationHours) {
    if (!raw || !String(raw).trim()) {
        return { status: 'failed', reason: 'empty' };
    }
    const parts = splitParts(raw);
    if (parts.length !== 2) {
        return { status: 'failed', reason: `expected 2 time parts, got ${parts.length}` };
    }
    const a = parsePart(parts[0]);
    const b = parsePart(parts[1]);
    if (!a || !b) {
        return { status: 'failed', reason: 'could not read hour/minute' };
    }

    const dur = typeof durationHours === 'number' ? durationHours : Number(durationHours);
    const hasDur = Number.isFinite(dur) && dur > 0;

    const pick = (list) => {
        list.sort((x, y) => plausibility(y.sh) - plausibility(x.sh) || x.span - y.span);
        return list[0];
    };

    if (hasDur) {
        const strict = candidates(a, b, false).filter((c) => Math.abs(c.span - dur) < 0.02);
        if (strict.length) return { status: 'exact', ...pick(strict) };

        const loose = candidates(a, b, true).filter((c) => Math.abs(c.span - dur) < 0.02);
        if (loose.length) return { status: 'relaxed', ...pick(loose) };
    }

    const any = candidates(a, b, false);
    if (!any.length) return { status: 'failed', reason: 'no plausible interpretation' };
    return { status: 'inferred', ...pick(any) };
}

const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;

// ---------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------

async function run() {
    const client = await pool.connect();
    const stats = { exact: 0, relaxed: 0, inferred: 0, failed: 0 };
    const failures = [];
    const hourHistogram = new Array(24).fill(0);

    try {
        const where = ONLY_UNPARSED ? 'WHERE time_parse_status IS NULL' : '';
        const res = await client.query(
            `SELECT id, time_slot_raw, duration_hours FROM bookings ${where} ORDER BY id`
        );
        console.log(`Rows to process: ${res.rows.length}${DRY_RUN ? '  [DRY RUN — no writes]' : ''}`);

        if (!DRY_RUN) await client.query('BEGIN');

        // Writes go out in batches, not one statement per row. A row-at-a-time
        // loop is 9,000+ sequential round-trips to the database — about 45
        // minutes of pure network latency against a remote host, for a few
        // seconds of actual work, all inside one transaction that has to be
        // held open the whole time. Batched, the same backfill is ~20
        // statements and finishes in seconds.
        const BATCH = 500;
        let queued = [];
        let n = 0;

        async function flush() {
            if (DRY_RUN || queued.length === 0) return;

            // One UPDATE ... FROM (VALUES ...) joined back on id. The casts on
            // the first tuple are required: without them Postgres cannot infer
            // a type for the VALUES columns.
            const params = [];
            const tuples = queued.map((row, i) => {
                const b = i * 6;
                params.push(...row);
                return i === 0
                    ? `($${b + 1}::time, $${b + 2}::time, $${b + 3}::smallint, $${b + 4}::boolean, $${b + 5}::text, $${b + 6}::bigint)`
                    : `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})`;
            });

            await client.query(
                `UPDATE bookings b
                    SET start_time = v.start_time,
                        end_time = v.end_time,
                        slot_start_hour = v.slot_start_hour,
                        crosses_midnight = v.crosses_midnight,
                        time_parse_status = v.time_parse_status
                   FROM (VALUES ${tuples.join(', ')})
                     AS v(start_time, end_time, slot_start_hour, crosses_midnight, time_parse_status, id)
                  WHERE b.id = v.id`,
                params
            );
            queued = [];
        }

        for (const row of res.rows) {
            const r = parseTimeSlot(row.time_slot_raw, row.duration_hours);
            stats[r.status]++;

            if (r.status === 'failed') {
                if (failures.length < 40) {
                    failures.push(`  id=${row.id}  ${JSON.stringify(row.time_slot_raw)}  dur=${row.duration_hours}  (${r.reason})`);
                }
                queued.push([null, null, null, false, 'failed', row.id]);
            } else {
                hourHistogram[r.sh]++;
                queued.push([hhmm(r.sh, r.sm), hhmm(r.eh, r.em), r.sh, r.crosses, r.status, row.id]);
            }

            if (queued.length >= BATCH) await flush();
            if (++n % 500 === 0) console.log(`  ...${n} processed`);
        }
        await flush();

        if (!DRY_RUN) await client.query('COMMIT');

        const total = res.rows.length || 1;
        const pct = (x) => `${((x / total) * 100).toFixed(1)}%`;
        console.log('\n' + '='.repeat(64));
        console.log(`  exact    (span matched duration_hours)      : ${String(stats.exact).padStart(5)}  ${pct(stats.exact)}`);
        console.log(`  relaxed  (matched after overriding am/pm)   : ${String(stats.relaxed).padStart(5)}  ${pct(stats.relaxed)}`);
        console.log(`  inferred (no duration match — best guess)   : ${String(stats.inferred).padStart(5)}  ${pct(stats.inferred)}`);
        console.log(`  failed                                      : ${String(stats.failed).padStart(5)}  ${pct(stats.failed)}`);
        console.log('='.repeat(64));

        console.log('\nBookings by start hour:');
        const peak = Math.max(...hourHistogram);
        hourHistogram.forEach((c, h) => {
            if (!c) return;
            const bar = '#'.repeat(Math.max(1, Math.round((c / peak) * 50)));
            console.log(`  ${String(h).padStart(2, '0')}:00  ${String(c).padStart(5)}  ${bar}`);
        });

        if (failures.length) {
            console.log('\nUnparsed rows (first 40) — these need a look:');
            failures.forEach((f) => console.log(f));
        }
    } catch (err) {
        if (!DRY_RUN) await client.query('ROLLBACK');
        console.error('❌ Failed, rolled back:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

run();