const pool = require('../db/pool');
const { importBookings } = require('../scripts/lib/bookingImporter');
const { importExpenses } = require('../scripts/lib/expenseImporter');
const { importInvestors } = require('../scripts/lib/investorImporter');
const auditLog = require('../services/auditLog.service');

const VALID_TYPES = ['booking', 'expense', 'investor'];

async function upload(req, res, next) {
  const body = req.body || {};
  const { type } = body;
  const dryRun = body.dryRun === 'true' || body.dryRun === true;
  const files = req.files || [];

  if (!VALID_TYPES.includes(type)) {
    return res.status(400).json({
      success: false,
      error: `Invalid type. Must be one of: ${VALID_TYPES.join(', ')}`,
    });
  }

  if (files.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'No file uploaded.',
    });
  }

  if (type === 'investor' && files.length > 1) {
    return res.status(400).json({
      success: false,
      error: 'Investor upload accepts exactly one workbook.',
    });
  }

  const client = await pool.connect();
  try {
    const opts = { dryRun };
    let result;

    if (type === 'booking') {
      const sources = files.map((f) => ({ buffer: f.buffer, fileName: f.originalname }));
      result = await importBookings({ client, sources, options: opts });
    } else if (type === 'expense') {
      const sources = files.map((f) => ({ buffer: f.buffer, fileName: f.originalname }));
      result = await importExpenses({ client, sources, options: opts });
    } else {
      const f = files[0];
      result = await importInvestors({
        client,
        source: { buffer: f.buffer, fileName: f.originalname },
        options: { mode: 'replace', dryRun },
      });

      // Investor imports fully replace the dataset — this is the one action
      // in the app with no other trace of who triggered it once done, so
      // it's worth recording even when the rest of the import pipeline
      // isn't otherwise audited.
      if (!dryRun) {
        auditLog.record({
          actorUserId: req.user.id,
          action: 'investors.replace',
          targetType: 'investor_import',
          metadata: { fileName: f.originalname, result },
        });
      }
    }

    res.json({
      success: true,
      data: result,
    });
  } catch (err) {
    next(err);
  } finally {
    client.release();
  }
}

module.exports = { upload };
