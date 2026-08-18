const { query } = require('express-validator');

// Shared by booking/expense summary + list endpoints — all of them accept
// the same date-range + facility/category filters, and list additionally
// paginates. Query params are already safe from injection (parameterized
// everywhere downstream), but unclamped values still reach Postgres directly:
// a negative page produces a negative OFFSET, an unbounded limit can pull
// the whole table into memory, and a malformed date throws a raw driver
// error. Rejecting bad input here is what keeps that from ever reaching the
// DB at all.
const dateRangeValidation = [
  query('startDate').optional().isISO8601().withMessage('startDate must be a valid date (YYYY-MM-DD).'),
  query('endDate').optional().isISO8601().withMessage('endDate must be a valid date (YYYY-MM-DD).'),
  query('facilityId').optional().isInt({ min: 1 }).withMessage('facilityId must be a positive integer.'),
];

const listValidation = [
  ...dateRangeValidation,
  query('page').optional().isInt({ min: 1 }).withMessage('page must be a positive integer.'),
  query('limit').optional().isInt({ min: 1, max: 500 }).withMessage('limit must be between 1 and 500.'),
];

module.exports = { dateRangeValidation, listValidation };
